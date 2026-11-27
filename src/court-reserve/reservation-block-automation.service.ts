import { ConflictException, Injectable, Logger, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { DateTime } from 'luxon';
import { ClientSession, Model } from 'mongoose';
import { AuditLogService } from '../audit-log/audit-log.service';
import { EmailService } from '../email/email.service';
import { buildReservationCancellationEmail } from '../email/templates/reservation-email.templates';
import { BILLING_TIMEZONE } from '../membership-billing/billing.types';
import { RegisterService } from '../register/register.service';
import { ReservationBlockDispatcher } from '../register/reservation-block-dispatcher';
import { CourtReserve } from './entities/court-reserve.entity';
import { previewParticipants, reservationBlockPreview, upcomingMatch } from './reservation-block-preview.policy';
import { ReservationSlotService } from './reservation-slot.service';

type Assessment = Awaited<ReturnType<RegisterService['assessBookingParticipants']>>[number];

@Injectable()
export class ReservationBlockAutomationService implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger(ReservationBlockAutomationService.name);

  constructor(
    @InjectModel(CourtReserve.name) private readonly reserves: Model<CourtReserve>,
    private readonly register: RegisterService,
    private readonly slots: ReservationSlotService,
    private readonly email: EmailService,
    private readonly audit: AuditLogService,
    private readonly dispatcher: ReservationBlockDispatcher,
    private readonly config: ConfigService,
  ) {}

  enabled() {
    return this.config.get<string>('MEMBERSHIP_RESERVATION_CANCELLATION_ENABLED') === 'true';
  }

  onModuleInit() {
    this.dispatcher.connect(async (email) => {
      if (!this.enabled()) return;
      try {
        const member = await this.register.findOneByEmail(email.trim().toLowerCase());
        if (member?.statePlayer && member.updatePayment === false) await this.process(new Date(), String(member._id));
      } catch {
        this.logger.error(
          'No se completo la revision de reservas tras el bloqueo manual. Se recuperara en el siguiente ciclo.',
        );
      }
    });
  }

  onApplicationBootstrap() {
    void this.recover();
  }

  @Cron('0 0 0 * * *', { timeZone: BILLING_TIMEZONE })
  async recover() {
    if (!this.enabled()) return;
    try {
      await this.process();
      const queued = await this.reserves
        .find({ 'membershipBlockCancellation.noticeStatus': 'PENDING' })
        .select('idCourtReserve')
        .lean()
        .exec();
      for (const reserve of queued) await this.deliver(reserve.idCourtReserve);
    } catch {
      this.logger.error('No se pudo recuperar la revision de reservas bloqueadas.');
    }
  }

  private triggered(people: Assessment[], manualId?: string) {
    return people.some(
      (person) =>
        person &&
        person.accountActive &&
        !person.canReserve &&
        (manualId
          ? person.id === manualId && person.manualReservationBlocked
          : person.manualReservationBlocked || person.reason === 'OVERDUE_DUES'),
    );
  }

  async paymentNeedsReview(reserve: CourtReserve, now = new Date(), session?: ClientSession) {
    if (reserve.membershipBlockCancellation || reserve.membershipBlockPaymentReview) return true;
    if (!this.enabled()) return false;
    const people = await this.register.assessBookingParticipants(previewParticipants(reserve), now, session);
    return (
      people.some((person) => !person?.canReserve) || new Set(people.map((person) => person?.id)).size !== people.length
    );
  }

  async process(now = new Date(), manualId?: string) {
    if (!this.enabled()) return;
    const today = DateTime.fromJSDate(now, { zone: BILLING_TIMEZONE }).toISODate();
    const rows = await this.reserves
      .find({
        dateToPlay: { $gte: today },
        isBlockedByAdmin: { $ne: true },
        $or: [{ state: true }, { state: false, reservationStatus: 'PENDING_PAYMENT', checkoutReady: true }],
      })
      .lean()
      .exec();
    const future = rows.filter((row) => upcomingMatch({ ...row, state: true }, now) === true);
    const groups = future.map(previewParticipants);
    const people = await this.register.assessBookingParticipants(groups.flat(), now);
    let offset = 0;
    for (const [index, reserve] of future.entries()) {
      const next = offset + groups[index].length;
      const applies = this.triggered(people.slice(offset, next), manualId);
      offset = next;
      if (!applies) continue;
      try {
        const cancelled = await this.apply(reserve.idCourtReserve, now, manualId);
        if (!cancelled) continue;
        await this.audit.logReserveCancellation(
          reserve.idCourtReserve,
          {
            dateToPlay: reserve.dateToPlay,
            court: reserve.court,
            turn: reserve.turn,
            player1: reserve.player1,
            player2: reserve.player2,
            player3: reserve.player3,
            player4: reserve.player4,
          },
          'SYSTEM',
          undefined,
          'Elegibilidad de participantes',
        );
        await this.deliver(reserve.idCourtReserve);
      } catch {
        this.logger.warn(`No se pudo procesar la elegibilidad de la reserva ${reserve.idCourtReserve}.`);
      }
    }
  }

  private async apply(reservationId: string, now: Date, manualId?: string) {
    return this.reserves.db.transaction(async (session) => {
      const reserve = await this.reserves
        .findOne({ idCourtReserve: reservationId })
        .select('+membershipBlockPaymentReview +membershipBlockCancellation')
        .session(session)
        .lean()
        .exec();
      if (!reserve || reserve.membershipBlockCancellation || upcomingMatch({ ...reserve, state: true }, now) !== true)
        return false;
      const participants = previewParticipants(reserve);
      const people = await this.register.assessBookingParticipants(participants, now, session);
      if (!this.triggered(people, manualId)) return false;
      if (!reserve.state) {
        if (
          reserve.reservationStatus === 'PENDING_PAYMENT' &&
          reserve.checkoutReady &&
          !reserve.membershipBlockPaymentReview &&
          (await this.slots.checkoutPending(reservationId, session))
        )
          await this.reserves
            .updateOne(
              { idCourtReserve: reservationId, state: false, reservationStatus: 'PENDING_PAYMENT' },
              { $set: { membershipBlockPaymentReview: true } },
              { session },
            )
            .exec();
        return false;
      }
      const decision = reservationBlockPreview(reserve, people, now);
      if (decision?.action !== 'WOULD_CANCEL' || !(await this.slots.releaseForMembershipBlock(reservationId, session)))
        return false;
      const overduePositions = participants.flatMap(({ position }, index) =>
        people[index]?.reason === 'OVERDUE_DUES' ? [position] : [],
      );
      const change = await this.reserves
        .updateOne(
          { idCourtReserve: reservationId, state: true, membershipBlockCancellation: { $exists: false } },
          {
            $set: {
              state: false,
              reservationStatus: 'CANCELLED',
              membershipBlockCancellation: {
                at: now,
                positions: decision.blockedPositions,
                overduePositions,
                paymentReview: decision.paymentReview,
                noticeStatus: 'PENDING',
              },
            },
          },
          { session },
        )
        .exec();
      if (change.modifiedCount !== 1) throw new ConflictException('La reserva cambio durante la revision.');
      return true;
    });
  }

  private async deliver(reservationId: string) {
    const reserve = await this.reserves
      .findOneAndUpdate(
        { idCourtReserve: reservationId, 'membershipBlockCancellation.noticeStatus': 'PENDING' },
        { $set: { 'membershipBlockCancellation.noticeStatus': 'CLAIMED' } },
        { new: true },
      )
      .select('+membershipBlockCancellation')
      .lean()
      .exec();
    if (!reserve) return;
    const { positions, overduePositions } = reserve.membershipBlockCancellation;
    let result = 'REVIEW';
    try {
      const reason = positions
        .map(
          (position) =>
            `Jugador ${position}: ${
              overduePositions.includes(position) ? 'mensualidad en mora' : 'bloqueo administrativo'
            }`,
        )
        .join('; ');
      await this.email.sendEmail(
        {
          to: reserve.ownerEmail.trim(),
          subject: 'Reserva anulada - Club de Tenis Quintero',
          html: buildReservationCancellationEmail({
            reserve,
            formattedDate: DateTime.fromISO(reserve.dateToPlay).toFormat('dd-MM-yyyy'),
            courtNumber: reserve.court.replace('Cancha ', ''),
            reason,
          }),
        },
        `membership-reservation-cancellation:${reservationId}`,
        10000,
      );
      result = 'SENT';
    } catch {
      // A lost SMTP response cannot tell us whether delivery occurred. Never resend automatically.
      this.logger.warn(`Aviso de anulacion pendiente de revision: ${reservationId}.`);
    }
    await this.reserves
      .updateOne(
        { idCourtReserve: reservationId, 'membershipBlockCancellation.noticeStatus': 'CLAIMED' },
        { $set: { 'membershipBlockCancellation.noticeStatus': result } },
      )
      .exec();
  }
}
