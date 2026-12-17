import type { TournamentModality } from '../tournament.types';

interface Participant {
  type: 'MEMBER' | 'EXTERNAL';
  email: string;
  memberId?: string;
}
interface Registration {
  enabled: boolean;
  allowExternal: boolean;
  opensAt?: Date | string;
  closesAt?: Date | string;
  memberFee: number;
  externalFee: number;
  paymentMethods: readonly string[];
}

// Date picker values are stored at UTC midnight, but represent calendar days
// in America/Santiago. Explicit non-midnight timestamps remain exact instants.
function calendarDate(value: Date | string): string | undefined {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  const iso = date.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0,10) : undefined;
}

export function registrationOpen(published: boolean, config: Registration, now: Date): boolean {
  if (!published || !config.enabled || !Number.isFinite(now.getTime())) return false;
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const openingDay = config.opensAt ? calendarDate(config.opensAt) : undefined;
  const closingDay = config.closesAt ? calendarDate(config.closesAt) : undefined;
  const opened = !config.opensAt || (openingDay ? today >= openingDay : now.getTime() >= new Date(config.opensAt).getTime());
  const closed = config.closesAt && (closingDay ? today > closingDay : !(now.getTime() < new Date(config.closesAt).getTime()));
  return opened && !closed;
}

export function enrollmentErrors(modality: TournamentModality, config: Registration,
  participants: Participant[], paymentMethod?: string, teamSize?: number): string[] {
  const errors: string[] = [];
  const expected = modality === 'SINGLES' ? 1 : modality === 'DOUBLES' ? 2 : teamSize;
  if (!expected || participants.length !== expected) errors.push('Cantidad de participantes incorrecta.');
  if (!config.allowExternal && participants.some(p => p.type === 'EXTERNAL'))
    errors.push('El campeonato no admite jugadores externos.');
  const emails = participants.map(p => p.email.trim().toLowerCase());
  const members = participants.flatMap(p => p.memberId ? [p.memberId] : []);
  if (new Set(emails).size !== emails.length || new Set(members).size !== members.length)
    errors.push('No se permiten participantes duplicados.');
  const amount = enrollmentAmount(config, participants);
  if (!Number.isSafeInteger(amount) || amount < 0) errors.push('Importe de inscripción inválido.');
  if (amount > 0 && (!paymentMethod || !config.paymentMethods.includes(paymentMethod)))
    errors.push('Selecciona un medio de pago habilitado.');
  return errors;
}

export function enrollmentAmount(config: Registration, participants: Participant[]): number {
  return participants.reduce((total, p) => total + (p.type === 'MEMBER' ? config.memberFee : config.externalFee), 0);
}
