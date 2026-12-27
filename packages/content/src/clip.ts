import { z } from 'zod';
import { ACCENT_VOICES, type Accent, type SpokenText } from './audio';
import { Slug, Texto } from './fields';
import { QuestionSchema, questionExercise } from './question';
import type { Exercise, Unit } from './schema';

/**
 * Clips propios: diálogos cortos con voces de la app que una unidad de un paquete trae para escuchar.
 * Este módulo tiene su forma, sus voces y cómo se parten sus líneas en palabras con glosa.
 */

/** Prefijo de los ids de las preguntas de clips; el dominio lo comparte como `CLIP_EXERCISE_PREFIX`. */
export const CLIP_ID_PREFIX = 'clip-';

/** Cuántas preguntas debe traer un clip para publicarse. */
export const CLIP_QUESTIONS_MIN = 2;
export const CLIP_QUESTIONS_MAX = 4;

/** Voces de los clips y su acento. */
export const CLIP_VOICES: Readonly<Record<string, Accent>> = Object.fromEntries(
  (['us', 'gb'] as const).flatMap((accent) => ACCENT_VOICES[accent].map((v) => [v, accent])),
);

/** El acento de una voz, o `undefined` si no es una voz de clips. */
export const clipAccent = (voice: string): Accent | undefined =>
  Object.hasOwn(CLIP_VOICES, voice) ? CLIP_VOICES[voice] : undefined;

export type ClipToken = {
  text: string;
  /** La palabra como se busca su glosa; `null` si no lo es. */ word: string | null;
};

const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

/** Una palabra como se compara: en minúsculas y con apóstrofo recto. */
export const clipWord = (text: string): string => text.trim().toLowerCase().replaceAll('’', "'");

/** Parte una línea en palabras y lo que va entre ellas; al unir los textos se obtiene la línea. */
export function clipTokens(line: string): ClipToken[] {
  const tokens: ClipToken[] = [];
  let end = 0;
  for (const match of line.matchAll(WORD)) {
    if (match.index > end) tokens.push({ text: line.slice(end, match.index), word: null });
    // Un número suelto no es una palabra: no lleva glosa.
    const word = /\p{L}/u.test(match[0]) ? clipWord(match[0]) : null;
    tokens.push({ text: match[0], word });
    end = match.index + match[0].length;
  }
  if (end < line.length) tokens.push({ text: line.slice(end), word: null });
  return tokens;
}

/**
 * Un clip. La voz es texto libre aquí a propósito: una app ya instalada debe poder leer un paquete
 * que use una voz añadida después. Que la voz exista lo exige `validatePack` antes de publicar.
 */
export const ClipSchema = z
  .object({
    id: Slug,
    /** Lección de la unidad que va antes: el clip se abre al completarla. */
    afterLessonId: Slug,
    title: Texto,
    en: z.object({ title: Texto }),
    speakers: z
      .array(
        z.object({
          id: Slug,
          name: Texto,
          voice: Texto,
          /** La voz británica; un paquete anterior no la trae. */
          voiceGb: Texto.optional(),
        }),
      )
      .min(1)
      .max(6),
    lines: z
      .array(z.object({ speaker: Slug, en: Texto, es: Texto }))
      .min(1)
      .max(60),
    /** El español de cada palabra del clip, una sola vez por palabra. */
    glossary: z.array(z.object({ en: Texto, es: Texto })),
    /** Preguntas de comprensión; un paquete anterior no las trae y `validatePack` las exige. */
    questions: z.array(QuestionSchema).optional(),
  })
  .superRefine((clip, ctx) => {
    const speakers = new Set<string>();
    clip.speakers.forEach((s, i) => {
      if (speakers.has(s.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `hablante repetido: ${s.id}`,
          path: ['speakers', i, 'id'],
        });
      }
      speakers.add(s.id);
    });
    clip.lines.forEach((l, i) => {
      if (!speakers.has(l.speaker)) {
        ctx.addIssue({
          code: 'custom',
          message: `la línea usa un hablante inexistente: ${l.speaker}`,
          path: ['lines', i, 'speaker'],
        });
      }
    });
    clip.questions?.forEach((q, i) => {
      if (q.line >= clip.lines.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'la pregunta apunta a una línea que no existe',
          path: ['questions', i, 'line'],
        });
      }
    });
    const words = new Set<string>();
    clip.glossary.forEach((g, i) => {
      const word = clipWord(g.en);
      if (words.has(word)) {
        ctx.addIssue({
          code: 'custom',
          message: `glosa repetida: ${g.en}`,
          path: ['glossary', i, 'en'],
        });
      }
      words.add(word);
    });
  });

export type Clip = z.infer<typeof ClipSchema>;
export type ClipLine = Clip['lines'][number];

/** Unidad del curso o de un paquete, que puede traer clips. */
export type UnitWithClips = Unit & { clips?: readonly Clip[] };

/** Las glosas de un clip por palabra (`clipWord`). */
export const clipGlosses = (clip: Pick<Clip, 'glossary'>): ReadonlyMap<string, string> =>
  new Map(clip.glossary.map((g) => [clipWord(g.en), g.es]));

/** Lo que dice cada línea y con qué voz, en orden. Un clip sin todas sus voces británicas suena entero en americano. */
export function clipSpokenLines(
  clip: Pick<Clip, 'lines' | 'speakers'>,
  accent: Accent = 'us',
): Array<{
  text: string;
  voice: string;
}> {
  const british = accent === 'gb' && clip.speakers.every((s) => s.voiceGb);
  const voices = new Map(clip.speakers.map((s) => [s.id, british ? s.voiceGb! : s.voice]));
  return clip.lines.map((l) => ({ text: l.en, voice: voices.get(l.speaker)! }));
}

/** El audio que piden los clips: cada línea a velocidad normal con la voz de quien habla. */
export const collectClipTexts = (
  clips: readonly Pick<Clip, 'lines' | 'speakers'>[],
  accent: Accent = 'us',
): SpokenText[] =>
  clips.flatMap((clip) =>
    clipSpokenLines(clip, accent).map((s): SpokenText => ({ ...s, speed: 'normal' })),
  );

/**
 * Las preguntas de un clip como ejercicios de escucha, cada uno con el audio de su línea. El id es
 * posicional (`clip-<clip>-q1`…): en un clip ya publicado solo se añaden preguntas al final.
 */
export function clipExercises(clip: Clip): Exercise[] {
  const american = clipSpokenLines(clip, 'us');
  const british = clip.speakers.every((s) => s.voiceGb) ? clipSpokenLines(clip, 'gb') : null;
  return (clip.questions ?? []).map((q, i): Exercise => {
    const voiceGb = british?.[q.line]!.voice;
    return {
      ...questionExercise(`${CLIP_ID_PREFIX}${clip.id}-q${i + 1}`, q, '🎧'),
      skill: 'listen',
      heard: {
        text: clip.lines[q.line]!.en,
        es: clip.lines[q.line]!.es,
        voice: american[q.line]!.voice,
        ...(voiceGb ? { voiceGb } : {}),
      },
    };
  });
}
