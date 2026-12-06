import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { Register } from '../register/entities/register.entity';
import { AuditLog } from '../audit-log/entities/audit-log.entity';
import { MembershipDue } from './entities/membership-due.entity';
import { MembershipPayment } from './entities/membership-payment.entity';
import { MembershipBillingConfig } from './entities/membership-billing-config.entity';
import {
  BillingConfiguration,
  BillingDue,
  BillingMember,
  BILLING_CONFIG_KEY,
} from './billing.types';
import {
  ADMIN_ADVANCE_MONTHS,
  addMonths,
  assertBillingStart,
  assertCanManage,
  assertCanPayDues,
  assertCompleteFamilyPayment,
  assertConfiguration,
  assertMemberId,
  assertPaymentPeriod,
  assertPaymentSelection,
  assertPeriod,
  dueAt,
  financialAccess,
  isBillablePeriod,
  monthAt,
  periodsBetween,
  priceFor,
} from './billing.policy';

export const BILLING_CLOCK = 'MEMBERSHIP_BILLING_CLOCK';

@Injectable()
export class MembershipBillingService {
  constructor(
    @InjectModel(MembershipDue.name) private readonly dues: Model<MembershipDue>,
    @InjectModel(MembershipPayment.name) private readonly payments: Model<MembershipPayment>,
    @InjectModel(MembershipBillingConfig.name)
    private readonly configs: Model<MembershipBillingConfig>,
    @InjectModel(Register.name) private readonly members: Model<Register>,
    @Inject(BILLING_CLOCK) private readonly clock: () => Date,
    @InjectModel(AuditLog.name) private readonly audit: Model<AuditLog>,
  ) {}

  private async configuration(session?: ClientSession): Promise<BillingConfiguration> {
    const config = await this.configs
      .findOne({ key: BILLING_CONFIG_KEY })
      .session(session || null)
      .lean()
      .exec();
    if (!config) throw new ServiceUnavailableException('Mensualidades aun no configuradas.');
    assertConfiguration(config);
    return config;
  }

  private async member(id: string, session?: ClientSession): Promise<BillingMember> {
    assertMemberId(id);
    const member = await this.members
      .findById(id)
      .select('+billingPeriods')
      .session(session || null)
      .lean()
      .exec();
    if (!member) throw new NotFoundException('Socio no encontrado.');
    return member;
  }

  async ensureMemberDues(
    member: BillingMember,
    through: string,
    config: BillingConfiguration,
    session: ClientSession,
  ) {
    assertPeriod(through);
    const start = assertBillingStart(member, config);
    if (!member.statePlayer)
      throw new ConflictException(
        'La facturacion de socios inactivos requiere revision administrativa.',
      );
    // Serialize against changes of type/titular and concurrent generation, using the existing member version.
    const lock = await this.members
      .updateOne({ _id: member._id }, { $inc: { __v: 1 } }, { session })
      .exec();
    if (lock.matchedCount !== 1)
      throw new ConflictException('El socio cambio durante la operacion.');
    for (const period of periodsBetween(start, through)) {
      if (!isBillablePeriod(member, period)) continue;
      const exists = await this.dues
        .findOne({ beneficiaryId: member._id, period })
        .session(session)
        .lean();
      if (exists) {
        const interval = member.billingPeriods?.find(
          (row, index) =>
            index > 0 &&
            row.fromPeriod <= period &&
            (!row.throughPeriod || row.throughPeriod >= period),
        );
        if (
          exists.status === 'VOID' &&
          exists.voided?.reason === 'MEMBERSHIP_TERMINATED' &&
          interval
        ) {
          if (!interval.approvedAt || !interval.approvedBy)
            throw new ConflictException('La reinscripcion requiere evidencia administrativa.');
          const now = this.clock();
          const price = priceFor(member, period, config);
          // Reopen only months covered by an explicitly approved new validity interval.
          const reopened = await this.dues.collection.updateOne(
            { _id: exists._id, status: 'VOID' },
            {
              $set: { status: 'OPEN', ...price, updatedAt: now },
              $unset: { voided: '' },
            },
            { session },
          );
          if (reopened.modifiedCount !== 1)
            throw new ConflictException('La cuota cambio durante la recuperacion de vigencia.');
          await this.audit.create(
            [
              {
                eventId: `membership:future-due:${exists._id}:${interval.fromPeriod}`,
                entityType: 'MEMBERSHIP_PAYMENT',
                entityId: String(exists._id),
                action: 'STATE_CHANGE',
                performedBy: 'SYSTEM',
                performedByUser: 'Mensualidades CTQ',
                timestamp: now,
                description:
                  'Cuota futura reabierta por vigencia de reinscripcion aprobada, sin registrar dinero.',
                beforeData: exists,
                afterData: { status: 'OPEN', ...price, approvedInterval: interval },
                metadata: { reason: 'MEMBERSHIP_REENROLLMENT_FUTURE_DUE' },
              },
            ],
            { session },
          );
        }
        continue;
      }
      const price = priceFor(member, period, config);
      await this.dues
        .updateOne(
          { beneficiaryId: member._id, period },
          {
            $setOnInsert: {
              beneficiaryId: member._id,
              period,
              dueAt: dueAt(period),
              status: 'OPEN',
              ...price,
            },
          },
          { upsert: true, runValidators: true, session },
        )
        .exec();
    }
  }

