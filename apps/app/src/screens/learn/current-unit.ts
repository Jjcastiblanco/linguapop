import type { PathUnit } from '@linguapop/domain';

/** La unidad en curso de un camino: la primera sin terminar, o la última si ya terminó todas. */
export function currentUnit(path: readonly PathUnit[]): { index: number; entry: PathUnit } | null {
  if (path.length === 0) return null;
  const firstOpen = path.findIndex((entry) => !entry.complete);
  const index = firstOpen === -1 ? path.length - 1 : firstOpen;
  return { index, entry: path[index]! };
}
