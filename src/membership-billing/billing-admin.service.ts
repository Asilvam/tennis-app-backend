import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomUUID } from 'crypto';
import { DateTime } from 'luxon';
import { ClientSession, Model, Types } from 'mongoose';
import { Register } from '../register/entities/register.entity';
import { AuditLog } from '../audit-log/entities/audit-log.entity';
import { MembershipDue } from './entities/membership-due.entity';
import { MembershipPayment } from './entities/membership-payment.entity';
import { MembershipBillingConfig } from './entities/membership-billing-config.entity';
import { BILLING_CLOCK, MembershipBillingService } from './membership-billing.service';
import { inheritedReservationBlocks } from './titular-reservation-access';
import {
  addMonths,
  assertAmount,
  assertConfiguration,
  assertMemberId,
  assertPeriod,
  memberType,
  monthAt,
  periodsBetween,
  priceFor,
  reservationPermissions,
} from './billing.policy';
import { BILLING_CONFIG_KEY, BILLING_TIMEZONE } from './billing.types';
import { BillingAdminQueryDto, PrepareAdminDuesDto } from './dto/billing-admin-query.dto';
import { RegisterBankPaymentDto } from './dto/register-bank-payment.dto';
import { EnrollMembershipDto } from './dto/enroll-membership.dto';
import { uncertainMembershipPaymentFilter } from './billing-payment-state.policy';
import { enrollmentReason, initialEnrollmentPlan } from './billing-enrollment.policy';
import { duesGenerationPlan } from './billing-generation.policy';
import { BillingReceiptService } from './billing-receipt.service';

@Injectable()
export class BillingAdminService {
  constructor(
    private readonly core: MembershipBillingService,
    @InjectModel(MembershipDue.name) private readonly dues: Model<MembershipDue>,
    @InjectModel(MembershipPayment.name) private readonly payments: Model<MembershipPayment>,
    @InjectModel(MembershipBillingConfig.name)
    private readonly configs: Model<MembershipBillingConfig>,
    @InjectModel(Register.name) private readonly members: Model<Register>,
    @InjectModel(AuditLog.name) private readonly audit: Model<AuditLog>,
    @Inject(BILLING_CLOCK) private readonly clock: () => Date,
    @Optional() private readonly receipts?: BillingReceiptService,
  ) {}

  private async admin(email: string, session?: ClientSession) {
    if (typeof email !== 'string' || !email.trim())
      throw new ForbiddenException('Se requiere un administrador activo.');
    const actor = await this.members
      .findOne({ email: email.trim().toLowerCase() })
      .session(session || null)
      .lean()
      .exec();
    if (!actor || actor.role !== 'admin' || !actor.statePlayer)
      throw new ForbiddenException('Se requiere un administrador activo.');
    return actor;
  }

