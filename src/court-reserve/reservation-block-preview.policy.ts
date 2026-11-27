import { DateTime } from 'luxon';
import { BILLING_TIMEZONE } from '../membership-billing/billing.types';
import { CourtReserve } from './entities/court-reserve.entity';
import { MercadoPagoPaymentStatus } from './dto/payment-confirmation.dto';

export interface PreviewParticipant {
  id: string;
  name: string;
  canReserve: boolean;
  reason?: string;
}

export type ReservationBlockPreviewReason =
  | 'BLOCKED_PLAYER'
  | 'PLAYER_ONE_PAID'
  | 'UNVERIFIED_PARTICIPANT'
  | 'UNVERIFIED_TIME'
  | 'UNVERIFIED_OWNER'
  | 'UNVERIFIED_PAYMENT'
  | 'BILLING_REVIEW';

export function upcomingMatch(reserve: CourtReserve, now: Date) {
  if (!reserve.state || reserve.isBlockedByAdmin || reserve.blockedMotive?.trim()) return false;
  const start = DateTime.fromISO(`${reserve.dateToPlay?.slice(0, 10)}T${reserve.turn?.split('-')[0].trim()}`, {
    zone: BILLING_TIMEZONE,
  });
  return start.isValid ? start.toMillis() >= now.getTime() : null;
}

export function previewParticipants(reserve: CourtReserve) {
  const positions = reserve.isVisit ? ([1] as const) : reserve.isDouble ? ([1, 2, 3, 4] as const) : ([1, 2] as const);
  return positions.map((position) => ({
    position,
    id: reserve[`player${position}Id`],
    name: reserve[`player${position}`],
  }));
}

export function reservationBlockPreview(reserve: CourtReserve, participants: (PreviewParticipant | null)[], now: Date) {
  const upcoming = upcomingMatch(reserve, now);
  if (upcoming === false) return null;
  const required = previewParticipants(reserve);
  const blocked = required.flatMap(({ position }, index) => {
    const person = participants[index];
    return person && !person.canReserve && ['OVERDUE_DUES', 'LEGACY_ACCESS_REVIEW'].includes(person.reason)
      ? [position]
      : [];
  });
  const item = (
    action: 'WOULD_CANCEL' | 'KEEP_PAID' | 'REVIEW',
    reason: ReservationBlockPreviewReason,
    paymentReview = false,
  ) => ({
    id: reserve.idCourtReserve,
    date: reserve.dateToPlay?.slice(0, 10),
    court: reserve.court,
    turn: reserve.turn,
    players: required.map(({ position, name }, index) => ({
      position,
      name: participants[index]?.name || name || null,
    })),
    action,
    reason,
    blockedPositions: blocked,
    paymentReview,
  });
  if (upcoming === null) return item('REVIEW', 'UNVERIFIED_TIME');
  if (
    (reserve.isVisit && reserve.isDouble) ||
    participants.length !== required.length ||
    participants.some((person) => !person) ||
    new Set(participants.map((person) => person?.id)).size !== required.length
  )
    return item('REVIEW', 'UNVERIFIED_PARTICIPANT');
  if (participants.some((person, index) => !person.canReserve && !blocked.includes(required[index].position)))
    return item('REVIEW', 'BILLING_REVIEW');
  if (!blocked.length) return null;

  const paidAt = reserve.paidAt && new Date(reserve.paidAt).getTime();
  const paid =
    (reserve.isPaidNight || reserve.isVisit) &&
    reserve.wasPaid === true &&
    reserve.paymentStatus === MercadoPagoPaymentStatus.APPROVED &&
    reserve.reservationStatus === 'CONFIRMED' &&
    Number.isFinite(paidAt) &&
    paidAt <= now.getTime();
  const unclearPayment =
    !paid &&
    (reserve.wasPaid ||
      reserve.paidAt ||
      reserve.paymentIdempotencyKey ||
      reserve.reservationStatus === 'PAYMENT_REVIEW_REQUIRED' ||
      [
        MercadoPagoPaymentStatus.APPROVED,
        MercadoPagoPaymentStatus.AUTHORIZED,
        MercadoPagoPaymentStatus.PENDING,
        MercadoPagoPaymentStatus.IN_PROCESS,
      ].some((status) => status === reserve.paymentStatus));
  if (unclearPayment) return item('REVIEW', 'UNVERIFIED_PAYMENT', true);
  if (paid && blocked.length === 1 && blocked[0] === 1) return item('KEEP_PAID', 'PLAYER_ONE_PAID');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reserve.ownerEmail?.trim() || ''))
    return item('REVIEW', 'UNVERIFIED_OWNER', paid);
  return item('WOULD_CANCEL', 'BLOCKED_PLAYER', paid);
}
