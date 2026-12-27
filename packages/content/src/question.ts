import { z } from 'zod';
import { Texto } from './fields';
import type { Exercise } from './schema';

const base = {
  /** La pregunta, en español. */
  prompt: Texto,
  options: z.array(Texto).min(2).max(4),
  answerIndex: z.number().int().min(0),
  /**
   * La pregunta en inglés, para el modo inmersión; `options` va en el mismo orden que las
   * españolas. Es opcional para leer lo ya publicado; para publicar se pide siempre.
   */
  en: z.object({ prompt: Texto, options: z.array(Texto).optional() }).optional(),
};

/** Lo que cumple toda pregunta: su respuesta existe y las opciones no se repiten en ningún idioma. */
function checkQuestion(q: QuestionText, ctx: z.RefinementCtx): void {
  const issue = (message: string, path: string[]) =>
    ctx.addIssue({ code: 'custom', message, path });
  if (q.answerIndex >= q.options.length) {
    issue('answerIndex debe apuntar a una opción existente', ['answerIndex']);
  }
  if (new Set(q.options).size !== q.options.length) {
    issue('las opciones no pueden repetirse', ['options']);
  }
  const en = q.en?.options;
  if (!en) return;
  if (en.length !== q.options.length) {
    issue('las opciones en inglés deben ser tantas como las españolas', ['en', 'options']);
  }
  if (new Set(en).size !== en.length) {
    issue('las opciones en inglés no pueden repetirse', ['en', 'options']);
  }
}

/** Una pregunta de comprensión de opción múltiple: la usan las lecturas y los clips. */
export const QuestionSchema = z
  .object({
    /** Número de la línea del texto o del clip a la que se refiere la pregunta (desde 0). */
    line: z.number().int().min(0),
    ...base,
  })
  .superRefine(checkQuestion);

/** Una pregunta de un video: trae su propia frase en inglés, que suena con las voces de la app. */
export const HeardQuestionSchema = z
  .object({
    /** Frase escrita para esta pregunta, no copiada del video: basta para responderla. */
    heard: z.object({ en: Texto, es: Texto }),
    ...base,
  })
  .superRefine(checkQuestion);

/** Lo que se lee de una pregunta, sin de dónde sale lo que se oye. */
export type QuestionText = {
  prompt: string;
  options: string[];
  answerIndex: number;
  en?: { prompt: string; options?: string[] | undefined } | undefined;
};
export type Question = z.infer<typeof QuestionSchema>;
export type HeardQuestion = z.infer<typeof HeardQuestionSchema>;

/** La pregunta como ejercicio de opción múltiple que se puede repasar solo. */
export function questionExercise(
  id: string,
  q: QuestionText,
  emoji: string,
): Extract<Exercise, { type: 'mc' }> {
  return {
    id,
    type: 'mc',
    prompt: q.prompt,
    ...(q.en ? { promptEn: q.en.prompt } : {}),
    options: q.options.map((text, i) => {
      const textEn = q.en?.options?.[i];
      // Un nombre propio es igual en los dos idiomas: no es un texto en inglés que traducir.
      return textEn && textEn !== text ? { emoji, text, textEn } : { emoji, text };
    }),
    answerIndex: q.answerIndex,
  };
}
