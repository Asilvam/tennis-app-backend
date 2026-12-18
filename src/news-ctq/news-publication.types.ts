export const publicationTypes = ['ctq', 'aviso', 'resultado'] as const;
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
