import mongoose from 'mongoose';
import { Register, RegisterSchema } from '../register/entities/register.entity';
import { MembershipPayment, MembershipPaymentSchema } from './entities/membership-payment.entity';
import { BillingReceiptService } from './billing-receipt.service';

const uri = process.env.BILLING_TEST_MONGO_URI;

(uri ? describe : describe.skip)('confirmed membership receipt with isolated MongoDB', () => {
  let db: mongoose.Connection;
  let members: mongoose.Model<Register>;
  let payments: mongoose.Model<MembershipPayment>;
  let send: jest.Mock;
  let canReserve: boolean;
  let service: BillingReceiptService;
  let titular: mongoose.HydratedDocument<Register>;
  let carga: mongoose.HydratedDocument<Register>;

  beforeAll(async () => {
    const target = new URL(uri);
    if (target.hostname !== '127.0.0.1' || !/^\/ctq_billing_test_[\w]+$/.test(target.pathname))
      throw new Error('Receipt tests require isolated local MongoDB.');
    target.pathname += '_receipts';
    db = await mongoose
      .createConnection(target.toString(), { autoCreate: false, autoIndex: false })
      .asPromise();
    if (!(await db.db.admin().command({ hello: 1 })).setName)
      throw new Error('Replica set required.');
    members = db.model(Register.name, RegisterSchema);
    payments = db.model(MembershipPayment.name, MembershipPaymentSchema);
    await members.createCollection();
    await payments.createCollection();
  });

  beforeEach(async () => {
    await members.deleteMany({});
    await payments.deleteMany({});
    canReserve = true;
    send = jest.fn().mockResolvedValue(undefined);
    service = new BillingReceiptService(
      payments,
      members,
      { sendEmail: send } as any,
      { get: () => ({ permissions: async () => ({ canReserve }) }) } as any,
    );
    titular = await members.create({
      namePlayer: 'Titular de prueba',
      email: 'titular@example.invalid',
      cellular: '100',
      pwd: 'fixture',
      statePlayer: true,
      partnerType: 'Titular',
    });
    carga = await members.create({
      namePlayer: 'Carga de prueba',
      email: 'carga@example.invalid',
      cellular: '101',
      pwd: 'fixture',
      statePlayer: true,
      partnerType: 'Carga',
      titularId: titular._id,
    });
  });

  afterAll(async () => {
    if (db) {
      await db.dropDatabase();
      await db.close();
    }
  });

  async function payment(status: 'CONFIRMED' | 'PENDING' = 'CONFIRMED') {
    return payments.create({
      publicReference: 'membership_fixture_receipt',
      payer: { name: 'Tercero que deposito', email: 'tercero@example.invalid' },
      method: 'BANK_DEPOSIT',
      status,
      amount: 230,
      currency: 'CLP',
      pricingMode: 'TEST',
      paidAt: new Date('2026-12-02T02:00:00Z'),
      confirmedAt: new Date('2026-12-02T15:00:00Z'),
      registeredBy: titular._id,
      bank: { reference: 'fixture-bank', receivedAt: new Date('2026-12-02T15:00:00Z') },
      allocations: [
        {
          dueId: new mongoose.Types.ObjectId(),
          beneficiaryId: titular._id,
          period: '2026-12',
          amount: 180,
          beneficiaryName: titular.namePlayer,
        },
        {
          dueId: new mongoose.Types.ObjectId(),
          beneficiaryId: carga._id,
          period: '2026-12',
          amount: 50,
          beneficiaryName: carga.namePlayer,
        },
      ],
    });
  }

  it('sends once to the holder with amounts, method, periods and beneficiaries, even with concurrent callbacks', async () => {
    await payment();
    await Promise.all([
      service.deliver('membership_fixture_receipt'),
      service.deliver('membership_fixture_receipt'),
    ]);
    const row = await payments.findOne().lean();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'titular@example.invalid' });
    expect(send.mock.calls[0][0].html).toContain('Titular de prueba');
    expect(send.mock.calls[0][0].html).toContain('Carga de prueba');
    expect(send.mock.calls[0][0].html).toContain('2026-12');
    expect(send.mock.calls[0][0].html).toContain('230');
    expect(send.mock.calls[0][0].html).toContain('Deposito bancario');
    expect(send.mock.calls[0][0].html).toContain('01-12-2026');
    expect(send.mock.calls[0][0].html).toContain('habilitada para reservar nuevamente');
    expect(row.receiptNotice.status).toBe('SENT');
    await service.deliver('membership_fixture_receipt');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not promise restored booking when a manual restriction remains', async () => {
    canReserve = false;
    await payment();
    await service.deliver('membership_fixture_receipt');
    expect(send.mock.calls[0][0].html).not.toContain('habilitada para reservar nuevamente');
  });

  it('keeps a confirmed payment and marks an uncertain SMTP result for review without retrying', async () => {
    await payment();
    send.mockRejectedValueOnce(new Error('response lost'));
    await service.deliver('membership_fixture_receipt');
    await service.deliver('membership_fixture_receipt');
    const row = await payments.findOne().lean();
    expect(row.status).toBe('CONFIRMED');
    expect(row.receiptNotice.status).toBe('REVIEW');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not send for pending payments', async () => {
    await payment('PENDING');
    await service.deliver('membership_fixture_receipt');
    expect(send).not.toHaveBeenCalled();
    expect((await payments.findOne().lean()).receiptNotice).toBeUndefined();
  });
});
