import { AdminDirectoryService } from '../admin-directory/admin-directory.service';
import { BillingPortalService } from './billing-portal.service';

function fixture() {
  const titular = { _id: '100000000000000000000001', email: 'titular@example.invalid',
    namePlayer: 'Titular', role: 'user', statePlayer: true, partnerType: 'Titular', updatePayment: false };
  const carga = { ...titular, _id: '100000000000000000000002', email: 'carga@example.invalid',
    namePlayer: 'Carga', partnerType: 'Carga', titularId: titular._id, updatePayment: true };
  const admin = { ...titular, role: 'admin', email: 'admin@example.invalid' };
  const people = [titular, carga];
  function query<T>(result: T) {
    const q = { select: () => q, lean: () => q, session: () => q, sort: () => q,
      collation: () => q, skip: () => q, limit: () => q, exec: async () => result,
      then: (resolve) => Promise.resolve(result).then(resolve) };
    return q;
  }
  const members = {
    findOne: ({ email }) => query([...people, admin].find((person) => person.email === email)),
    find: jest.fn((filter) => query(
      filter.updatePayment === false
        ? people.filter((person) => filter._id.$in.includes(person._id) && !person.updatePayment)
        : filter.$or
          ? people.filter((person) => filter.$or[0]._id.$in.includes(person._id))
          : filter._id?.$ne ? people.filter((person) => person._id !== filter._id.$ne) : [carga],
    )),
    countDocuments: () => query(1),
  };
  const config = { get: () => 'false' };
  const portal = new BillingPortalService({} as any, config as any, members as any, {} as any, {} as any, () => new Date());
  const directory = new AdminDirectoryService(members as any, {} as any, {} as any, {} as any, config as any);
  return { titular, carga, portal, directory, admin };
}

describe('Titular payment switch and new reservations', () => {
  it.each(['Carga', 'Familiar'])('blocks and releases a linked %s without copying the payment flag', async (type) => {
    const { titular, carga, portal, admin, directory } = fixture();
    carga.partnerType = type;
    const player = { id: carga._id, position: 2 };
    const page = { page: 1, pageSize: 25 };
    expect(await portal.permissions(carga.email)).toMatchObject({
      canReserve: false, reason: 'TITULAR_RESERVATION_BLOCKED', manualReservationBlocked: false,
    });
    expect(await portal.bookingPlayers(titular.email)).toEqual([]);
    await expect(portal.requireBookingPlayers([player])).rejects.toMatchObject({ status: 403 });
    expect((await directory.listMembers(admin.email, page)).items[0]).toMatchObject({
      canReserve: false, updatePayment: true,
    });

    titular.updatePayment = true;
    expect(await portal.permissions(carga.email)).toMatchObject({ canReserve: true });
    expect(await portal.requireBookingPlayers([player])).toEqual([{ id: carga._id, name: carga.namePlayer }]);
    expect((await directory.listMembers(admin.email, page)).items[0]).toMatchObject({ canReserve: true });
  });

  it('keeps personal restrictions after the titular unblocks reservations', async () => {
    const { titular, carga, portal } = fixture();
    titular.updatePayment = true;
    carga.updatePayment = false;
    expect(await portal.permissions(carga.email)).toMatchObject({ canReserve: false, reason: 'LEGACY_ACCESS_REVIEW' });
    carga.updatePayment = true;
    carga.statePlayer = false;
    await expect(portal.permissions(carga.email)).rejects.toMatchObject({ status: 403 });
  });

  it('does not inherit an unrelated restriction or a link to a non-titular', async () => {
    const { titular, carga, portal } = fixture();
    carga.titularId = '100000000000000000000003';
    expect(await portal.permissions(carga.email)).toMatchObject({ canReserve: true });
    carga.titularId = titular._id;
    titular.partnerType = 'Carga';
    expect(await portal.permissions(carga.email)).toMatchObject({ canReserve: true });
  });

  it('does not restrict existing reservations or their payment check due to the titular switch', async () => {
    const { titular, carga, portal } = fixture();
    const participants = [{ id: titular._id }, { id: carga._id }];
    expect(await portal.assessBookingParticipants(participants)).toEqual([
      expect.objectContaining({ canReserve: true, manualReservationBlocked: false }),
      expect.objectContaining({ canReserve: true, manualReservationBlocked: false }),
    ]);
    carga.updatePayment = false;
    expect((await portal.assessBookingParticipants(participants))[1]).toMatchObject({
      canReserve: false, manualReservationBlocked: true,
    });
  });
});
