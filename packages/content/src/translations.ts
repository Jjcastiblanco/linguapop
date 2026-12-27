import type { ReadingText } from './reading';
import type { Unit } from './schema';

/** Un texto que no está en los dos idiomas y dónde está. */
export type MissingTranslation = { code: 'missing-translation'; where: string; message: string };

/**
 * Explicaciones y enunciados sin inglés: con el modo inmersión saldrían en español. No revisa que el
 * inglés sea del nivel de la unidad, solo que esté. Lo retirado no se muestra y no cuenta.
 */
export function missingUnitTranslations(units: readonly Unit[]): MissingTranslation[] {
  const missing: MissingTranslation[] = [];
  for (const unit of units) {
    for (const l of unit.lessons) {
      if (l.title && !l.en) {
        missing.push({
          code: 'missing-translation',
          where: `${unit.id}.${l.id}`,
          message: 'falta el nombre de la lección en inglés (`en.title`), para el modo inmersión',
        });
      }
    }
    for (const e of unit.exercises) {
      if (e.retired) continue;
      const add = (what: string) =>
        missing.push({
          code: 'missing-translation',
          where: `${unit.id}.${e.id}`,
          message: `falta ${what} en inglés, para el modo inmersión`,
        });
      if (e.tip && !e.tipEn) add('el consejo (`tipEn`)');
      if (e.type === 'mc' && !e.promptEn) add('el enunciado (`promptEn`)');
    }
  }
  return missing;
}

/**
 * Lecturas sin el español de sus líneas, o sin el inglés de su título, de una pregunta o de sus
 * opciones. Las opciones iguales en los dos idiomas (nombres propios) se repiten: si se pudieran
 * omitir, un olvido no se notaría.
 */
export function missingReadingTranslations(readings: readonly ReadingText[]): MissingTranslation[] {
  return readings.flatMap((text) => {
    const missing = [
      ...(text.linesEs ? [] : ['las líneas en español (`linesEs`)']),
      ...(text.en ? [] : ['el título en inglés (`en.title`)']),
      ...text.questions.flatMap((q, i) =>
        q.en?.options ? [] : [`la pregunta ${i + 1} en inglés, con sus opciones (\`en\`)`],
      ),
    ];
    return missing.map((what): MissingTranslation => ({
      code: 'missing-translation',
      where: text.id,
      message: `falta ${what}`,
    }));
  });
}

/**
 * Completa el español de las lecturas publicadas sin él con el de `source`, si es la misma lectura
 * con las mismas líneas. Una lectura distinta se queda sin traducción antes que con una ajena.
 */
export function withSpanishLines(
  readings: readonly ReadingText[],
  source: readonly ReadingText[],
): ReadingText[] {
  const known = new Map(source.map((text) => [text.id, text]));
  return readings.map((text) => {
    const same = known.get(text.id);
    if (text.linesEs || !same?.linesEs) return text;
    const equal =
      same.lines.length === text.lines.length && same.lines.every((l, i) => l === text.lines[i]);
    return equal ? { ...text, linesEs: same.linesEs } : text;
  });
}
