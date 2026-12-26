import { z } from 'zod';
import type { MinimalPair, Unit } from './schema';

/**
 * Audio pregrabado del curso (AD-11): cada texto en inglés que la app puede decir tiene un archivo
 * `audio/<clave>.mp3` generado con anticipación. Este módulo es puro y lo comparten el script que
 * genera los archivos y la app que los reproduce, para que ambos nombren igual cada texto.
 */

/** Velocidad del archivo: la lenta (tortuga) se graba más despacio, no se estira al reproducir. */
export type AudioSpeed = 'normal' | 'slow';

/** Voces de Kokoro con grabación (todas americanas, mujeres y hombres): variar hablante es lo que entrena el oído. */
export const AUDIO_VOICES = [
  'af_heart',
  'af_bella',
  'af_nicole',
  'am_michael',
  'am_fenrir',
] as const;

/** Los dos acentos que se pueden elegir. Todo suena en `us` mientras no se elija otro. */
export type Accent = 'us' | 'gb';

/** Voces británicas: solo se graban aparte y se bajan si la persona elige ese acento. */
export const BRITISH_VOICES = ['bf_emma', 'bm_george', 'bf_isabella', 'bm_fable'] as const;

/** La voz americana que ocupa el lugar de cada británica cuando no hay con qué decirla. */
export const AMERICAN_FOR: Readonly<Record<string, string>> = {
  bf_emma: 'af_heart',
  bm_george: 'am_michael',
  bf_isabella: 'af_bella',
  bm_fable: 'am_fenrir',
};

/** Las voces de cada acento; la primera es la que dice el curso. */
export const ACCENT_VOICES: Readonly<Record<Accent, readonly string[]>> = {
  us: AUDIO_VOICES,
  gb: BRITISH_VOICES,
};

/** La voz del resto del curso; su clave no lleva la voz, para no renombrar lo ya grabado. */
export const DEFAULT_VOICE: string = AUDIO_VOICES[0];

/** Por debajo de esta velocidad se usa la grabación lenta; por encima, la normal con ajuste. */
export const SLOW_AT_MOST = 0.7;

/** El texto como se compara y se nombra: sin espacios sobrantes. */
export const audioText = (text: string): string => text.trim().replace(/\s+/g, ' ');

/** Hash de 53 bits (cyrb53) en hexadecimal: igual en Node y en el navegador, sin API asíncrona. */
function hash53(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/**
 * Nombre (sin extensión) del archivo de un texto a una velocidad y, si no es la voz por defecto,
 * con una voz: sin voz o con `DEFAULT_VOICE` la clave es la de siempre.
 */
export const audioKey = (text: string, speed: AudioSpeed = 'normal', voice?: string): string =>
  hash53(
    voice && voice !== DEFAULT_VOICE
      ? `${speed}|${voice}|${audioText(text)}`
      : `${speed}|${audioText(text)}`,
  );

/** Qué grabación usar para una velocidad pedida y con qué ajuste de reproducción. */
export function speedFor(rate: number): { speed: AudioSpeed; playbackRate: number } {
  return rate <= SLOW_AT_MOST
    ? { speed: 'slow', playbackRate: 1 }
    : { speed: 'normal', playbackRate: rate };
}

/** Lo que dice el archivo `audio/manifest.json`: las claves que tienen grabación. */
export type AudioManifest = { version: 1; keys: string[] };

export type SpokenText = { text: string; speed: AudioSpeed; voice?: string };

/**
 * Todo lo que la app dice con la voz del curso: las frases (enseñadas, escuchadas, escritas,
 * ordenadas y habladas) a las dos velocidades, y a velocidad normal las palabras sueltas de
 * «Ordenar» y de «Práctica», los pares de «Emparejar» y las opciones de «¿Cómo se dice…?».
 */
export function collectSpokenTexts(units: readonly Unit[]): SpokenText[] {
  const normal = new Set<string>();
  const slow = new Set<string>();
  const add = (set: Set<string>, text: string | undefined) => {
    const t = text ? audioText(text) : '';
    if (t) set.add(t);
  };
  const phrase = (text: string) => {
    add(normal, text);
    add(slow, text);
    for (const word of audioText(text).split(' ')) add(normal, word);
  };

  for (const unit of units) {
    for (const exercise of unit.exercises) {
      switch (exercise.type) {
        case 'listen':
        case 'speak':
        case 'write':
          phrase(exercise.en);
          break;
        case 'order':
          phrase(exercise.en);
          for (const word of exercise.extraWords) add(normal, word);
          break;
        case 'match':
          for (const pair of exercise.pairs) add(normal, pair.en);
          break;
        case 'mc':
          if (exercise.prompt.includes('Cómo se dice')) {
            for (const option of exercise.options) add(normal, option.text);
          }
          break;
      }
    }
    for (const lesson of unit.lessons) {
      for (const card of lesson.teach ?? []) phrase(card.en);
    }
  }
  return [
    ...[...normal].map((text): SpokenText => ({ text, speed: 'normal' })),
    ...[...slow].map((text): SpokenText => ({ text, speed: 'slow' })),
  ];
}

/** Lo mismo que dice el curso, con la voz británica. */
export const inBritish = (texts: readonly SpokenText[]): SpokenText[] =>
  texts.map((s) => ({ ...s, voice: BRITISH_VOICES[0] }));

/** Las palabras de los pares mínimos, a velocidad normal y con cada una de las voces del acento. */
export function collectPairTexts(
  pairs: readonly MinimalPair[],
  accent: Accent = 'us',
): SpokenText[] {
  const words = new Set<string>();
  for (const pair of pairs) {
    words.add(audioText(pair.a.en));
    words.add(audioText(pair.b.en));
  }
  return [...words].flatMap((text) =>
    ACCENT_VOICES[accent].map((voice): SpokenText => ({ text, speed: 'normal', voice })),
  );
}

/** Una clave de audio: el hexadecimal de `audioKey` (13 o 14 caracteres hoy, con margen). */
export const AUDIO_KEY_PATTERN = /^[0-9a-f]{10,16}$/;

/**
 * El audio que el snapshot publica aparte de lo empaquetado: dónde está (siempre https, sin
 * credenciales ni parámetros, con barra final) y qué claves tiene. Cambiar de alojamiento es
 * cambiar `baseUrl`, sin versión nueva de la app.
 */
export const RemoteAudioSchema = z.object({
  baseUrl: z
    .string()
    .regex(
      /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:(?:[1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d\d|655[0-2]\d|6553[0-5]))?\/([A-Za-z0-9_-][A-Za-z0-9._-]*\/)*$/i,
      'baseUrl debe ser una dirección https con barra final, sin credenciales, parámetros ni segmentos relativos',
    ),
  keys: z
    .array(z.string().regex(AUDIO_KEY_PATTERN, 'clave de audio no válida'))
    .max(1500)
    .superRefine((keys, ctx) => {
      if (new Set(keys).size !== keys.length) {
        ctx.addIssue({ code: 'custom', message: 'clave de audio repetida' });
      }
    }),
});

export type RemoteAudio = z.infer<typeof RemoteAudioSchema>;
