import axios from 'axios';
import { MembershipMpService } from './billing-mp.service';

describe('Change monthly checkout', () => {
  const reference = 'membership-11111111-1111-4111-8111-111111111111';
  const email = 'payer@example.invalid';
  const evidence = { expired: true, preferenceId: 'pref', collectorId: '99', reference, expiresAt: '2026-12-29T12:00:00Z' };
  const row = { _id: 'attempt', provider: { preferenceId: 'pref' }, checkout: { expectedCollectorId: '99' } };
  const setup = () => {
    const actor = { _id: 'payer', statePlayer: true, partnerType: 'Titular' };
    const members = { findOne: () => ({ session: () => ({ lean: () => ({ exec: async () => actor }) }) }) };
    const payments = {
      findOne: jest.fn().mockReturnValue({ lean: async () => row }),
      findOneAndUpdate: jest.fn().mockReturnValue({ lean: async () => row }),
      db: { transaction: (fn: (session: object) => Promise<void>) => fn({}) },
    };
    const audit = { create: jest.fn() };
    const config = { get: (key: string) => key === 'MP_API_URL' ? 'https://fixture.invalid' : 'fixture' };
    const service = new MembershipMpService(undefined, config as any, payments as any, undefined,
      members as any, audit as any, () => new Date('2026-12-29T12:01:00Z'));
    const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: evidence });
    return { service, payments, post, audit, actor };
  };
  afterEach(() => { jest.restoreAllMocks(); });
  it('releases only the authenticated payer’s unused link and records the change', async () => {
    const { service, payments, audit } = setup();
    await expect(service.expireCheckout(email, reference)).resolves.toEqual({ reference, status: 'CANCELLED' });
    expect(payments.findOneAndUpdate).toHaveBeenCalledWith(expect.objectContaining({
      'payer.memberId': 'payer', status: 'PENDING', 'provider.paymentId': { $exists: false },
      'provider.preferenceId': 'pref',
    }), expect.objectContaining({ $set: expect.objectContaining({
      status: 'CANCELLED', 'checkout.expiresAt': new Date(evidence.expiresAt),
    }) }), expect.anything());
    expect(audit.create).toHaveBeenCalledTimes(1);
  });
  it('cannot release a payment after a concurrent webhook', async () => {
    const { service, payments, audit } = setup();
    payments.findOneAndUpdate.mockReturnValue({ lean: async () => null });
    await expect(service.expireCheckout(email, reference)).rejects.toMatchObject({ status: 409 });
    expect(audit.create).not.toHaveBeenCalled();
  });
  it('refuses cargas and attempts owned by someone else', async () => {
    const { service, actor, post, payments } = setup();
    actor.partnerType = 'Carga';
    await expect(service.expireCheckout(email, reference)).rejects.toMatchObject({ status: 403 });
    actor.partnerType = 'Titular';
    payments.findOne.mockReturnValue({ lean: async () => null });
    await expect(service.expireCheckout(email, reference)).rejects.toMatchObject({ status: 409 });
    expect(post).not.toHaveBeenCalled();
  });
  it.each([{ expired: false }, { collectorId: 'wrong' }, { expiresAt: '2099-01-01' }, { reference: 'other' }])(
    'keeps the lock on invalid provider evidence %j', async change => {
      const { service, post, payments } = setup();
      post.mockResolvedValue({ data: { ...evidence, ...change } });
      await expect(service.expireCheckout(email, reference)).rejects.toMatchObject({ status: 409 });
      expect(payments.findOneAndUpdate).not.toHaveBeenCalled();
    });
});
