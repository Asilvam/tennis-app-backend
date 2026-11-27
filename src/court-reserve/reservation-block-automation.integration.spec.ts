import mongoose from 'mongoose';
import { CourtReserve, CourtReserveSchema } from './entities/court-reserve.entity';
import { ReservationSlot, ReservationSlotSchema } from './entities/reservation-slot.entity';
import { ReservationSlotService } from './reservation-slot.service';
import { ReservationBlockAutomationService } from './reservation-block-automation.service';
import { ReservationBlockDispatcher } from '../register/reservation-block-dispatcher';
import { CourtReserveService } from './court-reserve.service';
import { MercadoPagoPaymentStatus } from './dto/payment-confirmation.dto';
import { PaymentCallbackEffectStatus } from './entities/payment-callback-effect.entity';

const uri = process.env.BILLING_TEST_MONGO_URI;
const cutoff = new Date('2026-12-06T03:00:00.000Z');
const owner = 'fixture-owner@example.invalid';
const first = '100000000000000000000001';
const second = '100000000000000000000002';

(uri ? describe : describe.skip)('Reservation block automation with isolated MongoDB', () => {
  let db: mongoose.Connection;
  let reserves: mongoose.Model<CourtReserve>;
  let holds: mongoose.Model<ReservationSlot>;
  let slots: ReservationSlotService;
  let automation: ReservationBlockAutomationService;
  let dispatcher: ReservationBlockDispatcher;
  let court: CourtReserveService;
  let config: { get: (key: string) => string };
  let email: { sendEmail: jest.Mock };
  let audit: { logReserveCancellation: jest.Mock; logPaymentEffect: jest.Mock };
  let enabled: boolean;
  let blocked: string | undefined;
  let manual: boolean;

  beforeAll(async () => {
    const url = new URL(uri);
    if (url.hostname !== '127.0.0.1' || !/^\/ctq_billing_test_[\w]+$/.test(url.pathname))
      throw new Error('Only isolated local billing databases are allowed.');
    url.pathname += '_reservation_blocks';
    db = await mongoose
      .createConnection(url.toString(), {
        autoCreate: false,
        autoIndex: false,
      })
      .asPromise();
    if (!(await db.db.admin().command({ hello: 1 })).setName) throw new Error('Replica set required.');
    reserves = db.model(CourtReserve.name, CourtReserveSchema);
    holds = db.model(ReservationSlot.name, ReservationSlotSchema);
    for (const model of [reserves, holds]) {
      await model.createCollection();
      await model.createIndexes();
    }
  });

  beforeEach(async () => {
    await reserves.deleteMany({});
    await holds.deleteMany({});
    enabled = true;
    blocked = second;
    manual = false;
    config = { get: (key) => (key === 'MEMBERSHIP_RESERVATION_CANCELLATION_ENABLED' && enabled ? 'true' : undefined) };
    dispatcher = new ReservationBlockDispatcher();
    slots = new ReservationSlotService(holds, reserves, config as any);
    email = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    audit = { logReserveCancellation: jest.fn(), logPaymentEffect: jest.fn() };
    const register = {
      findOneByEmail: jest.fn().mockResolvedValue({ _id: second, statePlayer: true, updatePayment: false }),
      assessBookingParticipants: jest.fn(async (players, now) =>
        players.map((player) => {
          const restricted = player.id === blocked && (manual || now >= cutoff);
          return {
            id: player.id,
            name: player.name,
            accountActive: true,
            canReserve: !restricted,
            manualReservationBlocked: restricted && manual,
            reason: restricted ? (manual ? 'LEGACY_ACCESS_REVIEW' : 'OVERDUE_DUES') : null,
          };
        }),
      ),
    };
    automation = new ReservationBlockAutomationService(
      reserves,
      register as any,
      slots,
      email as any,
      audit as any,
      dispatcher,
      config as any,
    );
    automation.onModuleInit();
    const effects = {
      executeOnce: async (_key, _effect, _id, _status, apply) => ({
        status: PaymentCallbackEffectStatus.PROCESSED,
        processed: true,
        value: await apply(),
      }),
    };
    court = new CourtReserveService(
      reserves,
      register as any,
      email as any,
      audit as any,
      effects as any,
      slots,
      undefined,
      automation,
    );
  });

  afterAll(async () => {
    if (db) {
      await db.dropDatabase();
      await db.close();
    }
  });

  async function fixture(changes: Partial<CourtReserve> = {}, status: ReservationSlot['status'] = 'CONFIRMED') {
    const reserve = await reserves.create({
      idCourtReserve: 'fixture-reserve',
      dateToPlay: '2026-12-06',
      court: 'Cancha 1',
      turn: '08:15-10:00',
      player1: 'Titular fixture',
      player2: 'Socio fixture',
      player1Id: first,
      player2Id: second,
      ownerEmail: owner,
      reservationStatus: 'CONFIRMED',
      ...changes,
    });
    await holds.create({
      _id: JSON.stringify([reserve.dateToPlay, reserve.court, reserve.turn]),
      reservationId: reserve.idCourtReserve,
      dateToPlay: reserve.dateToPlay,
      court: reserve.court,
      turn: reserve.turn,
      status,
      expiresAt: new Date(cutoff.getTime() + 60_000),
    });
    return reserve.idCourtReserve;
  }

  const read = (id: string) =>
    reserves
      .findOne({ idCourtReserve: id })
      .select('+membershipBlockCancellation +membershipBlockPaymentReview')
      .lean()
      .exec();

  it('does not act before the cutoff or when disabled, then cancels and only notifies the owner once', async () => {
    const id = await fixture();
    await automation.process(new Date(cutoff.getTime() - 1));
    enabled = false;
    await automation.process(cutoff);
    expect((await read(id)).state).toBe(true);
    expect(email.sendEmail).not.toHaveBeenCalled();
    enabled = true;
    await Promise.all([automation.process(cutoff), automation.process(cutoff)]);
    expect(await read(id)).toMatchObject({
      state: false,
      reservationStatus: 'CANCELLED',
      membershipBlockCancellation: { positions: [2], noticeStatus: 'SENT' },
    });
    expect((await holds.findOne({ reservationId: id })).status).toBe('RELEASED');
    expect(email.sendEmail).toHaveBeenCalledTimes(1);
    expect(email.sendEmail.mock.calls[0][0]).toMatchObject({ to: owner });
    expect(email.sendEmail.mock.calls[0][0].html).toContain('Jugador 2: mensualidad en mora');
  });

  it('runs immediately on a manual block and never resends an uncertain notice', async () => {
    const id = await fixture({ dateToPlay: '2099-12-06' });
    manual = true;
    email.sendEmail.mockRejectedValueOnce(new Error('response lost'));
    await dispatcher.paymentBlocked('fixture-manual@example.invalid');
    await dispatcher.paymentBlocked('fixture-manual@example.invalid');
    expect(await read(id)).toMatchObject({
      state: false,
      membershipBlockCancellation: { positions: [2], noticeStatus: 'REVIEW' },
    });
    expect(email.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('protects a paid Player 1 only; preserves the payment if Player 2 subsequently blocks', async () => {
    blocked = first;
    const paymentIdempotencyKey = 'paid-light-reservation-fixture';
    const id = await fixture({
      isPaidNight: true,
      wasPaid: true,
      paymentStatus: 'approved',
      paidAt: new Date(cutoff.getTime() - 1000),
      paymentIdempotencyKey,
    });
    await automation.process(cutoff);
    expect((await read(id)).state).toBe(true);
    blocked = second;
    await automation.process(cutoff);
    await court.updateStateReserve(id, paymentIdempotencyKey);
    expect(await read(id)).toMatchObject({
      state: false,
      wasPaid: true,
      paymentIdempotencyKey,
      reservationStatus: 'CANCELLED',
      membershipBlockCancellation: { paymentReview: true },
    });
    expect((await holds.findOne({ reservationId: id })).status).toBe('RELEASED');
  });

  it('leaves an in-flight payment untouched, recording late approval for review without a confirmation email', async () => {
    const id = await fixture(
      { isPaidNight: true, reservationStatus: 'PENDING_PAYMENT', checkoutReady: true },
      'CHECKOUT',
    );
    await automation.process(cutoff);
    expect(await read(id)).toMatchObject({
      state: false,
      wasPaid: false,
      reservationStatus: 'PENDING_PAYMENT',
      membershipBlockPaymentReview: true,
    });
    expect((await holds.findOne({ reservationId: id })).status).toBe('CHECKOUT');
    expect(email.sendEmail).not.toHaveBeenCalled();
    blocked = undefined;
    await court.updateStateReserve(id, 'late-payment-reservation-fixture');
    expect(await read(id)).toMatchObject({
      state: false,
      wasPaid: true,
      reservationStatus: 'PAYMENT_REVIEW_REQUIRED',
      membershipBlockPaymentReview: true,
    });
    await expect(
      court.sendEmailConfirmation(id, MercadoPagoPaymentStatus.APPROVED, 'late-email-fixture'),
    ).resolves.toMatchObject({ skipped: 'PAYMENT_REVIEW_REQUIRED' });
    expect(email.sendEmail).not.toHaveBeenCalled();
  });
});
