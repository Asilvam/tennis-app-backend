import { compositionConfigurationErrors, TeamComposition } from './team-composition';
import type { TournamentFormat } from '../tournament.types';

interface Configuration {
  title: string;
  category: string;
  format: TournamentFormat;
  modality?: string;
  teamSize?: number;
  teamComposition?: TeamComposition;
  capacity: number;
  groups: number;
  qualifiers: number;
  bestNext: number;
  startsAt?: string | Date;
  endsAt?: string | Date;
  registration: {
    enabled: boolean;
    allowExternal: boolean;
    opensAt?: string | Date;
    closesAt?: string | Date;
    memberFee: number;
    externalFee: number;
    paymentMethods: readonly string[];
  };
}

export function tournamentConfigurationErrors(config: Configuration): string[] {
  const errors: string[] = [];
  const registration = config.registration;
  if (config.modality === 'TEAMS') errors.push(...compositionConfigurationErrors(config.teamComposition, config.teamSize));
  else if (config.teamComposition) errors.push('La composición corresponde a campeonatos por equipos.');
  if (config.modality === 'TEAMS' && (!Number.isSafeInteger(config.teamSize) || config.teamSize < 2 || config.teamSize > 8))
    errors.push('Define entre 2 y 8 integrantes por equipo.');
  if (!config.title.trim() || !config.category.trim()) errors.push('Nombre y categoría son obligatorios.');
  if (config.startsAt && config.endsAt && new Date(config.startsAt).getTime() > new Date(config.endsAt).getTime())
    errors.push('La fecha de término no puede preceder al inicio.');
  if (registration.opensAt && registration.closesAt && new Date(registration.opensAt).getTime() >= new Date(registration.closesAt).getTime())
    errors.push('El cierre de inscripciones debe ser posterior a la apertura.');
  if (registration.enabled && (registration.memberFee > 0 || (registration.allowExternal && registration.externalFee > 0)) && !registration.paymentMethods.length)
    errors.push('Debes habilitar un medio de pago para inscripciones con costo.');
  if (config.format === 'rr' && (config.groups > Math.floor(config.capacity / 2) || config.capacity % config.groups !== 0))
    errors.push('Los grupos deben tener al menos dos cupos y ser de igual tamaño.');
  return errors;
}

export function tieBreakAt(gamesPerSet: 4 | 6 | 9): number {
  return gamesPerSet === 6 ? 6 : gamesPerSet - 1;
}
