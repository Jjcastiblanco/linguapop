import type { Level } from '@linguapop/content';
import { normalizeText } from '../text';

/** Topes del resumen: los mismos de la función `resumen` (lo comprueba una prueba). */
export const MIN_SUMMARY_WORDS = 10;
export const MAX_SUMMARY_CHARS = 800;

/** Cuántas frases se sugieren en cada nivel. */
export const SUMMARY_SENTENCES: Readonly<Record<Level, readonly [number, number]>> = {
  A1: [2, 3],
  A2: [3, 4],
  B1: [4, 5],
  B2: [5, 6],
  C1: [6, 7],
  C2: [6, 8],
};

/** Cuántas palabras tiene el texto; la función `resumen` cuenta igual. */
export const summaryWordCount = (text: string): number =>
  text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/**
 * ¿El intento escribe bien el trozo? Sin mirar mayúsculas, puntuación, contracciones ni ortografía
 * británica, pero sin tolerar erratas: el error puede ser una sola letra.
 */
export const fixesMistake = (attempt: string, correct: string): boolean =>
  normalizeText(attempt) === normalizeText(correct);

/**
 * Id del ejercicio que guarda un error: el mismo error del mismo clip da el mismo id, así revisar dos veces el
 * mismo texto no lo repite en el repaso.
 */
export function summaryExerciseId(clipId: string, wrong: string, correct: string): string {
  let hash = 0x811c9dc5;
  for (const char of `${normalizeText(wrong)}|${normalizeText(correct)}`) {
    hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  }
  return `sum-${clipId}-${hash.toString(36)}`;
}
