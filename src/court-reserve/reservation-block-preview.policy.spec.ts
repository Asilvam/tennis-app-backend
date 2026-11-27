import { CourtReserve } from './entities/court-reserve.entity';
import { reservationBlockPreview } from './reservation-block-preview.policy';

const now = new Date('2026-12-06T03:00:00Z');
const reserve = (changes: Partial<CourtReserve> = {}) =>
  ({
    idCourtReserve: 'fixture',
    dateToPlay: '2026-12-06',
    court: 'Cancha 1',
    turn: '08:15-10:00',
    player1: 'Titular',
    player2: 'Socio',
    state: true,
    ownerEmail: 'fixture@example.invalid',
    reservationStatus: 'CONFIRMED',
    ...changes,
  }) as CourtReserve;
const first = { id: '1', name: 'Titular', canReserve: true };
const second = { id: '2', name: 'Socio', canReserve: true };
const overdue = { canReserve: false, reason: 'OVERDUE_DUES' };
const manual = { canReserve: false, reason: 'LEGACY_ACCESS_REVIEW' };
const approved = { wasPaid: true, paymentStatus: 'approved', paidAt: new Date('2026-12-05T14:00:00Z') };

describe('Read-only preview of future reservations', () => {
  it('excludes past, in-progress, closed and administrative slots', () => {
    for (const change of [
      { dateToPlay: '2026-12-05' },
      { state: false },
      { isBlockedByAdmin: true },
      { blockedMotive: 'Mantencion' },
    ])
      expect(reservationBlockPreview(reserve(change), [{ ...first, ...overdue }, second], now)).toBeNull();
    expect(
      reservationBlockPreview(reserve(), [{ ...first, ...overdue }, second], new Date('2026-12-06T11:16:00Z')),
    ).toBeNull();
  });

  it('foresees cancellation for either type of block without exposing the owner email', () => {
    for (const restriction of [overdue, manual]) {
      const result = reservationBlockPreview(reserve(), [first, { ...second, ...restriction }], now);
      expect(result).toMatchObject({
        action: 'WOULD_CANCEL',
        reason: 'BLOCKED_PLAYER',
        blockedPositions: [2],
        paymentReview: false,
      });
      expect(JSON.stringify(result)).not.toContain('example.invalid');
    }
  });

  it('keeps confirmed light or visit only when the sole blocked member is Player 1', () => {
    expect(
      reservationBlockPreview(reserve({ ...approved, isPaidNight: true }), [{ ...first, ...overdue }, second], now),
    ).toMatchObject({ action: 'KEEP_PAID', blockedPositions: [1] });
    expect(
      reservationBlockPreview(
        reserve({ ...approved, isVisit: true, player2: undefined }),
        [{ ...first, ...manual }],
        now,
      ),
    ).toMatchObject({ action: 'KEEP_PAID', blockedPositions: [1] });
    expect(
      reservationBlockPreview(reserve({ ...approved, isPaidNight: true }), [first, { ...second, ...overdue }], now),
    ).toMatchObject({ action: 'WOULD_CANCEL', blockedPositions: [2], paymentReview: true });
    expect(
      reservationBlockPreview(
        reserve({ ...approved, isPaidNight: true }),
        [
          { ...first, ...manual },
          { ...second, ...overdue },
        ],
        now,
      ),
    ).toMatchObject({ action: 'WOULD_CANCEL', blockedPositions: [1, 2], paymentReview: true });
  });

  it('marks uncertain payment, identity, ownership or account state for review', () => {
    expect(
      reservationBlockPreview(reserve({ isPaidNight: true, wasPaid: true }), [{ ...first, ...overdue }, second], now),
    ).toMatchObject({ action: 'REVIEW', reason: 'UNVERIFIED_PAYMENT' });
    expect(reservationBlockPreview(reserve(), [{ ...first, ...overdue }, null], now)).toMatchObject({
      action: 'REVIEW',
      reason: 'UNVERIFIED_PARTICIPANT',
    });
    expect(
      reservationBlockPreview(reserve({ ownerEmail: undefined }), [first, { ...second, ...overdue }], now),
    ).toMatchObject({ action: 'REVIEW', reason: 'UNVERIFIED_OWNER' });
    expect(
      reservationBlockPreview(reserve(), [first, { ...second, canReserve: false, reason: 'BILLING_DUES_REVIEW' }], now),
    ).toMatchObject({ action: 'REVIEW', reason: 'BILLING_REVIEW' });
  });

  it('identifies a blocked fourth player and leaves fully eligible matches out', () => {
    const third = { id: '3', name: 'Socio 3', canReserve: true };
    const fourth = { id: '4', name: 'Socio 4', ...overdue };
    expect(reservationBlockPreview(reserve({ isDouble: true }), [first, second, third, fourth], now)).toMatchObject({
      action: 'WOULD_CANCEL',
      blockedPositions: [4],
    });
    expect(reservationBlockPreview(reserve(), [first, second], now)).toBeNull();
  });
});
