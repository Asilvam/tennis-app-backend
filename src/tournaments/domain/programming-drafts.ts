import { validDate } from './tournament-dates';

export type DraftTurn = { date: string; court: string; time: string };
export type DraftAssignments = Record<string, DraftTurn>;
export type ProgrammingDraft = {
  id: string; name: string; drawIds: string[]; from: string; to: string;
  courts: string[]; times?: string[]; rest: number; confirmed?: boolean;
  assignments: DraftAssignments; fixedMatchIds?: string[];
  moves?: { reason: string; before: DraftAssignments; after: DraftAssignments }[];
};
export type OfficialPeriod = { from: string; to: string } | null;
const officialTimes = ['08:15-10:00','10:15-12:00','12:15-14:00','14:15-16:00','16:15-18:00','18:15-20:00','20:15-22:00','22:15-00:00'];
const objectId = /^[a-f0-9]{24}$/;
const matchId = /^([a-f0-9]{24}):[1-9]\d*:\d+$/;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const fail = (message: string): never => { throw Error(message); };
const unique = (items: string[]) => new Set(items).size === items.length;
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) return fail('Texto de programación inválido.');
  return value;
}
function strings(value: unknown, valid: (item: string) => boolean): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !valid(item)) || !unique(value))
    return fail('Lista de programación inválida.');
  return value;
}
function turnMap(value: unknown, ids: string[]): DraftAssignments {
  if (!object(value)) return fail('Turnos de programación inválidos.');
  return Object.fromEntries(Object.entries(value).map(([key, raw]) => {
    const match = matchId.exec(key);
    if (!match || !ids.includes(match[1]) || !object(raw)) return fail('El partido no pertenece a esta programación.');
    const date = text(raw.date,10), court = text(raw.court,80), time = text(raw.time,11);
    if (!validDate(date) || !officialTimes.includes(time)) return fail('Fecha o turno inválido.');
    return [key,{ date,court,time }];
  }));
}

export function validateProgrammingDrafts(value: unknown, periods: ReadonlyMap<string, OfficialPeriod>, previous: ProgrammingDraft[] = []): ProgrammingDraft[] {
  if (!Array.isArray(value) || value.length > 128 || JSON.stringify(value).length > 512 * 1024)
    return fail('La programación excede el tamaño permitido.');
  const planIds = new Set<string>(), drawIds = new Set<string>(), used = new Set<string>();
  return value.map(raw => {
    if (!object(raw)) return fail('Programación inválida.');
    const id = text(raw.id,80), name = text(raw.name,160);
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || planIds.has(id)) return fail('Identificador de programación duplicado o inválido.');
    planIds.add(id);
    const ids = strings(raw.drawIds, id => objectId.test(id));
    if (!ids.length || ids.some(id => !periods.has(id) || drawIds.has(id)))
      return fail('Un campeonato no existe, no está sorteado o está en dos programaciones.');
    ids.forEach(id => drawIds.add(id));
    const ranges = ids.map(id => periods.get(id));
    const allDefined = ranges.every((range): range is NonNullable<OfficialPeriod> => !!range);
    const from = allDefined ? ranges.map(range => range!.from).sort()[0] : '';
    const to = allDefined ? ranges.map(range => range!.to).sort().slice(-1)[0] : '';
    if (raw.rest !== 0 || (raw.confirmed !== undefined && typeof raw.confirmed !== 'boolean'))
      return fail('Estado de programación inválido.');
    const courts = strings(raw.courts, item => !!item.trim() && item.length <= 80);
    const times = raw.times === undefined ? [] : strings(raw.times, item => officialTimes.includes(item));
    const assignments = turnMap(raw.assignments,ids);
    const fixedMatchIds = raw.fixedMatchIds === undefined ? [] : strings(raw.fixedMatchIds, item => Object.prototype.hasOwnProperty.call(assignments,item));
    let confirmed = raw.confirmed === true && raw.from === from && raw.to === to;
    const old = previous.find(plan => plan.id === id);
    for (const [key,turn] of Object.entries(assignments)) {
      const range = periods.get(key.split(':')[0]);
      if (!range || turn.date < range.from || turn.date > range.to) {
        const prior = old?.assignments[key];
        if (!prior || prior.date !== turn.date || prior.court !== turn.court || prior.time !== turn.time)
          return fail('Hay un turno nuevo fuera de las fechas oficiales.');
        confirmed = false; // Preserve old turns for explicit reconciliation after a date correction.
      }
      const slot = JSON.stringify([turn.date,turn.court,turn.time]);
      if (used.has(slot)) return fail('Hay dos partidos con el mismo turno y cancha.');
      used.add(slot);
    }
    if (confirmed && (!from || !to)) return fail('Faltan fechas oficiales.');
    let moves: ProgrammingDraft['moves'] = [];
    if (raw.moves !== undefined) {
      if (!Array.isArray(raw.moves)) return fail('Historial inválido.');
      moves = raw.moves.map(move => {
        if (!object(move)) return fail('Historial inválido.');
        const reason = text(move.reason,500), before = turnMap(move.before,ids), after = turnMap(move.after,ids);
        if (!Object.keys(before).length || !Object.keys(after).length || Object.keys(before).length !== Object.keys(after).length ||
            Object.keys(before).some(key => !Object.prototype.hasOwnProperty.call(after,key))) return fail('Historial de reprogramación inválido.');
        return { reason,before,after };
      });
    }
    return {id,name,drawIds:ids,from,to,courts,times,rest:0,confirmed,assignments,fixedMatchIds,moves};
  });
}
