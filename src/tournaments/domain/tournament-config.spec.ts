import { tieBreakAt, tournamentConfigurationErrors } from './tournament-config';

const config = () => ({
  title: 'Campeonato', category: 'A', format: 'rr' as const,
  capacity: 8, groups: 2, qualifiers: 2, bestNext: 0,
  registration: { enabled: true, allowExternal: true, memberFee: 0, externalFee: 0, paymentMethods: [] as string[] },
});

describe('tournament configuration', () => {
  it('accepts a free tournament', () => expect(tournamentConfigurationErrors(config())).toEqual([]));
  it('does not recalculate sporting group configuration', () => expect(tournamentConfigurationErrors({ ...config(), groups: 3 })).toEqual([]));
  it('requires a payment method for paid registration', () => {
    const value = config();
    value.registration.externalFee = 5000;
    expect(tournamentConfigurationErrors(value)).not.toEqual([]);
  });
  it('rejects reversed dates', () => expect(tournamentConfigurationErrors({ ...config(), startsAt: '2027-02-02', endsAt: '2027-02-01' })).not.toEqual([]));
  it('uses the agreed tie-break thresholds', () => expect([tieBreakAt(4), tieBreakAt(6), tieBreakAt(9)]).toEqual([3, 6, 8]));
});
