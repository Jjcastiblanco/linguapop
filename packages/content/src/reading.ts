import { z } from 'zod';
import { Slug, Texto } from './fields';
import { QuestionSchema, questionExercise } from './question';
import { normalizeTerm } from './teach';
import type { Exercise, Unit } from './schema';

/** Prefijo de los ids de lectura; el dominio lo comparte como `READING_EXERCISE_PREFIX`. */
export const READING_ID_PREFIX = 'read-';

/** Al menos esta parte de las palabras de un texto debe estar ya enseñada. */
export const READING_MIN_COVERAGE = 0.95;

export const READING_KINDS = ['message', 'sign', 'dialogue'] as const;

/** Un texto corto en inglés hecho con palabras ya enseñadas, con preguntas de comprensión. */
export const ReadingTextSchema = z
  .object({
    id: Slug.refine((id) => id.startsWith(READING_ID_PREFIX), {
      message: `el id de un texto debe empezar por ${READING_ID_PREFIX}`,
    }),
    /** El texto se abre al completar esta unidad: sus palabras ya están enseñadas. */
    unitId: Slug,
    kind: z.enum(READING_KINDS),
    title: Texto,
    /** El título en inglés, para el modo inmersión. */
    en: z.object({ title: Texto }).optional(),
    lines: z.array(Texto).min(3).max(6),
    /** Las líneas en español, en el mismo orden, para «¿Qué quiere decir?» (aditivo). */
    linesEs: z.array(Texto).optional(),
    questions: z.array(QuestionSchema).min(2).max(3),
  })
  .superRefine((text, ctx) => {
    if (text.linesEs && text.linesEs.length !== text.lines.length) {
      ctx.addIssue({
        code: 'custom',
        message: 'las líneas en español deben ser tantas como las inglesas',
        path: ['linesEs'],
      });
    }
    text.questions.forEach((q, i) => {
      if (q.line >= text.lines.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'la pregunta apunta a una línea que no existe',
          path: ['questions', i, 'line'],
        });
      }
    });
  });

export const ReadingTextsSchema = z.array(ReadingTextSchema).superRefine((texts, ctx) => {
  const ids = new Set<string>();
  texts.forEach((t, i) => {
    if (ids.has(t.id)) {
      ctx.addIssue({ code: 'custom', message: `id de texto repetido: ${t.id}`, path: [i, 'id'] });
    }
    ids.add(t.id);
  });
});

export type ReadingText = z.infer<typeof ReadingTextSchema>;

/**
 * Las preguntas de un texto como ejercicios de opción múltiple que se pueden repasar solos. El id
 * de cada pregunta es posicional (`<texto>-q1`…): para cambiar un texto ya publicado se añaden
 * preguntas al final; reordenar o quitar apuntaría el repaso guardado a otra pregunta. La línea
 * citada va en `quote`: la app la muestra con su prefijo («En el texto») en el idioma de la
 * interfaz.
 */
export function readingExercises(text: ReadingText): Exercise[] {
  return text.questions.map((q, i): Exercise => {
    const exercise = {
      ...questionExercise(`${text.id}-q${i + 1}`, q, '📖'),
      quote: text.lines[q.line]!,
    };
    const quoteEs = text.linesEs?.[q.line];
    return quoteEs ? { ...exercise, quoteEs } : exercise;
  });
}

const tokens = (text: string): string[] => normalizeTerm(text).split(' ').filter(Boolean);

/** Las palabras que enseñan las tarjetas de las unidades hasta `unitId` incluida, normalizadas. */
export function taughtVocabulary(units: readonly Unit[], unitId: string): Set<string> {
  const upTo = units.findIndex((u) => u.id === unitId);
  const vocabulary = new Set<string>();
  if (upTo === -1) return vocabulary;
  for (const unit of units.slice(0, upTo + 1)) {
    for (const lesson of unit.lessons) {
      for (const card of lesson.teach ?? []) tokens(card.en).forEach((w) => vocabulary.add(w));
    }
  }
  return vocabulary;
}

/** Qué parte de las palabras de un texto ya estaba enseñada, y cuáles no. */
export function readingCoverage(
  text: ReadingText,
  units: readonly Unit[],
): { ratio: number; unknown: string[] } {
  const vocabulary = taughtVocabulary(units, text.unitId);
  const words = text.lines.flatMap(tokens);
  const unknown = words.filter((w) => !vocabulary.has(w));
  return {
    ratio: words.length ? 1 - unknown.length / words.length : 0,
    unknown: [...new Set(unknown)],
  };
}
