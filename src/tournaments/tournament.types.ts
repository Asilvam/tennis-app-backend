export const TOURNAMENT_FORMATS = ['rr', 'elimination'] as const;
export const TOURNAMENT_MODALITIES = ['SINGLES', 'DOUBLES', 'TEAMS'] as const;
export const TOURNAMENT_VISIBILITIES = ['PUBLIC', 'MEMBERS'] as const;

export type TournamentFormat = (typeof TOURNAMENT_FORMATS)[number];
export type TournamentModality = (typeof TOURNAMENT_MODALITIES)[number];
export type TournamentVisibility = (typeof TOURNAMENT_VISIBILITIES)[number];

export interface TournamentSchedulingConfig {
  matchDurationMinutes: number;
  restMinutes: number;
}
