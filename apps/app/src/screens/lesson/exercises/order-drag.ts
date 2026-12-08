/** Rectángulo mínimo de una ficha, como lo da `getBoundingClientRect()`. */
export type TokenRect = { left: number; right: number; top: number; bottom: number };

/** Distancia (px) alrededor de las fichas dentro de la cual soltar aún cuenta. */
export const DROP_MARGIN = 24;

/** Devuelve una copia de `list` con el elemento de `from` movido a la posición `to`. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length || from === to) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item as T);
  return next;
}

/**
 * Posición destino de la ficha `from` al soltarla en (`x`, `y`), con los rectángulos de todas las
 * fichas medidos antes de arrastrar. El destino es la primera otra ficha cuya fila contiene el punto
 * y cuyo centro queda a la derecha del puntero, o la primera de una fila más abajo; si no hay
 * ninguna, al final. Soltar lejos de las fichas deja la ficha donde estaba.
 */
export function dropIndex(rects: readonly TokenRect[], x: number, y: number, from: number): number {
  if (rects.length === 0) return from;
  const left = Math.min(...rects.map((r) => r.left)) - DROP_MARGIN;
  const right = Math.max(...rects.map((r) => r.right)) + DROP_MARGIN;
  const top = Math.min(...rects.map((r) => r.top)) - DROP_MARGIN;
  const bottom = Math.max(...rects.map((r) => r.bottom)) + DROP_MARGIN;
  if (x < left || x > right || y < top || y > bottom) return from;

  // Un poco por encima de las fichas cuenta como la primera fila (bajo la última va al final).
  const rowY = Math.max(y, top + DROP_MARGIN);
  const others = rects.filter((_, i) => i !== from);
  const target = others.findIndex((r) => {
    const sameRow = rowY >= r.top && rowY <= r.bottom;
    return (sameRow && (r.left + r.right) / 2 > x) || r.top > rowY;
  });
  return target === -1 ? others.length : target;
}
