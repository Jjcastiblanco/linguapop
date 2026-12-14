// Regla de aprobación del examen de nivel (AD-42, AD-49). Esta es la copia autoritativa: el servidor decide con
// ella; `packages/domain` (`exam/regla.ts`) tiene una copia solo para mostrar (historia 9) que corre los mismos
// casos (`regla-casos.json`). Sin Deno ni Supabase, para Vitest.

export const SKILLS = ['read', 'write', 'listen', 'speak'] as const;
export type Skill = (typeof SKILLS)[number];

/** Total mínimo para aprobar. */
export const PASS_TOTAL = 75;
/** Mínimo de cada habilidad evaluada. */
export const PASS_SKILL = 60;

/** Notas enteras 0–100 por habilidad (`null` si el intento no la evalúa) y el total. */
export type Scores = Record<Skill, number | null> & { total: number };

/** Preguntas o tareas por habilidad que pide el intento (ajustes copiados al empezar). */
export type Counts = Record<Skill, number>;

const isGrade = (x: unknown): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 100;

/** ¿Tiene `x` la forma de `Scores`? Las cuatro habilidades (nota o `null`) y el total son obligatorios. */
export function isScores(x: unknown): x is Scores {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const s = x as Record<string, unknown>;
  return isGrade(s.total) && SKILLS.every((k) => k in s && (s[k] === null || isGrade(s[k])));
}

/**
 * Notas del intento a partir de la nota (0–100) de cada slot. Solo cuentan las habilidades con cantidad > 0: su
 * nota es el promedio de sus slots sobre la cantidad pedida (lo no respondido o sin slot cuenta 0), redondeado;
 * las demás quedan en `null`. El total es el promedio redondeado de las habilidades evaluadas.
 */
export function computeScores(
  slots: readonly { skill: Skill; score: number | null }[],
  counts: Counts,
): Scores {
  const out = { read: null, write: null, listen: null, speak: null, total: 0 } as Scores;
  const graded: number[] = [];
  for (const skill of SKILLS) {
    const n = counts[skill];
    if (!(n > 0)) continue;
    const sum = slots
      .filter((s) => s.skill === skill)
      .reduce((acc, s) => acc + (isGrade(s.score) ? s.score : 0), 0);
    const value = Math.min(100, Math.round(sum / n));
    out[skill] = value;
    graded.push(value);
  }
  out.total =
    graded.length === 0 ? 0 : Math.round(graded.reduce((a, b) => a + b, 0) / graded.length);
  return out;
}

/** Aprueba con total ≥ 75 y cada habilidad evaluada (cantidad > 0) ≥ 60. Sin habilidades evaluadas, no. */
export function isPassed(scores: Scores, counts: Counts): boolean {
  const graded = SKILLS.filter((k) => counts[k] > 0);
  if (graded.length === 0) return false;
  return (
    scores.total >= PASS_TOTAL &&
    graded.every((k) => scores[k] !== null && (scores[k] as number) >= PASS_SKILL)
  );
}
