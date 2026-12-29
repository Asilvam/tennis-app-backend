import { Types } from 'mongoose';
import { DateTime } from 'luxon';
import { BillingDue, BillingMember, proposedBillingConfiguration } from './billing.types';
import {
  addMonths,
  assertAmount,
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
  firstMissingFamilyPeriod,
  isBillablePeriod,
  monthAt,
  periodsBetween,
  priceFor,
  reservationPermissions,
} from './billing.policy';

const titularId = '100000000000000000000001';
const cargaId = '100000000000000000000002';
const member = (changes: Partial<BillingMember> = {}): BillingMember => ({
  _id: titularId,
  namePlayer: 'usuario test 1',
  email: 'test1@example.invalid',
  role: 'user',
  statePlayer: true,
  partnerType: 'Titular',
  billingStartPeriod: '2026-10',
  ...changes,
});
const due = (period = '2026-10', changes: Partial<BillingDue> = {}): BillingDue => ({
  _id: new Types.ObjectId(),
  beneficiaryId: titularId,
  period,
  dueAt: dueAt(period),
  amount: 18000,
  currency: 'CLP',
  pricingMode: 'STANDARD',
  status: 'OPEN',
  ...changes,
});
const october = new Date('2026-10-17T15:00:00Z');

describe('Membership billing rules (no network or database)', () => {
  it('requires every active family member through the chosen month, excluding settled dues', () => {
    const people = [
      member({ billingStartPeriod: '2026-12' }),
      member({ _id: cargaId, partnerType: 'Carga', titularId, billingStartPeriod: '2027-01' }),
      member({ _id: 'inactive', statePlayer: false }),
    ];
    const paid = due('2026-12', { status: 'PAID' });
    const january = due('2027-01');
    const child = due('2027-01', { beneficiaryId: cargaId });
    const all = [paid, january, child];
    expect(firstMissingFamilyPeriod(people, [paid, january], '2027-01')).toBe('2027-01');
    expect(firstMissingFamilyPeriod(people, all, '2027-01')).toBeUndefined();
    expect(() => assertCompleteFamilyPayment([january], all, '2027-01')).toThrow();
    expect(() => assertCompleteFamilyPayment([january, child], all, '2027-01')).not.toThrow();
    expect(assertPaymentSelection([january, child], all, new Date('2026-12-29T12:00:00Z'))).toBe(36000);
  });

  it('allows January in December without blocking before midnight on January 6 in Santiago', () => {
    const config = { ...proposedBillingConfiguration(), autoBlockEnabled: true, activation: { migrationReviewed: true } };
    const person = member({ billingStartPeriod: '2026-12' });
    const rows = [due('2026-12', { status: 'PAID' }), due('2027-01')];
    const restricted = (time: string) => financialAccess(person, rows, config, new Date(time)).financiallyRestricted;
    expect(restricted('2026-12-29T12:00:00Z')).toBe(false);
    expect(restricted('2027-01-06T02:59:59.999Z')).toBe(false);
    expect(restricted('2027-01-06T03:00:00Z')).toBe(true);
    rows[1].status = 'PAID';
    expect(restricted('2027-01-06T03:00:00Z')).toBe(false);
  });
  it('allows only a titular or administrator to pay membership dues', () => {
    expect(() => assertCanPayDues(member())).not.toThrow();
    expect(() => assertCanPayDues(member({ role: 'admin', partnerType: 'Carga' }))).not.toThrow();
    expect(() => assertCanPayDues(member({ partnerType: 'Carga' }))).toThrow(
      'Solo el titular puede pagar las mensualidades del grupo familiar.',
    );
  });

  it('keeps manual restriction independent of login and automatic debt controls', () => {
    expect(reservationPermissions(member({ role: 'admin', updatePayment: false })).canReserve).toBe(
      false,
    );
    expect(reservationPermissions(member({ updatePayment: false }))).toMatchObject({
      accountActive: true,
      canReserve: false,
      manualReservationBlocked: true,
    });
    expect(reservationPermissions(member({ statePlayer: false }))).toMatchObject({
      accountActive: false,
      canReserve: false,
    });
  });
  it('cannot override real overdue restriction by manually marking payment current', () => {
    const financial = {
      financiallyRestricted: true,
      hasOverdueDues: true,
      overduePeriods: ['2026-10'],
      overdueAmount: 18000,
    };
    expect(reservationPermissions(member({ updatePayment: true }), financial)).toMatchObject({
      canReserve: false,
      reason: 'OVERDUE_DUES',
      overdueAmount: 18000,
    });
    expect(
      reservationPermissions(member({ updatePayment: true }), {
        ...financial,
        financiallyRestricted: false,
        hasOverdueDues: false,
        overduePeriods: [],
        overdueAmount: 0,
      }).canReserve,
    ).toBe(true);
    expect(
      reservationPermissions(member({ updatePayment: false }), {
        ...financial,
        financiallyRestricted: false,
      }).canReserve,
    ).toBe(false);
  });
  it('reports family delinquency as the reservation restriction without exposing family totals', () => {
    expect(
      reservationPermissions(member(), {
        financiallyRestricted: true,
        hasOverdueDues: false,
        householdHasOverdueDues: true,
        overduePeriods: [],
        overdueAmount: 0,
      }),
    ).toMatchObject({ canReserve: false, reason: 'OVERDUE_DUES', hasOverdueDues: true });
  });
  it('requires independent approved opt-in for termination, not generation alone', () => {
    const config = proposedBillingConfiguration();
    config.automation = { enabled: false, terminationEnabled: true };
    expect(() => assertConfiguration(config)).toThrow();
    config.activation = { migrationReviewed: true };
    config.automation.approvedAt = october;
    config.automation.approvedBy = 'fixture';
    expect(() => assertConfiguration(config)).not.toThrow();
    (config.automation as any).terminationEnabled = 'true';
    expect(() => assertConfiguration(config)).toThrow();
  });
  it('proposes calendar arrears billing with automatic blocking and test pricing disabled', () => {
    expect(proposedBillingConfiguration()).toMatchObject({
      billingStartsAtPeriod: '2026-10',
      dueDayNextMonth: 5,
      maxAdvanceMonths: 3,
      autoBlockEnabled: false,
      testPricing: { enabled: false, memberIds: [], titular: 180, carga: 50 },
    });
  });
  it.each(['2026-00', '2026-13', '10-2026', '2026-1', '', undefined, '2026-10-extra'])(
    'rejects invalid period %s',
    (period) => {
      expect(() => assertPeriod(period)).toThrow();
    },
  );
  it.each([0, -1, 0.1, 180.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid amount %s',
    (amount) => {
      expect(() => assertAmount(amount)).toThrow();
    },
  );
  it.each(['invalid', '123', '', undefined, 'z00000000000000000000001'])(
    'rejects invalid member ID %s',
    (id) => {
      expect(() => assertMemberId(id)).toThrow();
    },
  );
  it('calculates month and due boundary in Chile instead of server UTC', () => {
    expect(monthAt(new Date('2026-11-01T02:00:00Z'))).toBe('2026-10');
    expect(dueAt('2026-10').toISOString()).toBe('2026-11-06T03:00:00.000Z');
    expect(dueAt('2026-11').toISOString()).toBe('2026-12-06T03:00:00.000Z');
    expect(dueAt('2026-12').toISOString()).toBe('2026-12-06T03:00:00.000Z');
    expect(dueAt('2027-01').toISOString()).toBe('2027-01-06T03:00:00.000Z');
  });
  it.each(['2026-03', '2026-04', '2026-08', '2026-09'])(
    'uses the first valid instant of local day 6 across DST for %s',
    (period) => {
      const local = DateTime.fromJSDate(dueAt(period), { zone: 'America/Santiago' });
      expect(local.toISODate()).toBe(`${addMonths(period, 1)}-06`);
      expect(local.toMillis()).toBe(local.startOf('day').toMillis());
    },
  );
  it('creates a consecutive period range and handles year boundaries', () => {
    expect(periodsBetween('2026-10', '2027-01')).toEqual([
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
    ]);
    expect(periodsBetween('2027-01', '2026-10')).toEqual([]);
  });
  it.each(['user', 'admin', undefined])('accepts arrears and current month for role %s', (role) => {
    for (const period of ['2026-08', '2026-09', '2026-10'])
      expect(() => assertPaymentPeriod(period, october, role)).not.toThrow();
  });
  it.each(['user', 'ADMIN', undefined])('rejects future months for non-admin role %s', (role) => {
    for (const period of ['2026-11', '2026-12', '2027-01'])
      expect(() => assertPaymentPeriod(period, october, role)).toThrow(
        'Solo puedes pagar mensualidades atrasadas y del mes actual.',
      );
  });
  it('retains twelve future months for admins and applies the Chilean month boundary', () => {
    expect(() => assertPaymentPeriod('2027-10', october, 'admin')).not.toThrow();
    expect(() => assertPaymentPeriod('2027-11', october, 'admin')).toThrow();
    expect(() =>
      assertPaymentPeriod('2026-11', new Date('2026-11-01T02:59:59Z'), 'user'),
    ).toThrow();
    expect(() =>
      assertPaymentPeriod('2026-11', new Date('2026-11-01T03:00:00Z'), 'user'),
    ).not.toThrow();
  });
  it('rejects invalid dates and fractional month offsets', () => {
    expect(() => monthAt(new Date('invalid'))).toThrow();
    expect(() => addMonths('2026-10', 1.5)).toThrow();
  });
  it.each([
    ['Titular', 18000],
    ['Carga', 5000],
    ['Familiar', 5000],
  ])('prices %s on server with its own quota', (type, amount) => {
    expect(
      priceFor(member({ partnerType: type as string }), '2026-10', proposedBillingConfiguration()),
    ).toMatchObject({ amount, pricingMode: 'STANDARD', currency: 'CLP' });
  });
  it('uses 180/50 only for explicitly enrolled IDs, not names or arbitrary flags', () => {
    const config = proposedBillingConfiguration();
    config.testPricing = { ...config.testPricing, enabled: true, memberIds: [titularId, cargaId] };
    expect(priceFor(member(), '2026-10', config)).toMatchObject({
      amount: 180,
      pricingMode: 'TEST',
    });
    expect(
      priceFor(member({ _id: cargaId, partnerType: 'Carga' }), '2026-10', config),
    ).toMatchObject({ amount: 50, pricingMode: 'TEST' });
    expect(priceFor(member({ _id: new Types.ObjectId() }), '2026-10', config)).toMatchObject({
      amount: 18000,
      pricingMode: 'STANDARD',
    });
  });
  it('fails closed with enabled test rates and no allowed ID', () => {
    const config = proposedBillingConfiguration();
    config.testPricing.enabled = true;
    expect(() => assertConfiguration(config)).toThrow();
  });
  it('selects tariff versions without changing the configuration', () => {
    const config = proposedBillingConfiguration();
    config.tariffVersions.push({
      id: 'future',
      effectiveFromPeriod: '2027-01',
      currency: 'CLP',
      titular: 20000,
      carga: 6000,
    });
    expect(priceFor(member(), '2026-12', config).amount).toBe(18000);
    expect(priceFor(member(), '2027-01', config).amount).toBe(20000);
    expect(config.tariffVersions[0].id).toBe('standard-2026-10');
    expect(() => priceFor(member(), '2026-09', config)).toThrow();
  });
  it.each([
    { timezone: 'UTC' },
    { maxAdvanceMonths: 4 },
    { dueDayNextMonth: 6 },
    { tariffVersions: [] },
    { autoBlockEnabled: 'true' },
    { testPricing: undefined },
  ])('rejects configuration outside approved rules: %j', (override) => {
    expect(() =>
      assertConfiguration({ ...proposedBillingConfiguration(), ...override } as any),
    ).toThrow();
  });
  it('rejects ambiguous tariff versions and invalid member types', () => {
    const config = proposedBillingConfiguration();
    config.tariffVersions.push({ ...config.tariffVersions[0], id: 'duplicate-date' });
    expect(() => assertConfiguration(config)).toThrow();
    expect(() =>
      priceFor(member({ partnerType: 'unknown' }), '2026-10', proposedBillingConfiguration()),
    ).toThrow();
  });
  it('requires explicit billing start, never infers payments or back debt from a boolean', () => {
    expect(() =>
      assertBillingStart(member({ billingStartPeriod: undefined }), proposedBillingConfiguration()),
    ).toThrow();
    expect(() =>
      assertBillingStart(member({ billingStartPeriod: '2026-09' }), proposedBillingConfiguration()),
    ).toThrow();
    expect(assertBillingStart(member(), proposedBillingConfiguration())).toBe('2026-10');
  });
  it('authorizes self, linked cargas and active admins only', () => {
    const carga = member({ _id: cargaId, partnerType: 'Carga', titularId });
    expect(() => assertCanManage(member(), member())).not.toThrow();
    expect(() => assertCanManage(member(), carga)).not.toThrow();
    expect(() => assertCanManage(member({ role: 'admin' }), carga)).not.toThrow();
    expect(() => assertCanManage(carga, member())).toThrow();
    expect(() =>
      assertCanManage(member(), { ...carga, titularId: new Types.ObjectId() }),
    ).toThrow();
    expect(() => assertCanManage(member({ statePlayer: false, role: 'admin' }), carga)).toThrow();
  });
  it('accepts current month plus twelve future months, rejecting a thirteenth advance', () => {
    const rows = periodsBetween('2026-10', '2027-10').map((period) => due(period));
    expect(assertPaymentSelection(rows, rows, october)).toBe(234000);
    const november = due('2027-11');
    expect(() =>
      assertPaymentSelection(
        [november],
        [...rows.map((row) => ({ ...row, status: 'PAID' as const })), november],
        october,
      ),
    ).toThrow();
  });
  it('respects explicit billing intervals and preserves legacy members without an interval history', () => {
    expect(isBillablePeriod(member(), '2026-11')).toBe(true);
    const person = member({
      billingPeriods: [
        { fromPeriod: '2026-10', throughPeriod: '2026-10' },
        { fromPeriod: '2026-12' },
      ],
    });
    expect(isBillablePeriod(person, '2026-10')).toBe(true);
    expect(isBillablePeriod(person, '2026-11')).toBe(false);
    expect(isBillablePeriod(person, '2026-12')).toBe(true);
    expect(isBillablePeriod(person, '2027-01')).toBe(true);
  });
  it.each(
    [
      [],
      [{ fromPeriod: '2026-11' }],
      [{ fromPeriod: '2026-10', throughPeriod: '2026-09' }],
      [{ fromPeriod: '2026-10' }, { fromPeriod: '2026-12' }],
      [{ fromPeriod: '2026-10', throughPeriod: '2026-12' }, { fromPeriod: '2026-12' }],
    ].map((billingPeriods) => ({ billingPeriods })),
  )('rejects invalid or overlapping billing history %j', ({ billingPeriods }) => {
    expect(() => isBillablePeriod(member({ billingPeriods }), '2026-12')).toThrow();
  });
  it('requires earlier unpaid months, but not an unrelated carga quota', () => {
    const rows = [due('2026-10'), due('2026-11')];
    expect(() => assertPaymentSelection([rows[1]], rows, october)).toThrow();
    expect(
      assertPaymentSelection(rows, [...rows, due('2026-10', { beneficiaryId: cargaId })], october),
    ).toBe(36000);
  });
  it('requires the active household balance through the current month, not advances or settled dues', () => {
    const prior = due('2026-11');
    const current = due('2026-12');
    const carga = due('2026-12', { beneficiaryId: cargaId });
    const rows = [
      prior,
      current,
      carga,
      due('2027-01', { beneficiaryId: cargaId }),
      due('2026-10', { status: 'PAID' }),
      due('2026-10', { status: 'ARCHIVED' }),
      due('2026-10', { status: 'VOID' }),
    ];
    expect(() => assertCompleteFamilyPayment([prior, carga], rows, '2026-12')).toThrow(/todas/);
    expect(() => assertCompleteFamilyPayment([prior, current], rows, '2026-12')).toThrow(/todas/);
    expect(() => assertCompleteFamilyPayment([prior, current, carga], rows, '2026-12')).not.toThrow();
  });
  it('rejects empty, repeated, settled, foreign-currency and mixed-price selections', () => {
    const row = due();
    expect(() => assertPaymentSelection([], [], october)).toThrow();
    expect(() => assertPaymentSelection([row, row], [row], october)).toThrow();
    expect(() => assertPaymentSelection([{ ...row, status: 'PAID' }], [row], october)).toThrow();
    expect(() => assertPaymentSelection([{ ...row, currency: 'USD' }], [row], october)).toThrow();
    expect(() =>
      assertPaymentSelection([row, due('2026-11', { pricingMode: 'TEST' })], [], october),
    ).toThrow();
  });
  it('does not restrict before the end of day 5 and restricts at day 6', () => {
    const config = {
      ...proposedBillingConfiguration(),
      autoBlockEnabled: true,
      activation: { migrationReviewed: true },
    };
    expect(
      financialAccess(member(), [due()], config, new Date('2026-11-06T02:59:59.999Z'))
        .financiallyRestricted,
    ).toBe(false);
    expect(
      financialAccess(member(), [due()], config, new Date('2026-11-06T03:00:00Z'))
        .financiallyRestricted,
    ).toBe(true);
  });
  it('checks the December fee at the start of December 6 and releases it after settlement', () => {
    const config = {
      ...proposedBillingConfiguration(),
      autoBlockEnabled: true,
      activation: { migrationReviewed: true },
    };
    const person = member({ billingStartPeriod: '2026-12' });
    const december = due('2026-12');
    const cutoff = new Date('2026-12-06T03:00:00.000Z');
    expect(
      financialAccess(person, [december], config, new Date(+cutoff - 1)).financiallyRestricted,
    ).toBe(false);
    expect(financialAccess(person, [december], config, cutoff).financiallyRestricted).toBe(true);
    expect(
      financialAccess(person, [{ ...december, status: 'PAID' }], config, cutoff)
        .financiallyRestricted,
    ).toBe(false);
  });
  it('a newer payment does not excuse an older debt, and an unexpired new month does not block', () => {
    const config = {
      ...proposedBillingConfiguration(),
      autoBlockEnabled: true,
      activation: { migrationReviewed: true },
    };
    const now = new Date('2026-11-10T12:00:00Z');
    expect(
      financialAccess(member(), [due(), due('2026-11', { status: 'PAID' })], config, now)
        .financiallyRestricted,
    ).toBe(true);
    expect(
      financialAccess(member(), [due('2026-10', { status: 'PAID' }), due('2026-11')], config, now)
        .financiallyRestricted,
    ).toBe(false);
  });
  it('respects global control, administrator exemption and manual inactivity independently', () => {
    const now = new Date('2026-11-10T12:00:00Z');
    const config = proposedBillingConfiguration();
    expect(financialAccess(member(), [due()], config, now)).toMatchObject({
      hasOverdueDues: true,
      financiallyRestricted: false,
    });
    config.autoBlockEnabled = true;
    config.activation = { migrationReviewed: true };
    expect(financialAccess(member({ role: 'admin' }), [due()], config, now)).toMatchObject({
      exempt: true,
      hasOverdueDues: true,
      financiallyRestricted: false,
    });
    expect(financialAccess(member({ statePlayer: false }), [], config, now)).toMatchObject({
      accountActive: false,
    });
    expect(
      financialAccess(member(), [due('2026-10', { beneficiaryId: cargaId })], config, now)
        .hasOverdueDues,
    ).toBe(false);
  });
});
