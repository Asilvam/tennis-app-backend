import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model } from 'mongoose';
import { Register } from '../register/entities/register.entity';
import { MembershipBillingConfig } from './entities/membership-billing-config.entity';
import { MembershipDue } from './entities/membership-due.entity';
import { BILLING_CLOCK, MembershipBillingService } from './membership-billing.service';
import {
  assertCanManage,
  assertConfiguration,
  assertMemberId,
  assertPaymentPeriod,
  addMonths,
  ADMIN_ADVANCE_MONTHS,
  firstMissingFamilyPeriod,
  monthAt,
  reservationPermissions,
} from './billing.policy';
import { BILLING_CONFIG_KEY, BillingMember } from './billing.types';
import { MembershipMpService } from './billing-mp.service';
import { inheritedReservationBlocks, isReservationTitular } from './titular-reservation-access';

const bookingMemberFields =
  '_id namePlayer role statePlayer updatePayment partnerType titularId billingStartPeriod +billingPeriods';

@Injectable()
export class BillingPortalService {
  constructor(
    private readonly core: MembershipBillingService,
    private readonly config: ConfigService,
    @InjectModel(Register.name) private readonly members: Model<Register>,
    @InjectModel(MembershipDue.name) private readonly dues: Model<MembershipDue>,
    @InjectModel(MembershipBillingConfig.name)
    private readonly configs: Model<MembershipBillingConfig>,
    @Inject(BILLING_CLOCK) private readonly clock: () => Date,
    private readonly mp?: MembershipMpService,
  ) {}

  enabled() {
    return this.config.get<string>('MEMBERSHIP_PORTAL_ENABLED') === 'true';
  }

  private async actor(email: string) {
    if (typeof email !== 'string' || !email.trim())
      throw new ForbiddenException('Se requiere una sesion valida.');
    const actor = await this.members.findOne({ email: email?.trim().toLowerCase() }, '+billingPeriods').lean();
    if (!actor?.statePlayer) throw new ForbiddenException('La cuenta no esta activa.');
    return actor;
  }

  async access(email: string) {
    return {
      ...(await this.permissions(email)),
      mpEnabled: this.mp ? await this.mp.available() : false,
    };
  }

  async activeAccount(email: string) {
    const actor = await this.actor(email);
    return { role: actor.role, accountActive: true };
  }

  async permissions(email: string) {
    const actor = await this.actor(email);
    const inherited = (await inheritedReservationBlocks(this.members, [actor])).has(String(actor._id));
    const canPay = actor.partnerType === 'Titular';
    if (!this.enabled())
      return {
        ...reservationPermissions(actor, undefined, false, inherited),
        autoBlockEnabled: false,
        canPay,
        name: actor.namePlayer,
        role: actor.role,
        memberId: String(actor._id),
      };
    const config = await this.configs.findOne({ key: BILLING_CONFIG_KEY }).lean();
    if (!config)
      throw new ServiceUnavailableException('Mensualidades pendientes de configuracion.');
    assertConfiguration(config);
    const exempt = actor.role === 'admin';
    const review = !actor.billingStartPeriod && config.autoBlockEnabled && !exempt;
    const financial = config.autoBlockEnabled
      ? await this.core.assessHouseholdFinancialAccess(String(actor._id))
      : actor.billingStartPeriod
        ? await this.core.assessFinancialAccess(String(actor._id))
        : null;
    return {
      ...reservationPermissions(actor, financial || undefined, review, inherited),
      autoBlockEnabled: config.autoBlockEnabled,
      canPay,
      name: actor.namePlayer,
      role: actor.role,
      memberId: String(actor._id),
    };
  }

  private async bookingPermissions(people: BillingMember[], purpose: 'new' | 'existing', now = this.clock(), session?: ClientSession) {
    if (!people.length) return new Map<string, ReturnType<typeof reservationPermissions>>();
    const config = this.enabled()
      ? await this.configs.findOne({ key: BILLING_CONFIG_KEY }).session(session || null).lean()
      : null;
    if (this.enabled()) assertConfiguration(config);
    if (session && !config?.autoBlockEnabled)
      await this.members.updateMany(
        { _id: { $in: people.map((person) => person._id) } }, { $inc: { __v: 1 } }, { session },
      ).exec();
    const household = config?.autoBlockEnabled
      ? await this.core.assessBookingHouseholds(people, config, now, session)
      : new Map();
    const inherited = purpose === 'new' ? await inheritedReservationBlocks(this.members, people) : new Set<string>();
    return new Map(people.map((person) => {
      const id = String(person._id);
      // The titular's manual switch only affects new reservations, including for their household.
      const member = purpose === 'existing' && isReservationTitular(person)
        ? { ...person, updatePayment: true }
        : person;
      return [id, reservationPermissions(
        member, household.get(id), config?.autoBlockEnabled && !person.billingStartPeriod, inherited.has(id),
      )];
    }));
  }

