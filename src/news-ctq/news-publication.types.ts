export const publicationTypes = ['noticia', 'ctq', 'resultado', 'importante', 'en_vivo', 'aviso'] as const;
export const publicationPriorities = ['normal', 'alta', 'urgente'] as const;
export const publicationStates = ['borrador', 'publicado', 'archivado'] as const;

export type PublicationType = (typeof publicationTypes)[number];
export type PublicationPriority = (typeof publicationPriorities)[number];
export type PublicationState = (typeof publicationStates)[number];

export const publicationPriorityRank: Record<PublicationPriority, number> = {
  normal: 0,
  alta: 1,
  urgente: 2,
};

export const publicationPriorityByType: Record<PublicationType, PublicationPriority> = {
  noticia: 'normal',
  ctq: 'normal',
  resultado: 'normal',
  importante: 'urgente',
  en_vivo: 'alta',
  aviso: 'normal',
};

export function publicationPriority(tipo: PublicationType): PublicationPriority {
  return publicationPriorityByType[tipo] ?? 'normal';
}
