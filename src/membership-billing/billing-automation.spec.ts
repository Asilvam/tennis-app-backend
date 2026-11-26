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
    const configs = { findOne: () => ({ session: () => ({ lean: async () => config }) }) };
    const lifecycle = new BillingLifecycleService(
      undefined,
      dues as any,
      undefined,
      configs as any,
      members as any,
      audit as any,
      undefined,
      { get: () => 'true' } as any,
      () => now,
    );
    const processMember = jest
      .spyOn(lifecycle, 'processMember')
      .mockResolvedValue({ outcome: 'GENERATED', created: 1 });
    return { lifecycle, audit, members, processMember, clock: (value: string) => (now = new Date(value)) };
  };

  it('issues the month at the start of day 1 and skips later checks after completion', async () => {
    const { lifecycle, audit, members, processMember, clock } = setup();
    await lifecycle.scheduledTick();
    expect(processMember).toHaveBeenCalledWith('fixture', new Date('2026-12-01T03:00:00Z'), true);
    expect(audit.updateOne).toHaveBeenCalledWith(
      { eventId: 'membership:generation-complete:2026-12' },
      expect.any(Object),
      expect.objectContaining({ upsert: true }),
    );
    clock('2026-12-01T04:00:00Z');
    await lifecycle.scheduledTick();
    expect(audit.exists).toHaveBeenCalledTimes(1);
    audit.exists.mockResolvedValue({ _id: 'completed' });
    clock('2026-12-02T03:00:00Z');
    await lifecycle.scheduledTick();
    await lifecycle.onApplicationBootstrap();
    expect(members.find).toHaveBeenCalledTimes(1);
  });

  it('does not mark a failed batch complete and recovers after a restart', async () => {
    const { lifecycle, audit, processMember, clock } = setup();
    processMember.mockResolvedValueOnce({ outcome: 'DISABLED' });
    await lifecycle.scheduledTick();
    expect(audit.updateOne).not.toHaveBeenCalled();
    clock('2026-12-01T12:00:00Z');
    await lifecycle.scheduledTick();
    expect(processMember).toHaveBeenCalledTimes(1);
    await lifecycle.onApplicationBootstrap();
    expect(processMember).toHaveBeenCalledTimes(2);
    expect(audit.updateOne).toHaveBeenCalledTimes(1);
  });
});
