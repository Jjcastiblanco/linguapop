import { describe, expect, it } from 'vitest';
import casosJson from './regla-casos.json';
import { computeScores, isPassed, isScores, type Counts, type Scores, type Skill } from './regla';

/** Un caso de la regla compartido con la copia de `packages/domain` (`regla-casos.json`). */
type Caso = { nombre: string; counts: Counts; scores: Scores; aprobado: boolean };
const CASOS = casosJson.casos as Caso[];

const LECTURA: Counts = { read: 8, write: 0, listen: 0, speak: 0 };
const TODAS: Counts = { read: 8, write: 2, listen: 8, speak: 2 };

/** `aciertos` de `n` slots de una habilidad, con nota 100 o 0. */
const slots = (skill: Skill, aciertos: number, n: number) =>
  Array.from({ length: n }, (_, i) => ({ skill, score: i < aciertos ? 100 : 0 }));

describe('regla 75/60 (AD-42)', () => {
  it('solo lectura: 6 de 8 (75 %) aprueba y 5 de 8 no', () => {
    const seis = computeScores(slots('read', 6, 8), LECTURA);
    expect(seis).toEqual({ read: 75, write: null, listen: null, speak: null, total: 75 });
    expect(isPassed(seis, LECTURA)).toBe(true);
    const cinco = computeScores(slots('read', 5, 8), LECTURA);
    expect(cinco.total).toBe(63);
    expect(isPassed(cinco, LECTURA)).toBe(false);
  });

  it('lo no respondido cuenta 0 sobre la cantidad pedida', () => {
    expect(computeScores(slots('read', 6, 6), LECTURA).read).toBe(75);
    expect(computeScores([{ skill: 'read', score: null }], LECTURA).read).toBe(0);
  });

  it('las habilidades con cantidad 0 quedan en null y no cuentan para la regla', () => {
    const s = computeScores([...slots('read', 8, 8), ...slots('listen', 0, 8)], LECTURA);
    expect(s).toEqual({ read: 100, write: null, listen: null, speak: null, total: 100 });
    expect(isPassed(s, LECTURA)).toBe(true);
  });

  it('con las cuatro: total ≥ 75 pero una habilidad < 60 no aprueba', () => {
    const s = computeScores(
      [
        ...slots('read', 8, 8),
        ...slots('listen', 4, 8),
        { skill: 'write' as const, score: 100 },
        { skill: 'write' as const, score: 100 },
        { skill: 'speak' as const, score: 100 },
        { skill: 'speak' as const, score: 100 },
      ],
      TODAS,
    );
    expect(s).toEqual({ read: 100, write: 100, listen: 50, speak: 100, total: 88 });
    expect(isPassed(s, TODAS)).toBe(false);
  });

  it('con las cuatro en 60 o más y total ≥ 75 aprueba', () => {
    const s = { read: 75, write: 80, listen: 60, speak: 85, total: 75 };
    expect(isPassed(s, TODAS)).toBe(true);
    expect(isPassed({ ...s, total: 74 }, TODAS)).toBe(false);
    expect(isPassed({ ...s, listen: 59 }, TODAS)).toBe(false);
  });

  it('sin habilidades evaluadas no aprueba', () => {
    const vacio: Counts = { read: 0, write: 0, listen: 0, speak: 0 };
    expect(isPassed(computeScores([], vacio), vacio)).toBe(false);
  });
});

describe('casos compartidos con la copia de domain (regla-casos.json)', () => {
  it.each(CASOS.map((c) => [c.nombre, c] as const))('%s', (_nombre, c) => {
    expect(isPassed(c.scores, c.counts)).toBe(c.aprobado);
  });

  it('las habilidades con nota son las que el intento pide', () => {
    for (const c of CASOS) {
      for (const k of ['read', 'write', 'listen', 'speak'] as const) {
        expect(c.scores[k] !== null, `${c.nombre}: ${k}`).toBe(c.counts[k] > 0);
      }
    }
  });
});

describe('forma de las notas', () => {
  it('exige las cuatro habilidades (entero 0–100 o null) y el total', () => {
    expect(isScores({ read: 75, write: null, listen: null, speak: null, total: 75 })).toBe(true);
    expect(isScores({ read: 75, write: null, listen: null, total: 75 })).toBe(false);
    expect(isScores({ read: 75, write: null, listen: null, speak: null })).toBe(false);
    expect(isScores({ read: 75.5, write: null, listen: null, speak: null, total: 75 })).toBe(false);
    expect(isScores({ read: 101, write: null, listen: null, speak: null, total: 75 })).toBe(false);
    expect(isScores({ read: -1, write: null, listen: null, speak: null, total: 75 })).toBe(false);
    expect(isScores({ read: 75, write: null, listen: null, speak: null, total: null })).toBe(false);
    expect(isScores(null)).toBe(false);
    expect(isScores([])).toBe(false);
  });
});
