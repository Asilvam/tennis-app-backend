import { registrationOpen } from './enrollment-rules';
import type { Tournament } from '../entities/tournament.entity';
export type RegistrationCounts = {active:number;confirmed:number;waiting:number};
export function publicRegistration(row: Pick<Tournament,'registration'|'capacity'|'registrationClosedAt'|'participantsFinalizedAt'>,
  counts: RegistrationCounts | undefined, now: Date) {
  const registrationAvailable = !row.registrationClosedAt && !row.participantsFinalizedAt && !!row.registration.opensAt &&
    !!row.registration.closesAt && registrationOpen(true,row.registration,now);
  const occupied=counts?.active??0;
  return {registrationAvailable,occupied,confirmed:counts?.confirmed??0,waiting:counts?.waiting??0,available:Math.max(0,row.capacity-occupied)};
}
