import { describe, expect, it } from 'vitest';
import casosJson from '../../../../supabase/functions/_shared/regla-casos.json';
import type { ExamScores, ExamSkill } from '../ports/exam-remote';
import { examMissing, examPassed, gradedSkills } from './regla';

/** Un caso de la regla autoritativa (`supabase/functions/_shared/regla-casos.json`). */
type Caso = {
  nombre: string;
  counts: Record<ExamSkill, number>;
  scores: ExamScores;
  aprobado: boolean;
  faltan: { habilidades: ExamSkill[]; total: boolean };
};
const CASOS = casosJson.casos as Caso[];

describe('copia de la regla 75/60 (misma tabla que la autoritativa)', () => {
  it.each(CASOS.map((c) => [c.nombre, c] as const))('%s', (_nombre, c) => {
    expect(examPassed(c.scores)).toBe(c.aprobado);
    expect(examMissing(c.scores)).toEqual({ skills: c.faltan.habilidades, total: c.faltan.total });
  });

  it('deduce las habilidades evaluadas de las notas, como las cantidades del intento', () => {
    for (const c of CASOS) {
      expect([...gradedSkills(c.scores)].sort()).toEqual(
        (Object.keys(c.counts) as ExamSkill[]).filter((k) => c.counts[k] > 0).sort(),
      );
    }
  });

  it('aprobar es lo mismo que no faltar nada', () => {
    for (const c of CASOS) {
      const m = examMissing(c.scores);
      expect(m.skills.length === 0 && !m.total).toBe(examPassed(c.scores));
    }
  });
});
