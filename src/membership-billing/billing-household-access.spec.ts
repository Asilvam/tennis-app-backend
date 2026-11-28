import { MembershipBillingService } from './membership-billing.service';
import { proposedBillingConfiguration } from './billing.types';
import { reservationPermissions } from './billing.policy';

const query = <T>(value: T) => ({
  select: () => query(value),
  session: () => query(value),
  lean: () => query(value),
  exec: async () => value,
});

describe('Household membership access', () => {
  const now = new Date('2026-11-06T03:00:00Z');
  const titular = {
    _id: '000000000000000000000001',
    namePlayer: 'Titular fixture',
    email: 'titular@example.invalid',
    role: 'user',
    statePlayer: true,
    partnerType: 'Titular',
    billingStartPeriod: '2026-10',
  };
  const carga = {
    _id: '000000000000000000000002',
    namePlayer: 'Carga fixture',
    email: 'carga@example.invalid',
    role: 'user',
    statePlayer: true,
    partnerType: 'Carga',
    titularId: titular._id,
    billingStartPeriod: '2026-10',
  };
  const overdueDue = (beneficiaryId: string) => ({
    beneficiaryId,
    period: '2026-10',
    dueAt: now,
    amount: 18000,
    status: 'OPEN',
  });
  let dues: any[];
  let config: ReturnType<typeof proposedBillingConfiguration>;
  let people: any[];
  let members: any;
  let service: MembershipBillingService;

  beforeEach(() => {
    dues = [overdueDue(titular._id), overdueDue(carga._id)];
    config = proposedBillingConfiguration();
    config.autoBlockEnabled = true;
    config.activation = { migrationReviewed: true };
    people = [{ ...titular }, { ...carga }];
    members = {
      findById: jest.fn((id: string) => query(people.find((person) => person._id === String(id)))),
      find: jest.fn((filter: { titularId: string }) =>
        query(people.filter((person) => person.titularId === String(filter.titularId))),
      ),
    };
    const dueModel = { find: jest.fn(() => query(dues)) };
    const configModel = { findOne: jest.fn(() => query(config)) };
    service = new MembershipBillingService(
      dueModel as any,
      {} as any,
      configModel as any,
      members as any,
      () => now,
      {} as any,
    );
  });

  it('blocks both accounts for either family member’s overdue due, then restores both when settled', async () => {
    dues[0].status = 'PAID';

    const titularAccess = await service.assessHouseholdFinancialAccess(titular._id);
    const cargaAccess = await service.assessHouseholdFinancialAccess(carga._id);

    expect(titularAccess).toMatchObject({
      hasOverdueDues: false,
      householdHasOverdueDues: true,
      financiallyRestricted: true,
    });
    expect(cargaAccess).toMatchObject({
      hasOverdueDues: true,
      householdHasOverdueDues: true,
      financiallyRestricted: true,
    });

    dues[1].status = 'PAID';
    await expect(service.assessHouseholdFinancialAccess(titular._id)).resolves.toMatchObject({
      financiallyRestricted: false,
      householdHasOverdueDues: false,
    });
    await expect(service.assessHouseholdFinancialAccess(carga._id)).resolves.toMatchObject({
      financiallyRestricted: false,
      householdHasOverdueDues: false,
    });
  });

  it('does not apply automatic family restriction when the admin control is off', async () => {
    config.autoBlockEnabled = false;
    await expect(service.assessHouseholdFinancialAccess(titular._id)).resolves.toMatchObject({
      householdHasOverdueDues: true,
      financiallyRestricted: false,
    });
  });

  it('bills an admin household without restricting its titular or charges for overdue dues', async () => {
    people[0].role = 'admin';

    const titularAccess = await service.assessHouseholdFinancialAccess(titular._id);
    const cargaAccess = await service.assessHouseholdFinancialAccess(carga._id);

    expect(titularAccess).toMatchObject({ exempt: true, householdHasOverdueDues: true, financiallyRestricted: false });
    expect(cargaAccess).toMatchObject({ exempt: true, householdHasOverdueDues: true, financiallyRestricted: false });
    expect(reservationPermissions(people[1], cargaAccess).canReserve).toBe(true);
    expect(reservationPermissions({ ...people[1], updatePayment: false }, cargaAccess).canReserve).toBe(false);
  });
});
