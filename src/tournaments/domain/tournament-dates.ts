type Dates = { startsAt: string; endsAt: string };

export function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateDateChange(dates: Dates, oldStart: string, oldEnd: string, today: string,
  sport?: Record<string, unknown>): string | null {
  const { startsAt, endsAt } = dates;
  if (!validDate(startsAt) || !validDate(endsAt) || endsAt < startsAt)
    return 'Revisa las fechas oficiales del campeonato.';
  if (startsAt === oldStart && endsAt === oldEnd) return null;
  if (endsAt < today) return 'El campeonato debe terminar hoy o en una fecha posterior.';
  const recorded = ['results', 'series', 'suspended', 'decisions'].some(key => {
    const value = sport?.[key];
    return value && typeof value === 'object' && Object.keys(value).length > 0;
  });
  if (recorded && (!oldStart || !oldEnd || startsAt > oldStart || endsAt < oldEnd))
    return 'Hay actividad deportiva registrada. Solo se permite ampliar el rango oficial sin excluir fechas anteriores.';
  if (!recorded && startsAt < today && startsAt !== oldStart)
    return 'La nueva fecha de inicio no puede estar en el pasado.';
  return null;
}