  async bookingPlayers(email: string) {
    const actor = await this.actor(email);
    const candidates = await this.members.find({ statePlayer: true, _id: { $ne: actor._id } })
      .select(bookingMemberFields)
      .sort({ namePlayer: 1, _id: 1 }).lean().exec();
    const permissions = await this.bookingPermissions(candidates, 'new');
    return candidates.filter((person) => permissions.get(String(person._id))?.canReserve)
      .map((person) => ({ id: String(person._id), name: person.namePlayer }));
  }

  async assessBookingParticipants(
    requested: { id?: string; name?: string }[], now = this.clock(), session?: ClientSession,
    purpose: 'new' | 'existing' = 'existing',
  ) {
    if (!requested.length) return [];
    const ids = [...new Set(requested.map((person) => person.id)
      .filter((id) => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id)))];
    const legacyNames = [...new Set(requested.filter((person) => !person.id && person.name)
      .map((person) => person.name))];
    const candidates = await this.members.find({
      $or: [{ _id: { $in: ids } }, { namePlayer: { $in: legacyNames } }],
    }).select(bookingMemberFields).session(session || null)
      .lean().exec();
    const byId = new Map<string, BillingMember>();
    const byName = new Map<string, BillingMember | null>();
    for (const person of candidates) {
      byId.set(String(person._id), person);
      byName.set(person.namePlayer, byName.has(person.namePlayer) ? null : person);
    }
    const selected = requested.map(({ id, name }) => id
      ? typeof id === 'string' && byId.get(id.toLowerCase())
      : byName.get(name));
    const unique = new Map<string, BillingMember>();
    for (const person of selected) if (person) unique.set(String(person._id), person);
    const permissions = await this.bookingPermissions([...unique.values()], purpose, now, session);
    return selected.map((person) => person ? {
      id: String(person._id), name: person.namePlayer, ...permissions.get(String(person._id)),
    } : null);
  }

  async requireBookingPlayers(requested: { id?: string; name?: string; position: number }[]) {
    requested.filter((person) => person.id).forEach((person) => assertMemberId(person.id));
    const selected = (await this.assessBookingParticipants(requested, this.clock(), undefined, 'new')).map((person, index) => {
      if (!person)
        throw new BadRequestException(`Selecciona nuevamente al Jugador ${requested[index].position} de la lista.`);
      return person;
    });
    if (new Set(selected.map((person) => person.id)).size !== selected.length)
      throw new BadRequestException('Los jugadores de la reserva deben ser distintos.');
    return selected.map((person, index) => {
      if (!person.canReserve)
        throw new ForbiddenException({
          code: 'PARTICIPANT_RESERVATION_BLOCKED',
          message: `El Jugador ${requested[index].position} no esta habilitado para esta reserva.`,
        });
      return { id: person.id, name: person.name };
    });
  }

  async home(email: string, throughPeriod?: string) {
    const actor = await this.actor(email);
    const now = this.clock();
    const currentPeriod = monthAt(now);
    assertPaymentPeriod(throughPeriod || currentPeriod, now, actor.role);
    const indexes = await this.dues.collection.indexes();
    if (
      !indexes.some(
        (index) => index.unique && Object.keys(index.key).join(',') === 'beneficiaryId,period',
      )
    )
      throw new ServiceUnavailableException('Faltan indices financieros verificados.');
    const family =
      actor.partnerType === 'Titular'
        ? await this.members.find({ titularId: actor._id }, '+billingPeriods').sort({ namePlayer: 1 }).lean()
        : [];
    const people = [actor, ...family];
    // Reading the portal never issues dues, including when automatic generation is disabled.
    const dues = await this.dues
      .find({
        beneficiaryId: { $in: people.map((person) => person._id) },
        period: { $lte: addMonths(currentPeriod, ADMIN_ADVANCE_MONTHS) },
      })
      .sort({ period: 1, beneficiaryId: 1 })
      .lean();
    const last = dues.at(-1)?.period;
    const gap = last && last > currentPeriod ? firstMissingFamilyPeriod(people, dues, last) : undefined;
    return {
      memberId: String(actor._id),
      currentPeriod,
      advanceBlocked: !!gap && dues.some(row => row.status === 'OPEN' && row.period > currentPeriod && row.period >= gap),
      access: await this.access(email),
      members: people.map((person) => ({
        id: String(person._id),
        name: person.namePlayer,
        email: person.email,
        memberType: person.partnerType,
        active: person.statePlayer,
        enrolled: Boolean(person.billingStartPeriod),
      })),
      dues: dues.filter(row => !gap || row.period <= currentPeriod || row.period < gap).map((row) => ({
        id: String(row._id),
        beneficiaryId: String(row.beneficiaryId),
        period: row.period,
        dueAt: row.dueAt,
        amount: row.amount,
        status: row.status,
        pricingMode: row.pricingMode,
      })),
    };
  }

  async history(email: string, beneficiaryId?: string, page = 1) {
    const actor = await this.actor(email);
    const id = beneficiaryId || String(actor._id);
    assertMemberId(id);
    const person = await this.members.findById(id).lean();
    if (!person) throw new ForbiddenException('No puedes consultar este socio.');
    assertCanManage({ ...actor, role: 'user' }, person);
    return this.core.paymentHistory(String(actor._id), id, page);
  }
}