  async prepareDues(actorId: string, beneficiaryId: string, throughPeriod?: string) {
    assertMemberId(actorId);
    assertMemberId(beneficiaryId);
    const now = this.clock();
    const through = throughPeriod || monthAt(now);
    assertPeriod(through);
    if (through > addMonths(monthAt(now), ADMIN_ADVANCE_MONTHS))
      throw new BadRequestException('Solo puedes adelantar 12 meses ademas del actual.');
    return this.dues.db.transaction((session) =>
      this.prepareDuesInSession(actorId, beneficiaryId, through, session, now),
    );
  }

  async prepareDuesInSession(
    actorId: string,
    beneficiaryId: string,
    through: string,
    session: ClientSession,
    now: Date,
  ) {
    const actor = await this.member(actorId, session);
    const beneficiary = await this.member(beneficiaryId, session);
    assertCanManage(actor, beneficiary);
    assertPaymentPeriod(through, now, actor.role);
    const config = await this.configuration(session);
    if (through < assertBillingStart(beneficiary, config))
      throw new BadRequestException('Periodo anterior al inicio de facturacion del socio.');
    if (actorId !== beneficiaryId)
      await this.members.updateOne({ _id: actor._id }, { $inc: { __v: 1 } }, { session }).exec();
    await this.ensureMemberDues(beneficiary, through, config, session);
    return this.dues
      .find({ beneficiaryId: beneficiary._id, period: { $lte: through } })
      .session(session)
      .sort({ period: 1 })
      .lean()
      .exec();
  }

  async quote(actorId: string, dueIds: string[]) {
    assertMemberId(actorId);
    if (
      !Array.isArray(dueIds) ||
      !dueIds.length ||
      dueIds.length > 100 ||
      new Set(dueIds).size !== dueIds.length
    )
      throw new BadRequestException('Seleccion de cuotas invalida.');
    dueIds.forEach(assertMemberId);
    const now = this.clock();
    return this.dues.db.transaction((session) =>
      this.quoteInSession(actorId, dueIds, session, now),
    );
  }

