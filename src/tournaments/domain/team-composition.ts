import { Category } from '../../register/enums/category.enum';

export interface TeamComposition {
  mode: 'SINGLE' | 'MIXED' | 'QUOTA';
  allowedCategories: Category[];
  quotas?: { category: Category; count: number }[];
}

export function compositionConfigurationErrors(config?: TeamComposition, size?: number): string[] {
  if (!config) return []; // Existing drafts remain compatible.
  const allowed = config.allowedCategories;
  if (!allowed?.length || new Set(allowed).size !== allowed.length || allowed.some(c => !Object.values(Category).includes(c)))
    return ['Selecciona categorías admitidas válidas y sin duplicados.'];
  const quotas = config.quotas ?? [];
  if (config.mode !== 'QUOTA') return quotas.length ? ['Las cantidades solo corresponden a composición obligatoria.'] : [];
  if (!quotas.length || new Set(quotas.map(q => q.category)).size !== quotas.length ||
      quotas.some(q => !allowed.includes(q.category) || !Number.isInteger(q.count) || q.count < 1 || q.count > 8) ||
      quotas.reduce((sum, q) => sum + q.count, 0) !== size)
    return ['Las cantidades por categoría deben sumar el tamaño del equipo.'];
  return [];
}

export function compositionEnrollmentErrors(config: TeamComposition | undefined, categories: Category[]): string[] {
  if (!config) return [];
  if (categories.some(c => !config.allowedCategories.includes(c))) return ['Categoría no admitida en el campeonato.'];
  if (config.mode === 'SINGLE' && new Set(categories).size !== 1) return ['Todos los integrantes deben tener la misma categoría.'];
  if (config.mode === 'QUOTA' && ((config.quotas ?? []).some(q => categories.filter(c => c === q.category).length !== q.count) ||
      categories.some(c => !(config.quotas ?? []).some(q => q.category === c)))) return ['El equipo no cumple las cantidades por categoría.'];
  return [];
}
