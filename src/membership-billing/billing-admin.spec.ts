import { validate } from 'class-validator';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { AdminGuard } from '../auth/guards/admin.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BillingAdminEnabledGuard } from './billing-admin.guard';
import { MembershipMpController } from './billing-mp.controller';
import { MembershipMpService } from './billing-mp.service';
import { RegisterBankPaymentDto, ReverseBankPaymentDto } from './dto/register-bank-payment.dto';

describe('Bank administration contracts', () => {
  it('disables the administrative flow unless explicitly enabled', () => {
    for (const value of [undefined, 'false', true, '1']) {
      expect(() =>
        new BillingAdminEnabledGuard({
          get: () => value,
        } as unknown as ConfigService).canActivate(),
      ).toThrow();
    }
    expect(
      new BillingAdminEnabledGuard({ get: () => 'true' } as unknown as ConfigService).canActivate(),
    ).toBe(true);
  });
  const payload = () =>
    Object.assign(new RegisterBankPaymentDto(), {
      dueIds: ['100000000000000000000001'],
      method: 'BANK_TRANSFER',
      amount: 180,
      payerMemberId: '100000000000000000000002',
      payerName: 'usuario test 1',
      receivedDate: '2026-10-17',
      reference: 'bank-123',
      verified: true,
    });
  it('accepts only complete bank payments and no client-supplied actor/provider/status', async () => {
    expect(await validate(payload(), { whitelist: true, forbidNonWhitelisted: true })).toHaveLength(
      0,
    );
    for (const extra of [
      { actorId: '100000000000000000000001' },
      { status: 'CONFIRMED' },
      { provider: 'MERCADO_PAGO' },
    ]) {
      expect(
        await validate(Object.assign(payload(), extra), {
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      ).not.toHaveLength(0);
    }
  });
  it.each([
    { method: 'MERCADO_PAGO' },
    { amount: 0 },
    { amount: 180.1 },
    { verified: false },
    { dueIds: [] },
    { dueIds: ['bad'] },
  ])('rejects invalid bank contract %j', async (changes) => {
    expect(await validate(Object.assign(payload(), changes))).not.toHaveLength(0);
  });
  it('requires a reason for administrative reversal', async () => {
    expect(
      await validate(Object.assign(new ReverseBankPaymentDto(), { reason: '' })),
    ).not.toHaveLength(0);
    expect(
      await validate(Object.assign(new ReverseBankPaymentDto(), { reason: 'Registro equivocado' })),
    ).toHaveLength(0);
  });
});

describe('Administrative Mercado Pago verification', () => {
  const reference = 'membership-00000000-0000-4000-8000-000000000001';
  const email = 'fixture@example.invalid';
  const now = new Date('2026-12-06T20:00:00Z');

  function fixture({ role = 'admin', active = true, status = 'PENDING' } = {}) {
    const payment = {
      _id: 'attempt',
      status,
      checkout: { expectedCollectorId: '123', expiresAt: new Date('2026-12-06T18:00:00Z') },
    };
    const payments = {
      findOne: jest.fn(() => ({ lean: async () => payment })),
      findOneAndUpdate: jest.fn((_filter, update) => ({
        lean: async () => {
          if (update.$set.status) payment.status = update.$set.status;
          return payment;
        },
      })),
      db: { transaction: async (run: (session: object) => Promise<void>) => run({}) },
    };
    const member = { statePlayer: active, role };
    const members = {
      findOne: () => ({ session: () => ({ lean: () => ({ exec: async () => member }) }) }),
    };
    const audit = { create: jest.fn() };
    const config = {
      get: (key: string) => (key === 'MP_API_URL' ? 'https://mp.example.invalid' : 'fixture-api-key'),
    };
    const get = jest.spyOn(axios, 'get').mockResolvedValue({
      data: { ready: true, collectorId: '123', currency: 'CLP' },
    });
    const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { queued: 0 } });
    const service = new MembershipMpService(
      {} as any, config as any, payments as any, {} as any, members as any, audit as any, () => now,
    );
    return { service, payment, payments, audit, get, post };
  }

  afterEach(() => jest.restoreAllMocks());

  it('protects the action with the existing admin guards and passes the session identity', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, MembershipMpController.prototype.reconcileAdmin))
      .toEqual([JwtAuthGuard, AdminGuard, BillingAdminEnabledGuard]);
    const reconcileAdmin = jest.fn();
    new MembershipMpController({ reconcileAdmin } as any).reconcileAdmin({ user: { email } }, reference);
    expect(reconcileAdmin).toHaveBeenCalledWith(email, reference);
  });

  it.each([{ role: 'user' }, { active: false }])('rejects an unauthorized actor: %j', async actor => {
    const { service, post } = fixture(actor);
    await expect(service.reconcileAdmin(email, reference)).rejects.toMatchObject({ status: 403 });
    expect(post).not.toHaveBeenCalled();
  });

  it('closes an expired attempt only after the provider finds no payment', async () => {
    const { service, payments, audit, post } = fixture();
    await expect(service.reconcileAdmin(email, reference)).resolves.toEqual({ status: 'CANCELLED' });
    expect(post).toHaveBeenCalledWith('https://mp.example.invalid/membership/reconcile',
      { reference }, expect.objectContaining({ timeout: 15000 }));
    expect(payments.findOneAndUpdate).toHaveBeenLastCalledWith(
      { _id: 'attempt', status: 'PENDING', 'provider.paymentId': { $exists: false } },
      { $set: { status: 'CANCELLED', 'checkout.creationStatus': 'FAILED' } },
      expect.anything(),
    );
    expect(audit.create).toHaveBeenCalledTimes(1);
    await expect(service.reconcileAdmin(email, reference)).resolves.toEqual({ status: 'CANCELLED' });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not confirm an attempt just because the provider queued its verification', async () => {
    const { service, post, audit } = fixture();
    post.mockResolvedValue({ data: { queued: 1 } });
    await expect(service.reconcileAdmin(email, reference)).resolves.toEqual({ status: 'PENDING' });
    expect(audit.create).not.toHaveBeenCalled();
  });

  it('reports confirmation only when CTQ already applied it', async () => {
    const { service, post, payment } = fixture();
    post.mockImplementation(async () => {
      payment.status = 'CONFIRMED';
      return { data: { queued: 1 } };
    });
    await expect(service.reconcileAdmin(email, reference)).resolves.toEqual({ status: 'CONFIRMED' });
  });

  it('leaves the attempt pending when the provider lookup fails', async () => {
    const { service, post, payment, audit } = fixture();
    post.mockRejectedValue(new Error('provider unavailable'));
    await expect(service.reconcileAdmin(email, reference)).rejects.toMatchObject({ status: 503 });
    expect(payment.status).toBe('PENDING');
    expect(audit.create).not.toHaveBeenCalled();
  });

  it('does not search for payments in a different collector account', async () => {
    const { service, get, post, payment } = fixture();
    get.mockResolvedValue({ data: { ready: true, collectorId: '987', currency: 'CLP' } });
    await expect(service.reconcileAdmin(email, reference)).rejects.toMatchObject({ status: 503 });
    expect(post).not.toHaveBeenCalled();
    expect(payment.status).toBe('PENDING');
  });
});