  async quoteInSession(actorId: string, dueIds: string[], session: ClientSession, now: Date) {
    assertMemberId(actorId);
    if (
      !Array.isArray(dueIds) ||
      !dueIds.length ||
      dueIds.length > 100 ||
      new Set(dueIds).size !== dueIds.length
    )
      throw new BadRequestException('Seleccion de cuotas invalida.');
    dueIds.forEach(assertMemberId);
    const actor = await this.member(actorId, session);
    assertCanPayDues(actor);
    const selected = await this.dues
      .find({ _id: { $in: dueIds } })
      .session(session)
      .lean()
      .exec();
    if (selected.length !== dueIds.length)
      throw new BadRequestException('Una cuota no esta disponible.');
    const config = await this.configuration(session);
    const beneficiaryIds = [...new Set(selected.map((row) => String(row.beneficiaryId)))];
    const householdIds = new Set<string>();
    await this.members.updateOne({ _id: actor._id }, { $inc: { __v: 1 } }, { session }).exec();
    for (const id of beneficiaryIds.sort()) {
      const beneficiary = await this.member(id, session);
      assertCanManage(actor, beneficiary);
      if (!beneficiary.statePlayer)
        throw new ConflictException(
          'La facturacion de socios inactivos requiere revision administrativa.',
        );
      const titularId =
        beneficiary.partnerType === 'Titular' ? beneficiary._id : beneficiary.titularId;
      if (!titularId)
        throw new ConflictException('El socio necesita un titular asociado para registrar el pago.');
      householdIds.add(String(titularId));
      if (
        selected.some(
          (row) => String(row.beneficiaryId) === id && !isBillablePeriod(beneficiary, row.period),
        )
      )
        throw new ConflictException('Una cuota seleccionada esta fuera de la vigencia del socio.');
      const through = selected
        .filter((row) => String(row.beneficiaryId) === id)
        .map((row) => row.period)
        .sort()
        .at(-1);
      assertPaymentPeriod(through, now, actor.role);
      if (id !== actorId)
        await this.members
          .updateOne({ _id: beneficiary._id }, { $inc: { __v: 1 } }, { session })
          .exec();
      const issued = await this.dues
        .find({ beneficiaryId: beneficiary._id, period: { $lte: through } })
        .session(session)
        .lean();
      const missing = periodsBetween(assertBillingStart(beneficiary, config), through).some(
        (period) =>
          isBillablePeriod(beneficiary, period) && !issued.some((row) => row.period === period),
      );
      if (missing)
        throw new ConflictException(
          'Faltan cuotas anteriores por emitir. Solicita su generacion a administracion.',
        );
      if (
        selected.some((row) => String(row.beneficiaryId) === id && row.pricingMode === 'TEST') &&
        (!config.testPricing.enabled || !config.testPricing.memberIds.includes(id))
      )
        throw new ConflictException('La cuota de prueba requiere revisar su autorizacion.');
    }
    if (householdIds.size !== 1)
      throw new ConflictException('Registra un pago separado para cada grupo familiar.');
    const titularId = [...householdIds][0];
    const titular = await this.member(titularId, session);
    if (!titular.statePlayer || titular.partnerType !== 'Titular')
      throw new ConflictException('El grupo familiar no tiene un titular activo.');
    const cargas = await this.members
      .find({ titularId, partnerType: { $in: ['Carga', 'Familiar'] } })
      .select('_id statePlayer billingStartPeriod +billingPeriods')
      .session(session)
      .lean()
      .exec();
    const locked = new Set([actorId, ...beneficiaryIds]);
    const additionalIds = [titularId, ...cargas.map((person) => String(person._id))]
      .filter((id) => !locked.has(id));
    // Serialize against generation or edits even for family members omitted from the request.
    if (additionalIds.length)
      await this.members
        .updateMany({ _id: { $in: additionalIds } }, { $inc: { __v: 1 } }, { session })
        .exec();
    const familyIds = [
      titularId,
      ...cargas.filter((person) => person.statePlayer).map((person) => String(person._id)),
    ];
    const all = await this.dues
      .find({ beneficiaryId: { $in: familyIds } })
      .session(session)
      .lean()
      .exec();
    const through = selected.map((row) => row.period).sort().at(-1);
    for (const person of [titular, ...cargas.filter((row) => row.statePlayer)]) {
      if (!person.billingStartPeriod)
        throw new ConflictException('El grupo familiar tiene un inicio de mensualidades pendiente de aprobación.');
      if (person.billingStartPeriod > through) continue;
      if (periodsBetween(person.billingStartPeriod, through).some(
        (period) => isBillablePeriod(person, period) &&
          !all.some((row) => String(row.beneficiaryId) === String(person._id) && row.period === period),
      ))
        throw new ConflictException('Faltan cuotas del titular o sus cargas hasta el mes elegido. Genera las cuotas antes de cobrar.');
    }
    const amount = assertPaymentSelection(selected as BillingDue[], all as BillingDue[], now);
    assertCompleteFamilyPayment(selected as BillingDue[], all as BillingDue[],
      through > monthAt(now) ? through : monthAt(now));
    return {
      amount,
      currency: 'CLP',
      pricingMode: selected[0].pricingMode,
      allocations: selected.map((row) => ({
        dueId: String(row._id),
        beneficiaryId: String(row.beneficiaryId),
        period: row.period,
        amount: row.amount,
      })),
    };
  }

  async assessFinancialAccess(memberId: string) {
    const now = this.clock();
    const config = await this.configuration();
    const member = await this.member(memberId);
    const rows = await this.dues.find({ beneficiaryId: member._id }).lean().exec();
    return financialAccess(member, rows as BillingDue[], config, now);
  }

  async assessHouseholdFinancialAccess(memberId: string) {
    const now = this.clock();
    const config = await this.configuration();
    const actor = await this.member(memberId);
    let titular = actor;

    if (actor.partnerType !== 'Titular' && actor.titularId) {
      const linkedTitular = await this.members.findById(actor.titularId).select('+billingPeriods').lean().exec();
      if (linkedTitular?.partnerType === 'Titular') titular = linkedTitular as BillingMember;
    }

    const household =
      titular.partnerType === 'Titular'
        ? [
            titular,
            ...((await this.members
              .find({ titularId: titular._id })
              .select('+billingPeriods')
              .lean()
              .exec()) as BillingMember[]),
          ]
        : [actor];
    const householdIds = household.map((person) => person._id);
    const dues = (await this.dues
      .find({ beneficiaryId: { $in: householdIds } })
      .lean()
      .exec()) as BillingDue[];
    return this.evaluateHouseholdAccess(actor, household, dues, config, now);
  }