  private key(value: string) {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(value))
      throw new BadRequestException('Falta una clave de idempotencia valida.');
    return value;
  }

  private async config() {
    const config = await this.configs.findOne({ key: BILLING_CONFIG_KEY }).lean().exec();
    if (!config)
      throw new ServiceUnavailableException(
        'Mensualidades pendientes de configuracion y migracion.',
      );
    assertConfiguration(config);
    return config;
  }

  private async indexesReady() {
    try {
      const [dues, payments, audit] = await Promise.all([
        this.dues.collection.indexes(),
        this.payments.collection.indexes(),
        this.audit.collection.indexes(),
      ]);
      const unique = (rows: typeof dues, fields: string[]) =>
        rows.some((row) => row.unique && Object.keys(row.key).join(',') === fields.join(','));
      if (
        !unique(dues, ['beneficiaryId', 'period']) ||
        !unique(payments, ['publicReference']) ||
        !unique(payments, ['idempotency.actorId', 'idempotency.key']) ||
        !unique(audit, ['eventId'])
      )
        throw new Error('Missing billing indexes');
    } catch {
      throw new ServiceUnavailableException(
        'Falta revisar los indices de mensualidades antes de registrar pagos.',
      );
    }
  }

  async searchMembers(email: string, query: BillingAdminQueryDto) {
    await this.admin(email);
    const config = await this.config();
    const escaped = (query.search || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const filter = {
      partnerType: { $nin: ['Carga', 'Familiar'] },
      ...(escaped ? {
          $or: [
            { namePlayer: { $regex: escaped, $options: 'i' } },
            { email: { $regex: escaped, $options: 'i' } },
          ],
        } : {}),
    };
    const page = query.page || 1;
    const pageSize = query.pageSize ?? 20;
    const rows = await this.members
        .find(filter)
        .select(
          'namePlayer email partnerType titularId statePlayer billingStartPeriod +billingClosure',
        )
        .sort({ namePlayer: 1, _id: 1 })
        .lean()
        .exec();
    const period = query.period || monthAt(this.clock());
    const dues = await this.dues
      .find({ beneficiaryId: { $in: rows.map((row) => row._id) }, period })
      .lean()
      .exec();
    const duesByMember = new Map(dues.map(due => [String(due.beneficiaryId), due]));
    const items = rows.map((row) => {
        const due = duesByMember.get(String(row._id));
        const validType = ['Titular', 'Carga', 'Familiar'].includes(row.partnerType);
        const enrolled = Boolean(
          validType && row.billingStartPeriod && row.billingStartPeriod <= period,
        );
        let estimatedAmount: number | null = null;
        if (enrolled) estimatedAmount = priceFor(row, period, config).amount;
        return {
          id: String(row._id),
          name: row.namePlayer,
          email: row.email,
          memberType: row.partnerType,
          active: row.statePlayer,
          canReenroll: Boolean(
            !row.statePlayer && row.billingClosure?.reason === 'THREE_CONSECUTIVE_OVERDUE',
          ),
          enrolled,
          status: !row.statePlayer && due?.status === 'OPEN'
            ? 'INACTIVE'
            : due?.status || (enrolled ? 'NOT_GENERATED' : 'NOT_ENROLLED'),
          amount: due?.amount ?? estimatedAmount,
          pricingMode:
            due?.pricingMode ||
            (config.testPricing.enabled && config.testPricing.memberIds.includes(String(row._id))
              ? 'TEST'
              : 'STANDARD'),
        };
      }).filter(item => !query.dueStatus || item.status === query.dueStatus);
    const order: Record<string, number> = { OPEN: 0, PAID: 1, NOT_GENERATED: 2, NOT_ENROLLED: 3 };
    items.sort((a, b) => (order[a.status] ?? 4) - (order[b.status] ?? 4));
    return {
      page,
      pageSize,
      total: items.length,
      period,
      items: items.slice((page - 1) * pageSize, page * pageSize),
    };
  }

  async memberDues(email: string, id: string, throughPeriod?: string) {
    return this.memberContext(email, id, throughPeriod, true);
  }

  async memberDetails(email: string, id: string) {
    return this.memberContext(email, id);
  }

  async memberAccess(email: string, id: string) {
    await this.admin(email);
    assertMemberId(id);
    const config = await this.config();
    const member = await this.members.findById(id).select('+billingPeriods').lean().exec();
    if (!member) throw new NotFoundException('Socio no encontrado.');
    const financial = await this.core.assessHouseholdFinancialAccess(id);
    const inherited = (await inheritedReservationBlocks(this.members, [member])).has(String(member._id));
    return {
      memberId: id,
      ...reservationPermissions(
        member,
        financial,
        Boolean(!member.billingStartPeriod && config.autoBlockEnabled),
        inherited,
      ),
    };
  }

  private async generationPlan(id: string, through: string, now: Date, session?: ClientSession) {
    assertMemberId(id);
    assertPeriod(through);
    const person = await this.members
      .findById(id)
      .select('+billingPeriods +billingClosure')
      .session(session || null)
      .lean()
      .exec();
    if (!person) throw new NotFoundException('Socio no encontrado.');
    await this.validTitular(person, session);
    const family = person.partnerType === 'Titular'
      ? await this.members
          .find({ titularId: person._id, statePlayer: true })
          .select('+billingPeriods +billingClosure')
          .sort({ _id: 1 })
          .session(session || null)
          .lean()
          .exec()
      : [];
    const beneficiaries = [person, ...family.filter((charge) =>
      !charge.billingStartPeriod || charge.billingStartPeriod <= through,
    )];
    const config = await this.configs
      .findOne({ key: BILLING_CONFIG_KEY })
      .session(session || null)
      .lean()
      .exec();
    if (!config)
      throw new ServiceUnavailableException('Mensualidades pendientes de configuracion.');
    const existing = await this.dues
      .find({ beneficiaryId: { $in: beneficiaries.map((member) => member._id) }, period: { $lte: through } })
      .select({
        beneficiaryId: 1,
        period: 1,
        status: 1,
        amount: 1,
        currency: 1,
        pricingMode: 1,
        tariffVersionId: 1,
        memberTypeSnapshot: 1,
        settlementPaymentId: 1,
        paidAt: 1,
        voided: 1,
        archive: 1,
      })
      .sort({ period: 1, _id: 1 })
      .session(session || null)
      .lean()
      .exec();
    const plans = beneficiaries.map((member) => {
      try {
        return duesGenerationPlan(
          member,
          existing.filter((due) => String(due.beneficiaryId) === String(member._id)),
          through,
          config,
          now,
        );
      } catch (error) {
        if (member._id.equals(person._id)) throw error;
        throw new ConflictException(`${member.namePlayer}: ${(error as Error).message}`);
      }
    });
    const [primary] = plans;
    const members = plans.map((plan) => ({
      memberId: plan.memberId,
      name: plan.name,
      memberType: plan.memberType,
      newCount: plan.newCount,
      existingCount: plan.existingCount,
      total: plan.total,
      newRows: plan.newRows,
      existingRows: plan.existingRows,
    }));
    return {
      ...primary,
      newRows: plans.flatMap((plan) => plan.newRows.map((row) => ({ ...row, beneficiaryId: plan.memberId }))),
      existingRows: plans.flatMap((plan) => plan.existingRows.map((row) => ({ ...row, beneficiaryId: plan.memberId }))),
      newCount: plans.reduce((sum, plan) => sum + plan.newCount, 0),
      existingCount: plans.reduce((sum, plan) => sum + plan.existingCount, 0),
      total: plans.reduce((sum, plan) => sum + plan.total, 0),
      members,
      approvalHash: createHash('sha256')
        .update(JSON.stringify(plans.map((plan) => plan.approvalHash)))
        .digest('hex'),
    };
  }

  async previewDues(email: string, id: string, through: string) {
    await this.admin(email);
    return this.generationPlan(id, through, this.clock());
  }

  async generateDues(email: string, id: string, input: PrepareAdminDuesDto, key: string) {
    this.key(key);
    assertMemberId(id);
    assertPeriod(input.throughPeriod);
    if (!/^[a-f\d]{64}$/.test(input.approvalHash || ''))
      throw new BadRequestException('Revisa las cuotas antes de generar.');
    const actor = await this.admin(email);
    await this.indexesReady();
    const eventId = `membership:dues-generation:${actor._id}:${key}`;
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          id,
          throughPeriod: input.throughPeriod,
          approvalHash: input.approvalHash,
        }),
      )
      .digest('hex');
    const priorResult = (prior: AuditLog) => {
      if (prior.afterData?.requestHash !== requestHash)
        throw new ConflictException('La clave pertenece a otra generacion de cuotas.');
      return { ...prior.afterData.result, duplicate: true };
    };
    const now = this.clock();
    try {
      return await this.members.db.transaction(async (session) => {
        const currentActor = await this.admin(email, session);
        const prior = await this.audit.findOne({ eventId }).session(session).lean();
        if (prior) return priorResult(prior);
        const plan = await this.generationPlan(id, input.throughPeriod, now, session);
        if (plan.approvalHash !== input.approvalHash)
          throw new ConflictException('Los datos o las cuotas cambiaron. Vuelve a revisar.');
        for (const member of plan.members.filter((row) => row.newCount))
          await this.core.prepareDuesInSession(
            String(currentActor._id),
            member.memberId,
            plan.throughPeriod,
            session,
            now,
          );
        const result = {
          memberId: id,
          startPeriod: plan.startPeriod,
          throughPeriod: plan.throughPeriod,
          createdDues: plan.newCount,
          existingDues: plan.existingCount,
          total: plan.total,
        };
        await this.audit.create(
          [
            {
              eventId,
              entityType: 'MEMBERSHIP_PAYMENT',
              entityId: id,
              action: 'ADMIN_CREATE',
              performedBy: 'ADMIN',
              performedByUser: currentActor.namePlayer,
              performedByEmail: currentActor.email,
              timestamp: now,
              description: 'Generacion revisada de cuotas; no registra dinero recibido.',
              afterData: {
                requestHash,
                result,
                pricing: plan.newRows,
                existing: plan.existingRows,
              },
              metadata: { reason: 'MEMBERSHIP_DUES_GENERATION' },
            },
          ],
          { session },
        );
        return { ...result, duplicate: false };
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      const prior = await this.audit.findOne({ eventId }).lean().exec();
      if (prior) return priorResult(prior);
      throw new ConflictException('Las cuotas cambiaron durante la generacion. Vuelve a revisar.');
    }
  }

  private async validTitular(person: Register, session?: ClientSession) {
    if (person.partnerType === 'Titular') return;
    if (!person.titularId)
      throw new ConflictException(
        'Asocia la carga con un titular antes de habilitar mensualidades.',
      );
    const titular = await this.members
      .findById(person.titularId)
      .session(session || null)
      .lean()
      .exec();
    if (!titular || titular.partnerType !== 'Titular')
      throw new ConflictException('La asociacion con el titular requiere revision.');
  }

  private async enrollmentPlan(
    id: string,
    startPeriod: string,
    session?: ClientSession,
    reenroll = false,
    throughPeriod?: string,
  ): Promise<
    ReturnType<typeof initialEnrollmentPlan> & {
      previousThroughPeriod?: string;
      historicalTotal?: number;
      historical?: { id: string; period: string; amount: number }[];
    }
  > {
    assertMemberId(id);
    assertPeriod(startPeriod);
    const config = await this.configs
      .findOne({ key: BILLING_CONFIG_KEY })
      .session(session || null)
      .lean();
    if (!config)
      throw new ServiceUnavailableException('Mensualidades pendientes de configuracion.');
    assertConfiguration(config);
    const currentPeriod = monthAt(this.clock());
    if (startPeriod < config.billingStartsAtPeriod || startPeriod > currentPeriod)
      throw new BadRequestException(
        'El inicio debe estar entre el inicio del sistema y el mes actual.',
      );
    const person = await this.members
      .findById(id)
      .select('+billingPeriods +billingClosure')
      .session(session || null)
      .lean();
    if (!person) throw new NotFoundException('Socio no encontrado.');
    if (!reenroll && !person.statePlayer)
      throw new ConflictException('No se pueden habilitar mensualidades de una cuenta inactiva.');
    memberType(person);
    if (!reenroll && (person.billingStartPeriod || person.billingBaseline || person.billingPeriods))
      throw new ConflictException(
        'El socio ya tiene un inicio o historial de facturacion. No se puede reemplazar.',
      );
    if (reenroll) {
      const last = person.billingPeriods?.at(-1);
      if (
        person.statePlayer ||
        person.role === 'admin' ||
        !person.billingStartPeriod ||
        !last?.throughPeriod ||
        last.throughPeriod !== person.billingClosure?.throughPeriod ||
        person.billingClosure?.reason !== 'THREE_CONSECUTIVE_OVERDUE'
      )
        throw new ConflictException(
          'La reinscripcion requiere una baja automatica e historial valido.',
        );
      if (startPeriod !== currentPeriod || startPeriod <= last.throughPeriod)
        throw new BadRequestException(
          'La reinscripcion comienza en el mes actual, sin cobrar meses inactivos.',
        );
      if (
        await this.payments
          .exists({
            'allocations.beneficiaryId': person._id,
            ...uncertainMembershipPaymentFilter(this.clock()),
          })
          .session(session || null)
      )
        throw new ConflictException('Revisa los pagos inciertos antes de reinscribir.');
      if (
        await this.dues
          .exists({
            beneficiaryId: person._id,
            period: { $gte: startPeriod },
            status: { $ne: 'VOID' },
          })
          .session(session || null)
      )
        throw new ConflictException('Hay cuotas del nuevo periodo que requieren revision.');
    }
    await this.validTitular(person, session);
    if (
      !reenroll &&
      ((await this.dues.exists({ beneficiaryId: person._id }).session(session || null)) ||
        (await this.payments
          .exists({ 'allocations.beneficiaryId': person._id })
          .session(session || null)))
    )
      throw new ConflictException(
        'El socio tiene registros financieros que requieren revision antes de habilitar.',
      );
    if (!reenroll)
      return initialEnrollmentPlan(person, startPeriod, config, this.clock(), throughPeriod);
    const rows = periodsBetween(startPeriod, currentPeriod).map((period) => ({
      period,
      ...priceFor(person, period, config),
    }));
    const historical = reenroll
      ? await this.dues
          .find({
            beneficiaryId: person._id,
            period: { $lte: person.billingClosure.throughPeriod },
            status: 'OPEN',
          })
          .session(session || null)
          .sort({ period: 1 })
          .lean()
      : [];
    const plan = {
      memberId: id,
      name: person.namePlayer,
      memberType: person.partnerType,
      startPeriod,
      throughPeriod: currentPeriod,
      rows,
      total: rows.reduce((sum, row) => sum + row.amount, 0),
      currency: 'CLP',
      ...(reenroll
        ? {
            reenrollment: true,
            previousThroughPeriod: person.billingClosure.throughPeriod,
            historical: historical.map((due) => ({
              id: String(due._id),
              period: due.period,
              amount: due.amount,
            })),
            historicalTotal: historical.reduce((total, due) => total + due.amount, 0),
          }
        : {}),
    };
    const approvalHash = createHash('sha256')
      .update(
        JSON.stringify({
          ...plan,
          version: person.__v || 0,
          titularId: String(person.titularId || ''),
        }),
      )
      .digest('hex');
    return { ...plan, approvalHash };
  }

  async previewEnrollment(
    email: string,
    id: string,
    startPeriod: string,
    reenroll = false,
    throughPeriod?: string,
  ) {
    await this.admin(email);
    const plan = await this.enrollmentPlan(id, startPeriod, undefined, reenroll, throughPeriod);
    if (reenroll) return plan;
    return {
      ...plan,
      newRows: plan.rows,
      existingRows: [],
      newCount: plan.rows.length,
      existingCount: 0,
    };
  }

  async enroll(
    email: string,
    id: string,
    input: EnrollMembershipDto,
    key: string,
    reenroll = false,
  ) {
    this.key(key);
    assertMemberId(id);
    const reason = enrollmentReason(input.reason, reenroll);
    if (reenroll && input.throughPeriod !== undefined)
      throw new BadRequestException('La reinscripcion conserva su revision administrativa.');
    if (!/^[a-f\d]{64}$/.test(input.approvalHash || ''))
      throw new BadRequestException(
        'Revisa las cuotas e indica un motivo valido antes de habilitar.',
      );
    await this.admin(email);
    await this.indexesReady();
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ id, ...input, reason, reenroll }))
      .digest('hex');
    const now = this.clock();
    return this.members.db.transaction(async (session) => {
      const actor = await this.admin(email, session);
      const eventId = `membership:${reenroll ? 'reenrollment' : 'enrollment'}:${actor._id}:${key}`;
      const previous = await this.audit.findOne({ eventId }).session(session).lean();
      if (previous) {
        if (previous.afterData?.requestHash !== requestHash)
          throw new ConflictException('La clave de reintento pertenece a otra habilitacion.');
        return { ...previous.afterData.result, duplicate: true };
      }
      const plan = await this.enrollmentPlan(
        id,
        input.startPeriod,
        session,
        reenroll,
        input.throughPeriod,
      );
      if (plan.approvalHash !== input.approvalHash)
        throw new ConflictException(
          'Los datos o las tarifas cambiaron. Vuelve a revisar las cuotas.',
        );
      const updated = await this.members.updateOne(
        reenroll
          ? { _id: id, statePlayer: false, billingClosure: { $exists: true } }
          : {
              _id: id,
              statePlayer: true,
              billingStartPeriod: { $exists: false },
              billingPeriods: { $exists: false },
            },
        reenroll
          ? {
              $set: { statePlayer: true },
              $push: {
                billingPeriods: {
                  fromPeriod: plan.startPeriod,
                  approvedAt: now,
                  approvedBy: actor._id,
                  reason,
                },
              },
              $unset: { billingClosure: '' },
              $inc: { __v: 1 },
            }
          : {
              $set: {
                billingStartPeriod: plan.startPeriod,
                billingBaseline: {
                  throughPeriod: addMonths(plan.startPeriod, -1),
                  migrationId: eventId,
                  establishedAt: now,
                  establishedBy: actor.email,
                },
                billingPeriods: [
                  { fromPeriod: plan.startPeriod, approvedAt: now, approvedBy: actor._id, reason },
                ],
              },
              $inc: { __v: 1 },
            },
        { session, runValidators: true },
      );
      if (updated.modifiedCount !== 1)
        throw new ConflictException('El socio cambio durante la habilitacion.');
      if (reenroll) {
        const historical = await this.dues
          .find({ beneficiaryId: id, period: { $lte: plan.previousThroughPeriod }, status: 'OPEN' })
          .session(session)
          .lean();
        if (historical.length) {
          const archive = {
            at: now,
            approvedBy: actor._id,
            reason,
            reenrollmentPeriod: plan.startPeriod,
          };
          await this.dues.updateMany(
            { _id: { $in: historical.map((due) => due._id) }, status: 'OPEN' },
            { $set: { status: 'ARCHIVED', archive } },
            { session, runValidators: true },
          );
          await this.audit.create(
            [
              {
                eventId: `${eventId}:history`,
                entityType: 'MEMBERSHIP_PAYMENT',
                entityId: id,
                action: 'STATE_CHANGE',
                performedBy: 'ADMIN',
                performedByEmail: actor.email,
                description:
                  'Reinscripcion: cuotas anteriores conservadas como historico no exigible, sin registrar dinero.',
                beforeData: { dues: historical },
                afterData: { status: 'ARCHIVED', archive },
                metadata: { reason: 'MEMBERSHIP_REENROLLMENT_NON_COLLECTIBLE_HISTORY' },
                timestamp: now,
              },
            ],
            { session },
          );
        }
        const excluded = await this.dues
          .find({
            beneficiaryId: id,
            period: { $gte: plan.startPeriod, $lte: plan.throughPeriod },
            status: 'VOID',
          })
          .session(session)
          .lean();
        for (const due of excluded) {
          const person = await this.members.findById(id).session(session).lean();
          const config = await this.configs
            .findOne({ key: BILLING_CONFIG_KEY })
            .session(session)
            .lean();
          const price = priceFor(person, due.period, config);
          await this.dues.collection.updateOne(
            { _id: due._id, status: 'VOID' },
            {
              $set: { status: 'OPEN', ...price, updatedAt: now },
              $unset: { voided: '' },
            },
            { session },
          );
          await this.audit.create(
            [
              {
                eventId: `${eventId}:due:${due._id}`,
                entityType: 'MEMBERSHIP_PAYMENT',
                entityId: String(due._id),
                action: 'ADMIN_CREATE',
                performedBy: 'ADMIN',
                performedByEmail: actor.email,
                description:
                  'Cuota excluida reabierta por reinscripcion aprobada, sin registrar un pago.',
                beforeData: due,
                afterData: { status: 'OPEN', ...price },
                timestamp: now,
                metadata: { reason: 'MEMBERSHIP_REENROLLMENT_DUE' },
              },
            ],
            { session },
          );
        }
      }
      const rows = await this.core.prepareDuesInSession(
        String(actor._id),
        id,
        plan.throughPeriod,
        session,
        now,
      );
      const result = {
        memberId: id,
        startPeriod: plan.startPeriod,
        throughPeriod: plan.throughPeriod,
        createdDues: reenroll ? plan.rows.length : rows.length,
        total: plan.total,
      };
      await this.audit.create(
        [
          {
            eventId,
            entityType: 'MEMBERSHIP_PAYMENT',
            entityId: id,
            action: 'ADMIN_CREATE',
            performedBy: 'ADMIN',
            performedByUser: actor.namePlayer,
            performedByEmail: actor.email,
            description: reenroll
              ? 'Reinscripcion aprobada, conserva historico anterior no exigible y pagos reales.'
              : 'Inicio de mensualidades aprobado; no registra dinero recibido.',
            timestamp: now,
            beforeData: reenroll ? { active: false } : { enrolled: false },
            afterData: { requestHash, result, reason, pricing: plan.rows },
            metadata: { reason: reenroll ? 'MEMBERSHIP_REENROLLMENT' : 'MEMBERSHIP_ENROLLMENT' },
          },
        ],
        { session },
      );
      return { ...result, duplicate: false };
    });
  }

  private async memberContext(email: string, id: string, throughPeriod?: string, prepare = false) {
    const actor = await this.admin(email);
    const config = await this.config();
    if (prepare) await this.indexesReady();
    assertMemberId(id);
    const member = await this.members
      .findById(id)
      .select('+billingPeriods +billingClosure')
      .lean()
      .exec();
    if (!member) throw new NotFoundException('Socio no encontrado.');
    const family =
      member.partnerType === 'Titular'
        ? await this.members
            .find({ titularId: member._id })
            .select('+billingPeriods +billingClosure')
            .sort({ namePlayer: 1 })
            .lean()
            .exec()
        : [];
    const people = [member, ...family];
    for (const person of prepare ? people : []) {
      if (
        person.statePlayer &&
        person.billingStartPeriod &&
        ['Titular', 'Carga', 'Familiar'].includes(person.partnerType)
      )
        await this.core.prepareDues(String(actor._id), String(person._id), throughPeriod);
    }
    const dues = await this.dues
      .find({ beneficiaryId: { $in: people.map((person) => person._id) } })
      .sort({ period: 1, beneficiaryId: 1 })
      .lean()
      .exec();
    return {
      memberId: String(member._id),
      billing: {
        minimumStartPeriod: config.billingStartsAtPeriod,
        currentPeriod: monthAt(this.clock()),
      },
      members: people.map((person) => ({
        id: String(person._id),
        name: person.namePlayer,
        email: person.email,
        memberType: person.partnerType,
        titularId: person.titularId ? String(person.titularId) : undefined,
        active: person.statePlayer,
        billingStartPeriod: person.billingStartPeriod,
        historyReviewAvailable: Boolean(
          person.statePlayer &&
          person.billingStartPeriod &&
          person.billingBaseline &&
          person.billingPeriods === undefined &&
          !person.billingClosure,
        ),
        canReenroll: Boolean(
          !person.statePlayer && person.billingClosure?.reason === 'THREE_CONSECUTIVE_OVERDUE',
        ),
        billingPeriods: person.billingPeriods?.map((interval) => ({
          fromPeriod: interval.fromPeriod,
          throughPeriod: interval.throughPeriod,
          approvedAt: interval.approvedAt,
          reason: interval.reason,
        })),
        enrolled: Boolean(
          person.billingStartPeriod &&
          ['Titular', 'Carga', 'Familiar'].includes(person.partnerType),
        ),
      })),
      dues: dues.map((due) => ({
        id: String(due._id),
        beneficiaryId: String(due.beneficiaryId),
        period: due.period,
        dueAt: due.dueAt,
        amount: due.amount,
        status: due.status,
        pricingMode: due.pricingMode,
      })),
    };
  }

  async quote(email: string, dueIds: string[]) {
    const actor = await this.admin(email);
    await this.indexesReady();
    return this.core.quote(String(actor._id), dueIds);
  }

  async registerBankPayment(email: string, input: RegisterBankPaymentDto, idempotencyKey: string) {
    this.key(idempotencyKey);
    const actor = await this.admin(email);
    if (
      input.verified !== true ||
      !['BANK_TRANSFER', 'BANK_DEPOSIT', 'CASH'].includes(input.method)
    )
      throw new BadRequestException('Debes verificar la recepcion del pago completo.');
    assertAmount(input.amount);
    const payerName = input.payerName?.trim();
    const reference = input.reference?.trim() || undefined;
    const cash = input.method === 'CASH';
    if (!payerName) throw new BadRequestException('Indica el pagador.');
    if (cash && (input.reference !== undefined || input.matchingReferenceVerified === true))
      throw new BadRequestException(
        'El efectivo utiliza un folio interno, no una referencia bancaria.',
      );
    const now = this.clock();
    const paid = DateTime.fromISO(input.receivedDate, { zone: BILLING_TIMEZONE });
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(input.receivedDate) ||
      !paid.isValid ||
      paid.toISODate() !== input.receivedDate ||
      paid.toISODate() > DateTime.fromJSDate(now, { zone: BILLING_TIMEZONE }).toISODate()
    )
      throw new BadRequestException('La fecha del ingreso no es valida o esta en el futuro.');
    if (!Array.isArray(input.dueIds))
      throw new BadRequestException('Seleccion de cuotas invalida.');
    const canonical = {
      dueIds: [...input.dueIds].sort(),
      method: input.method,
      amount: input.amount,
      payerName,
      payerMemberId: input.payerMemberId || null,
      receivedDate: input.receivedDate,
      reference: reference || null,
      notes: input.notes?.trim() || '',
      matchingReferenceVerified: input.matchingReferenceVerified === true,
    };
    const hash = createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
    await this.indexesReady();
    const result = await this.payments.db.transaction(async (session) => {
      const currentAdmin = await this.admin(email, session);
      const existing = await this.payments
        .findOne({ 'idempotency.actorId': currentAdmin._id, 'idempotency.key': idempotencyKey })
        .session(session)
        .exec();
      if (existing) {
        if (existing.idempotency.hash !== hash)
          throw new ConflictException('La clave de reintento pertenece a otro contenido.');
        return {
          id: String(existing._id),
          publicReference: existing.publicReference,
          status: existing.status,
          duplicate: true,
        };
      }
      const quote = await this.core.quoteInSession(String(actor._id), input.dueIds, session, now);
      if (quote.amount !== input.amount)
        throw new BadRequestException(
          'El monto debe coincidir exactamente con las cuotas completas seleccionadas.',
        );
      const matchingPayment =
        cash || !reference
          ? null
          : await this.payments
              .findOne({
                status: 'CONFIRMED',
                method: { $in: ['BANK_TRANSFER', 'BANK_DEPOSIT'] },
                amount: quote.amount,
                'bank.reference': reference,
                'bank.receivedAt': paid.toJSDate(),
              })
              .session(session)
              .lean()
              .exec();
      if (matchingPayment && input.matchingReferenceVerified !== true)
        throw new ConflictException({
          code: 'BANK_REFERENCE_REVIEW',
          message:
            'Existe otro pago con igual referencia, fecha y monto. ' +
            'Verifica un ingreso distinto antes de continuar.',
        });
      const beneficiaries = await this.members
        .find({ _id: { $in: quote.allocations.map((row) => row.beneficiaryId) } })
        .session(session)
        .lean()
        .exec();
      const first = beneficiaries.find((person) =>
        String(person._id) === quote.allocations[0].beneficiaryId,
      );
      const holderId = first?.partnerType === 'Titular' ? first._id : first?.titularId;
      const holder = holderId
        ? await this.members.findOne({ _id: holderId, partnerType: 'Titular', statePlayer: true })
            .session(session).lean().exec()
        : null;
      if (!holder || String(input.payerMemberId) !== String(holder._id) || payerName !== holder.namePlayer)
        throw new BadRequestException('El pago debe registrarse a nombre del titular del grupo.');
      const payer = { memberId: holder._id, name: holder.namePlayer, email: holder.email };
      const publicReference = `membership_${randomUUID()}`;
      const [payment] = await this.payments.create(
        [
          {
            publicReference,
            payer,
            method: input.method,
            status: 'CONFIRMED',
            amount: quote.amount,
            currency: 'CLP',
            pricingMode: quote.pricingMode,
            allocations: quote.allocations.map((row) => ({
              ...row,
              beneficiaryName: beneficiaries.find(
                (person) => String(person._id) === row.beneficiaryId,
              )?.namePlayer,
            })),
            registeredBy: currentAdmin._id,
            ...(cash
              ? {
                  cash: {
                    receiptNumber: `CTQ-${publicReference.replace('membership_', '')}`,
                    receivedAt: paid.toJSDate(),
                  },
                }
              : { bank: { ...(reference ? { reference } : {}), receivedAt: paid.toJSDate() } }),
            paidAt: paid.toJSDate(),
            confirmedAt: now,
            notes: canonical.notes,
            idempotency: { actorId: currentAdmin._id, key: idempotencyKey, hash },
          },
        ],
        { session },
      );
      for (const allocation of quote.allocations) {
        const result = await this.dues
          .updateOne(
            { _id: allocation.dueId, status: 'OPEN', amount: allocation.amount },
            { $set: { status: 'PAID', settlementPaymentId: payment._id, paidAt: paid.toJSDate() } },
            { session },
          )
          .exec();
        if (result.modifiedCount !== 1)
          throw new ConflictException(
            'Una cuota cambio durante el registro. Recarga antes de continuar.',
          );
      }
      await this.audit.create(
        [
          {
            eventId: `${publicReference}:registered`,
            entityType: 'MEMBERSHIP_PAYMENT',
            entityId: String(payment._id),
            action: 'ADMIN_CREATE',
            performedBy: 'ADMIN',
            performedByUser: currentAdmin.namePlayer,
            performedByEmail: currentAdmin.email,
            afterData: {
              matchingReferencePaymentId: matchingPayment ? String(matchingPayment._id) : null,
              publicReference,
              method: input.method,
              amount: quote.amount,
              payerId: payer.memberId,
              allocations: quote.allocations,
            },
            description: 'Pago manual de mensualidades verificado y registrado por administracion.',
            timestamp: now,
          },
        ],
        { session },
      );
      return { id: String(payment._id), publicReference, status: payment.status, duplicate: false };
    });
    if (result.status === 'CONFIRMED') {
      try {
        await this.receipts?.deliver(result.publicReference);
      } catch {
        /* Payment remains confirmed; the receipt is reviewed separately. */
      }
    }
    return result;
  }

  async reverseBankPayment(email: string, id: string, reason: string, key: string) {
    this.key(key);
    assertMemberId(id);
    if (typeof reason !== 'string' || reason.trim().length < 5 || reason.trim().length > 1000)
      throw new BadRequestException('Indica el motivo de la anulacion.');
    await this.admin(email);
    await this.indexesReady();
    const now = this.clock();
    return this.payments.db.transaction(async (session) => {
      const actor = await this.admin(email, session);
      await this.members.updateOne({ _id: actor._id }, { $inc: { __v: 1 } }, { session }).exec();
      const payment = await this.payments.findById(id).session(session).exec();
      if (!payment) throw new NotFoundException('Pago no encontrado.');
      if (payment.method === 'MERCADO_PAGO')
        throw new BadRequestException(
          'Esta accion solo corrige registros manuales; no realiza reembolsos.',
        );
      if (payment.status === 'REVERSED') {
        if (
          payment.reversal?.idempotencyKey === key &&
          String(payment.reversal.actorId) === String(actor._id) &&
          payment.reversal.reason === reason.trim()
        )
          return { id, status: 'REVERSED', duplicate: true };
        throw new ConflictException('El registro ya esta anulado.');
      }
      if (payment.status !== 'CONFIRMED')
        throw new ConflictException('Solo puedes anular un registro confirmado.');
      const beneficiaries = new Map<string, Register>();
      for (const memberId of [
        ...new Set(payment.allocations.map((row) => String(row.beneficiaryId))),
      ].sort()) {
        await this.members.updateOne({ _id: memberId }, { $inc: { __v: 1 } }, { session });
        const person = await this.members
          .findById(memberId)
          .select('+billingPeriods')
          .session(session)
          .lean();
        if (!person) throw new ConflictException('El beneficiario requiere revision.');
        beneficiaries.set(memberId, person);
      }
      const archivedDueIds: string[] = [];
      for (const allocation of payment.allocations) {
        const intervals = beneficiaries.get(String(allocation.beneficiaryId)).billingPeriods;
        const historical = intervals?.length > 1 && allocation.period < intervals.at(-1).fromPeriod;
        const settlement = historical
          ? {
              status: 'ARCHIVED',
              archive: {
                at: now,
                approvedBy: actor._id,
                reason: reason.trim(),
                reenrollmentPeriod: intervals.at(-1).fromPeriod,
              },
            }
          : { status: 'OPEN' };
        if (historical) archivedDueIds.push(String(allocation.dueId));
        const result = await this.dues
          .updateOne(
            { _id: allocation.dueId, status: 'PAID', settlementPaymentId: payment._id },
            { $set: settlement, $unset: { settlementPaymentId: '', paidAt: '' } },
            { session },
          )
          .exec();
        if (result.modifiedCount !== 1)
          throw new ConflictException(
            'Una cuota ya no corresponde a este pago. Se requiere revision.',
          );
      }
      payment.status = 'REVERSED';
      payment.reversal = {
        actorId: actor._id,
        reason: reason.trim(),
        reversedAt: now,
        idempotencyKey: key,
      };
      await payment.save({ session });
      await this.audit.create(
        [
          {
            eventId: `${payment.publicReference}:reversed`,
            entityType: 'MEMBERSHIP_PAYMENT',
            entityId: id,
            action: 'UPDATE',
            performedBy: 'ADMIN',
            performedByUser: actor.namePlayer,
            performedByEmail: actor.email,
            beforeData: { status: 'CONFIRMED' },
            afterData: { status: 'REVERSED', reason: reason.trim(), archivedDueIds },
            description: 'Anulacion auditada de registro manual; no implica devolucion de dinero.',
            timestamp: now,
          },
        ],
        { session },
      );
      return { id, status: 'REVERSED', duplicate: false };
    });
  }

  async history(email: string, query: BillingAdminQueryDto) {
    await this.admin(email);
    await this.config();
    const filter: Record<string, unknown> = {};
    const allocation: Record<string, unknown> = {};
    if (query.period) allocation.period = query.period;
    if (query.beneficiaryId) {
      assertMemberId(query.beneficiaryId);
      allocation.beneficiaryId = new Types.ObjectId(query.beneficiaryId);
    }
    if (Object.keys(allocation).length) filter.allocations = { $elemMatch: allocation };
    if (query.method) filter.method = query.method;
    if (query.status) filter.status = query.status;
    const page = query.page || 1;
    const pageSize = query.pageSize ?? 20;
    const [items, total] = await Promise.all([
      this.payments
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean()
        .exec(),
      this.payments.countDocuments(filter).exec(),
    ]);
    const names = await this.members
      .find({
        _id: {
          $in: items.flatMap((item) =>
            [
              ...item.allocations.map((row) => row.beneficiaryId),
              item.registeredBy,
              item.reversal?.actorId,
            ].filter(Boolean),
          ),
        },
      })
      .select('namePlayer')
      .lean()
      .exec();
    const name = (id: unknown) =>
      names.find((person) => String(person._id) === String(id))?.namePlayer || 'Socio';
    return {
      page,
      pageSize,
      total,
      items: items.map((item) => ({
        id: String(item._id),
        publicReference: item.publicReference,
        method: item.method,
        status: item.status,
        amount: item.amount,
        currency: item.currency,
        paidAt: item.paidAt,
        createdAt: (item as any).createdAt,
        confirmedAt: item.confirmedAt,
        payer: {
          name: item.payer.name,
          memberId: item.payer.memberId ? String(item.payer.memberId) : null,
        },
        bank: item.bank,
        cash: item.cash,
        notes: item.notes,
        registeredBy: name(item.registeredBy),
        pricingMode: item.pricingMode,
        provider: item.provider
          ? {
              paymentId: item.provider.paymentId,
              status: item.provider.status,
              receivedAmount: item.provider.receivedAmount,
              currency: item.provider.currency,
            }
          : null,
        reviewReasons: item.reviewReasons,
        reversal: item.reversal
          ? {
              reason: item.reversal.reason,
              reversedAt: item.reversal.reversedAt,
              actor: name(item.reversal.actorId),
            }
          : null,
        allocations: item.allocations.map((row) => ({
          beneficiaryId: String(row.beneficiaryId),
          name: row.beneficiaryName || name(row.beneficiaryId),
          period: row.period,
          amount: row.amount,
        })),
        notificationStatus: null,
      })),
    };
  }
}
