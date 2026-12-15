import { enrollmentAmount, enrollmentErrors, registrationOpen } from './enrollment-rules';

const config = { enabled: true, allowExternal: true, memberFee: 1000, externalFee: 2000, paymentMethods: ['BANK_TRANSFER'] };
const member = { type: 'MEMBER' as const, email: 'member@example.com', memberId: '1' };
const external = { type: 'EXTERNAL' as const, email: 'external@example.com' };

describe('enrollment rules', () => {
  it('calculates mixed doubles fees on the server', () => {
    expect(enrollmentAmount(config, [member, external])).toBe(3000);
    expect(enrollmentErrors('DOUBLES', config, [member, external], 'BANK_TRANSFER')).toEqual([]);
  });
  it('rejects duplicate participants', () => {
    expect(enrollmentErrors('DOUBLES', config, [member, member], 'BANK_TRANSFER')).not.toEqual([]);
  });
  it('rejects external participants when disabled', () => {
    expect(enrollmentErrors('SINGLES', { ...config, allowExternal: false }, [external], 'BANK_TRANSFER')).not.toEqual([]);
  });
  it('allows free registrations without a payment method', () => {
    expect(enrollmentErrors('SINGLES', { ...config, memberFee: 0 }, [member])).toEqual([]);
  });
  it('rejects unpublished and closed registrations', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    expect(registrationOpen(false, config, now)).toBe(false);
    expect(registrationOpen(true, { ...config, closesAt: now }, now)).toBe(false);
  });
});
