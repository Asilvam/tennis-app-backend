import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BillingLifecycleController } from './billing-lifecycle.controller';
import { BillingLifecycleService } from './billing-lifecycle.service';
import { UpdateBillingAutomationDto } from './dto/billing-automation.dto';
import { proposedBillingConfiguration } from './billing.types';

describe('Billing automation control contract', () => {
  const input = { setting: 'generation', enabled: false, revision: 'a'.repeat(64) };
  const errors = (body: unknown) =>
    validate(plainToInstance(UpdateBillingAutomationDto, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it.each(['generation', 'autoBlock'])('accepts only explicit booleans for %s', async (setting) => {
    expect(await errors({ ...input, setting })).toHaveLength(0);
    expect(await errors({ ...input, setting, enabled: true })).toHaveLength(0);
  });
  it.each([undefined, null, 'false', 'true', 0, 1])(
    'rejects coerced enabled=%s',
    async (enabled) => {
      expect((await errors({ ...input, enabled })).length).toBeGreaterThan(0);
    },
  );
  it('forbids tariff, review and termination changes from this endpoint', async () => {
    for (const body of [
      { ...input, setting: 'termination' },
      { ...input, migrationReviewed: true },
      { ...input, automation: { terminationEnabled: false } },
      { ...input, revision: 'stale' },
    ])
      expect((await errors(body)).length).toBeGreaterThan(0);
  });
  it('delegates using the authenticated email, never a client-supplied identity', async () => {
    const lifecycle = { automationSettings: jest.fn(), updateAutomationSettings: jest.fn() };
    const controller = new BillingLifecycleController(
      lifecycle as unknown as BillingLifecycleService,
    );
    const request = { user: { email: 'admin@example.invalid' } };
    controller.settings(request);
    controller.updateSettings(request, input as UpdateBillingAutomationDto);
    expect(lifecycle.automationSettings).toHaveBeenCalledWith(request.user.email);
    expect(lifecycle.updateAutomationSettings).toHaveBeenCalledWith(request.user.email, input);
  });
});

describe('Monthly generation scheduling', () => {
  const setup = () => {
    let now = new Date('2026-12-01T03:00:00Z');
    const config = {
      ...proposedBillingConfiguration(),
      activation: { migrationReviewed: true },
      automation: { enabled: true, approvedBy: 'fixture', approvedAt: now },
    };
    const member = { _id: 'fixture' };
    const members = {
      find: jest.fn(() => ({ select: () => ({ lean: () => ({ cursor: () => [member] }) }) })),
    };
    const audit = {
      exists: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({}),
      collection: { indexes: async () => [{ unique: true, key: { eventId: 1 } }] },
    };
    const dues = {
      collection: { indexes: async () => [{ unique: true, key: { beneficiaryId: 1, period: 1 } }] },
    };
    const configs = { findOne: jest.fn(() => ({ session: () => ({ lean: async () => config }) })) };
    const lifecycle = new BillingLifecycleService(
      undefined,
      dues as any,
      undefined,
      configs as any,
      members as any,
      audit as any,
      undefined,
      { get: (key: string) => key === 'MEMBERSHIP_BILLING_ADMIN_ENABLED' ? 'true' : undefined } as any,
      () => now,
    );
    const processMember = jest
      .spyOn(lifecycle, 'processMember')
      .mockResolvedValue({ outcome: 'GENERATED', created: 1 });
    return { lifecycle, audit, members, configs, config, processMember, clock: (value: string) => (now = new Date(value)) };
  };

  it.each([
    ['2026-12-25T02:59:59Z', '2026-12'],
    ['2026-12-25T03:00:00Z', '2027-01'],
    ['2027-01-01T03:00:00Z', '2027-01'],
    ['2027-06-25T03:59:59Z', '2027-06'],
    ['2027-06-25T04:00:00Z', '2027-07'],
  ])('uses Santiago time on startup at %s to issue through %s', async (time, period) => {
    const { lifecycle, audit, clock } = setup();
    clock(time);
    await lifecycle.tick();
    expect(audit.updateOne).toHaveBeenCalledWith(
      { eventId: 'membership:generation-complete:' + period },
      expect.any(Object), expect.objectContaining({ upsert: true }),
    );
  });

  it('recovers a missed 25th, retries partial batches and skips the same period on day 1', async () => {
    const { lifecycle, audit, processMember, clock } = setup();
    clock('2026-12-29T15:00:00Z');
    processMember.mockResolvedValueOnce({ outcome: 'DISABLED' });
    await lifecycle.tick();
    expect(audit.updateOne).not.toHaveBeenCalled();
    clock('2026-12-29T16:00:00Z');
    await lifecycle.scheduledTick();
    expect(audit.updateOne).toHaveBeenCalledTimes(1);
    audit.exists.mockImplementation(async ({ eventId }) =>
      eventId === 'membership:generation-complete:2027-01' ? { eventId } : null);
    clock('2027-01-01T03:00:00Z');
    await lifecycle.scheduledTick();
    expect(processMember).toHaveBeenCalledTimes(2);
  });

  it('respects the admin switch during startup and retries, then catches up when enabled', async () => {
    const { lifecycle, config, audit, processMember, clock } = setup();
    config.automation.enabled = false;
    clock('2026-12-29T15:00:00Z');
    await lifecycle.tick();
    await lifecycle.scheduledTick();
    expect(processMember).not.toHaveBeenCalled();
    expect(audit.updateOne).not.toHaveBeenCalled();
    config.automation.enabled = true;
    await lifecycle.scheduledTick();
    expect(audit.exists).toHaveBeenCalledWith({ eventId: 'membership:generation-complete:2027-01' });
    expect(processMember).toHaveBeenCalledTimes(1);
  });

  it('skips all generation reads after success until the next Santiago cutoff', async () => {
    const { lifecycle, audit, configs, clock, processMember } = setup();
    await lifecycle.scheduledTick();
    configs.findOne.mockClear();
    audit.exists.mockClear();
    clock('2026-12-25T02:59:59Z');
    await lifecycle.scheduledTick();
    expect(configs.findOne).not.toHaveBeenCalled();
    expect(audit.exists).not.toHaveBeenCalled();
    clock('2026-12-25T03:00:00Z');
    await lifecycle.scheduledTick();
    expect(audit.exists).toHaveBeenCalledWith({ eventId: 'membership:generation-complete:2027-01' });
    expect(processMember).toHaveBeenCalledTimes(2);
  });

  it('returns immediately from bootstrap and prevents overlapping recovery while MongoDB is slow', async () => {
    const { lifecycle, audit, processMember, clock } = setup();
    clock('2026-12-29T15:00:00Z');
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    audit.exists.mockImplementationOnce(async () => { await delayed; return null; });
    const tick = jest.spyOn(lifecycle, 'tick');
    expect(lifecycle.onApplicationBootstrap()).toBeUndefined();
    expect(tick).toHaveBeenCalledTimes(1);
    const recovery = tick.mock.results[0].value;
    await lifecycle.scheduledTick();
    expect(processMember).not.toHaveBeenCalled();
    release();
    await recovery;
    await lifecycle.scheduledTick();
    expect(audit.exists).toHaveBeenCalledTimes(1);
    expect(processMember).toHaveBeenCalledTimes(1);
    expect(audit.updateOne).toHaveBeenCalledTimes(1);
  });

  it('loads an existing completion once on a fresh instance', async () => {
    const { lifecycle, audit, configs, members } = setup();
    audit.exists.mockResolvedValue({ _id: 'completed' });
    await lifecycle.tick();
    await lifecycle.scheduledTick();
    expect(configs.findOne).toHaveBeenCalledTimes(1);
    expect(audit.exists).toHaveBeenCalledTimes(1);
    expect(members.find).not.toHaveBeenCalled();
  });

  it('continues enabled termination checks without repeating generation reads', async () => {
    const { lifecycle, audit, members, config } = setup();
    Object.assign(config.automation, { terminationEnabled: true });
    members.find.mockReturnValue({ select: () => ({ lean: () => ({ cursor: () => [] }) }) });
    audit.exists.mockResolvedValue({ _id: 'completed' });
    await lifecycle.tick();
    await lifecycle.scheduledTick();
    expect(members.find).toHaveBeenCalledTimes(2);
    expect(audit.exists).toHaveBeenCalledTimes(1);
    expect(audit.updateOne).not.toHaveBeenCalled();
  });

  it('does not cache a failed completion write', async () => {
    const { lifecycle, audit } = setup();
    audit.updateOne.mockRejectedValueOnce(new Error('write failed'));
    await lifecycle.scheduledTick();
    await lifecycle.scheduledTick();
    await lifecycle.scheduledTick();
    expect(audit.updateOne).toHaveBeenCalledTimes(2);
    expect(audit.exists).toHaveBeenCalledTimes(2);
  });

  it('recovers the current month on day 1 and skips completed batches', async () => {
    const { lifecycle, audit, members, processMember, clock } = setup();
    await lifecycle.scheduledTick();
    expect(processMember).toHaveBeenCalledWith('fixture', new Date('2026-12-01T03:00:00Z'), true);
    expect(audit.updateOne).toHaveBeenCalledWith(
      { eventId: 'membership:generation-complete:2026-12' },
      expect.any(Object),
      expect.objectContaining({ upsert: true }),
    );
    audit.exists.mockResolvedValue({ _id: 'completed' });
    clock('2026-12-02T03:00:00Z');
    await lifecycle.scheduledTick();
    await lifecycle.tick();
    expect(members.find).toHaveBeenCalledTimes(1);
  });

  it('does not mark a failed batch complete and recovers after a restart', async () => {
    const { lifecycle, audit, processMember, clock } = setup();
    processMember.mockResolvedValueOnce({ outcome: 'DISABLED' });
    await lifecycle.scheduledTick();
    expect(audit.updateOne).not.toHaveBeenCalled();
    clock('2026-12-01T12:00:00Z');
    expect(processMember).toHaveBeenCalledTimes(1);
    await lifecycle.tick();
    expect(processMember).toHaveBeenCalledTimes(2);
    expect(audit.updateOne).toHaveBeenCalledTimes(1);
  });
});