  async assessBookingHouseholds(actors: BillingMember[], config: BillingConfiguration, now: Date, session?: ClientSession) {
    if (!actors.length) return new Map<string, ReturnType<MembershipBillingService['evaluateHouseholdAccess']>>();
    const holderId = (person: BillingMember) => String(
      person.partnerType === 'Titular' ? person._id : person.titularId || person._id,
    );
    const holderIds = [...new Set(actors.map(holderId))];
    const related = (await this.members.find({
      $or: [{ _id: { $in: holderIds } }, { titularId: { $in: holderIds } }],
    }).select('_id role statePlayer partnerType titularId billingStartPeriod +billingPeriods')
      .session(session || null).lean().exec()) as BillingMember[];
    const people = new Map([...actors, ...related].map((person) => [String(person._id), person]));
    // Share the member locks used by payment and membership edits before cancelling a reservation.
    if (session)
      await this.members.updateMany(
        { _id: { $in: [...people.keys()] } }, { $inc: { __v: 1 } }, { session },
      ).exec();
    const groups = new Map<string, BillingMember[]>();
    for (const person of people.values()) {
      const root = holderId(person);
      const group = groups.get(root) || [];
      group.push(person);
      groups.set(root, group);
    }
    const dues = (await this.dues.find({ beneficiaryId: { $in: [...people.keys()] } })
      .session(session || null).lean().exec()) as BillingDue[];
    const duesByHolder = new Map<string, BillingDue[]>();
    for (const row of dues) {
      const root = holderId(people.get(String(row.beneficiaryId))!);
      const group = duesByHolder.get(root) || [];
      group.push(row);
      duesByHolder.set(root, group);
    }
    return new Map(actors.map((actor) => {
      const root = holderId(actor);
      const validHolder = people.get(root)?.partnerType === 'Titular';
      return [String(actor._id), this.evaluateHouseholdAccess(
        actor,
        validHolder ? groups.get(root)! : [actor],
        duesByHolder.get(root) || [],
        config,
        now,
      )];
    }));
  }

  private evaluateHouseholdAccess(
    actor: BillingMember, household: BillingMember[], dues: BillingDue[],
    config: BillingConfiguration, now: Date,
  ) {
    const assessments = household.map((person) =>
      financialAccess(
        person,
        dues.filter((row) => String(row.beneficiaryId) === String(person._id)),
        config,
        now,
      ),
    );
    const own =
      assessments[household.findIndex((person) => String(person._id) === String(actor._id))];
    const adminHousehold = household.some(
      (person) => person.partnerType === 'Titular' && person.role === 'admin',
    );
    const householdHasOverdueDues = assessments.some(
      (assessment) => assessment.accountActive && assessment.hasOverdueDues,
    );
    const householdBillingReviewRequired = assessments.some(
      (assessment) => assessment.billingReviewRequired,
    );

    return {
      ...own,
      exempt: own.exempt || adminHousehold,
      financiallyRestricted:
        actor.statePlayer &&
        config.autoBlockEnabled &&
        !adminHousehold &&
        actor.role !== 'admin' &&
        (householdHasOverdueDues || householdBillingReviewRequired),
      householdHasOverdueDues,
      householdBillingReviewRequired,
    };
  }

  async paymentHistory(actorId: string, beneficiaryId: string = actorId, page = 1, pageSize = 20) {
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100 ||
      !Number.isSafeInteger((page - 1) * pageSize)
    )
      throw new BadRequestException('Paginacion invalida.');
    const actor = await this.member(actorId);
    const beneficiary = await this.member(beneficiaryId);
    assertCanManage(actor, beneficiary);
    const beneficiaryKey = String(beneficiary._id);
    const id = new Types.ObjectId(beneficiaryKey);
    const filter =
      actor.role === 'admin' || String(actor._id) === String(beneficiary._id)
        ? { $or: [{ 'payer.memberId': id }, { 'allocations.beneficiaryId': id }] }
        : { 'allocations.beneficiaryId': id };
    const [rows, total] = await Promise.all([
      this.payments
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean()
        .exec(),
      this.payments.countDocuments(filter).exec(),
    ]);
    return {
      page,
      pageSize,
      total,
      items: rows.map((row) => {
        const complete = actor.role === 'admin' || String(row.payer.memberId) === String(actor._id);
        const allocations = row.allocations.filter(
          (item) => complete || String(item.beneficiaryId) === beneficiaryKey,
        );
        return {
          id: String(row._id),
          publicReference: row.publicReference,
          method: row.method,
          status: row.status,
          amount: complete ? row.amount : allocations.reduce((sum, item) => sum + item.amount, 0),
          currency: row.currency,
          paidAt: row.paidAt,
          pricingMode: row.pricingMode,
          payer: complete ? row.payer : { name: row.payer.name },
          allocations: allocations.map((item) => ({
            beneficiaryId: String(item.beneficiaryId),
            period: item.period,
            amount: item.amount,
          })),
        };
      }),
    };
  }
}
