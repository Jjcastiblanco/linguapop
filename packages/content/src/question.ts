import { z } from 'zod';
import { Texto } from './fields';
import type { Exercise } from './schema';

/** Una pregunta de comprensión de opción múltiple: la usan las lecturas y los clips. */
export const QuestionSchema = z
  .object({
    /** Número de la línea del texto o del clip a la que se refiere la pregunta (desde 0). */
    line: z.number().int().min(0),
    /** La pregunta, en español. */
    prompt: Texto,
    options: z.array(Texto).min(2).max(4),
    answerIndex: z.number().int().min(0),
    /**
     * La pregunta en inglés, para el modo inmersión; `options` va en el mismo orden que las
     * españolas. Es opcional para leer lo ya publicado; para publicar se pide siempre.
     */
    en: z.object({ prompt: Texto, options: z.array(Texto).optional() }).optional(),
  })
  .refine((q) => q.answerIndex < q.options.length, {
    message: 'answerIndex debe apuntar a una opción existente',
    path: ['answerIndex'],
  })
  .refine((q) => new Set(q.options).size === q.options.length, {
    message: 'las opciones no pueden repetirse',
    path: ['options'],
  })
  .refine((q) => !q.en?.options || q.en.options.length === q.options.length, {
    message: 'las opciones en inglés deben ser tantas como las españolas',
    path: ['en', 'options'],
  })
  .refine((q) => !q.en?.options || new Set(q.en.options).size === q.en.options.length, {
    message: 'las opciones en inglés no pueden repetirse',
    path: ['en', 'options'],
  });

export type Question = z.infer<typeof QuestionSchema>;

/** La pregunta como ejercicio de opción múltiple que se puede repasar solo. */
export function questionExercise(
  id: string,
  q: Question,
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
