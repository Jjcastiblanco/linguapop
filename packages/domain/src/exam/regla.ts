import type { ExamScores, ExamSkill } from '../ports/exam-remote';

// Copia de la regla 75/60 del examen solo para explicar el resultado (AD-42, AD-49). La autoritativa es
// `supabase/functions/_shared/regla.ts`: el servidor decide y la pantalla se elige con `result.passed`. Ambas corren
// los mismos casos (`regla-casos.json`).

/** Total mínimo para aprobar el examen. */
export const EXAM_PASS_TOTAL = 75;
/** Mínimo de cada habilidad evaluada. */
export const EXAM_PASS_SKILL = 60;

/** Orden de las habilidades en las barras (como en las maquetas): lectura, escucha, escritura, habla. */
export const EXAM_SKILL_ORDER: readonly ExamSkill[] = ['read', 'listen', 'write', 'speak'];

/** Habilidades que evaluó el intento: las que tienen nota (las de cantidad 0 vienen en `null`). */
export const gradedSkills = (scores: ExamScores): ExamSkill[] =>
  EXAM_SKILL_ORDER.filter((k) => scores[k] !== null);

/** Aprueba con total ≥ 75 y cada habilidad evaluada ≥ 60. Sin habilidades evaluadas, no. */
export function examPassed(scores: ExamScores): boolean {
  const graded = gradedSkills(scores);
  return (
    graded.length > 0 &&
    scores.total >= EXAM_PASS_TOTAL &&
    graded.every((k) => (scores[k] as number) >= EXAM_PASS_SKILL)
  );
}

/** Qué faltó para aprobar: habilidades bajo 60 (de menor a mayor nota) y si faltó el total. */
export type ExamMissing = { skills: ExamSkill[]; total: boolean };

/**
 * Qué faltó: las habilidades evaluadas bajo `EXAM_PASS_SKILL`, de menor a mayor nota (empate: el orden de las
 * barras), y si el total quedó bajo `EXAM_PASS_TOTAL` (o no hubo nada evaluado). Solo explica.
 */
export function examMissing(scores: ExamScores): ExamMissing {
  const graded = gradedSkills(scores);
  const skills = graded
    .filter((k) => (scores[k] as number) < EXAM_PASS_SKILL)
    .sort((a, b) => (scores[a] as number) - (scores[b] as number));
  return { skills, total: graded.length === 0 || scores.total < EXAM_PASS_TOTAL };
}
