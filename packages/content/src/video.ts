import { z } from 'zod';
import {
  BRITISH_VOICES,
  DEFAULT_VOICE,
  type Accent,
  type AudioSpeed,
  type SpokenText,
} from './audio';
import { CLIP_ID_PREFIX, clipExercises, type UnitWithClips } from './clip';
import { Slug, Texto } from './fields';
import { HeardQuestionSchema, questionExercise } from './question';
import { type Exercise, type Level, type Unit } from './schema';

/**
 * Videos de YouTube que una unidad de un paquete trae para mirar con el reproductor oficial. Del video
 * solo se guarda su id: ni el audio ni la transcripción entran al paquete.
 */

/**
 * Prefijo de los ids de sus preguntas. Empieza por el de los clips a propósito: valen las mismas reglas
 * (sin vidas, a errores y repaso) y una app ya instalada que no conoce los videos también las cumple al
 * recibir esas respuestas de otro dispositivo.
 */
export const VIDEO_ID_PREFIX = `${CLIP_ID_PREFIX}video-`;

/** ¿Es una pregunta de un video? */
export const isVideoExercise = (exerciseId: string): boolean =>
  exerciseId.startsWith(VIDEO_ID_PREFIX);

export const VIDEO_QUESTIONS_MIN = 2;
export const VIDEO_QUESTIONS_MAX = 4;
export const VIDEO_SOUNDS_MIN = 2;
export const VIDEO_SOUNDS_MAX = 3;

/** Lo más que dura lo que se mira, en segundos: videos cortos para no perder el foco. */
export const VIDEO_MAX_SECONDS: Readonly<Record<Level, number>> = {
  A1: 120,
  A2: 180,
  B1: 240,
  B2: 240,
  C1: 240,
  C2: 240,
};

const Second = z.number().int().min(0);

export const VideoSchema = z
  .object({
    id: Slug,
    /** Lección que lo prepara: el nodo va detrás y se recomienda hacerla antes, sin exigirlo. */
    afterLessonId: Slug,
    youtubeId: z.string().regex(/^[\w-]{11}$/, 'id de YouTube inválido: son 11 caracteres'),
    title: Texto,
    en: z.object({ title: Texto }),
    /** El tramo que se mira, en segundos del video: de principio a fin si es corto. */
    start: Second,
    end: Second,
    /** Las palabras nuevas que importan, con su español. Un phrasal verb va como una sola pieza. */
    words: z.array(z.object({ en: Texto, es: Texto })).max(12),
    /** «Así suena»: frases cortas del video con las palabras separadas (`en`) y pegadas (`linked`). */
    sounds: z.array(z.object({ en: Texto, linked: Texto, es: Texto, at: Second })),
    /** La primera pregunta es siempre de idea principal. */
    questions: z.array(HeardQuestionSchema),
  })
  .superRefine((video, ctx) => {
    if (video.end <= video.start) {
      ctx.addIssue({
        code: 'custom',
        message: 'el final del video debe ir después de su inicio',
        path: ['end'],
      });
    }
    video.sounds.forEach((s, i) => {
      if (s.at < video.start || s.at >= video.end) {
        ctx.addIssue({
          code: 'custom',
          message: `el segundo ${s.at} queda fuera del tramo que se mira`,
          path: ['sounds', i, 'at'],
        });
      }
    });
  });

export type Video = z.infer<typeof VideoSchema>;

/** Unidad del curso o de un paquete, con lo que trae para escuchar. */
export type UnitWithListening = UnitWithClips & { videos?: readonly Video[] };

/** La voz de las frases de los videos en cada acento: la del curso. */
export const videoVoice = (accent: Accent): string =>
  accent === 'gb' ? BRITISH_VOICES[0] : DEFAULT_VOICE;

/** El audio que piden los videos: las frases de sus preguntas y las de «Así suena», estas lentas. */
export function collectVideoTexts(
  videos: readonly Pick<Video, 'questions' | 'sounds'>[],
  accent: Accent = 'us',
): SpokenText[] {
  const voice = videoVoice(accent);
  const spoken = (text: string, speed: AudioSpeed): SpokenText => ({ text, speed, voice });
  return videos.flatMap((v) => [
    ...v.questions.map((q) => spoken(q.heard.en, 'normal')),
    ...v.sounds.map((s) => spoken(s.en, 'slow')),
  ]);
}

/**
 * Las preguntas de un video como ejercicios de escucha, cada uno con su frase. El id es posicional, como
 * en los clips: en un video ya publicado solo se añaden preguntas al final.
 */
export const videoExercises = (video: Pick<Video, 'id' | 'questions'>): Exercise[] =>
  video.questions.map((q, i) => ({
    ...questionExercise(`${VIDEO_ID_PREFIX}${video.id}-q${i + 1}`, q, '🎬'),
    skill: 'listen',
    heard: {
      text: q.heard.en,
      es: q.heard.es,
      voice: videoVoice('us'),
      voiceGb: videoVoice('gb'),
    },
  }));

/** Todas las preguntas de escucha de una unidad: las de sus clips y las de sus videos. */
export const listeningExercises = (unit: UnitWithListening): Exercise[] => [
  ...(unit.clips ?? []).flatMap(clipExercises),
  ...(unit.videos ?? []).flatMap(videoExercises),
];

/** Lo que un video debe cumplir para publicarse, como `dónde` y `qué` le falta. */
export function videoIssues(
  units: readonly (Pick<Unit, 'id'> & { videos?: readonly Video[] })[],
  level: Level,
): Array<{ where: string; message: string }> {
  const max = VIDEO_MAX_SECONDS[level];
  return units.flatMap((unit) =>
    (unit.videos ?? []).flatMap((video) => {
      const messages: string[] = [];
      const range = (n: number, min: number, most: number, what: string) => {
        if (n < min || n > most)
          messages.push(`debe traer de ${min} a ${most} ${what} y trae ${n}`);
      };
      const seconds = video.end - video.start;
      if (seconds > max) messages.push(`dura ${seconds} s y en ${level} se miran hasta ${max} s`);
      range(video.questions.length, VIDEO_QUESTIONS_MIN, VIDEO_QUESTIONS_MAX, 'preguntas');
      range(video.sounds.length, VIDEO_SOUNDS_MIN, VIDEO_SOUNDS_MAX, 'frases de «Así suena»');
      video.questions.forEach((q, i) => {
        if (!q.en?.options) {
          messages.push(`falta la pregunta ${i + 1} en inglés, con sus opciones (\`en\`)`);
        }
      });
      return messages.map((message) => ({ where: `${unit.id}.${video.id}`, message }));
    }),
  );
}
