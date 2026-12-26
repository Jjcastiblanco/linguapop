import type { SoundHint, SpeakRetry } from '@linguapop/domain';
import { t, type Language, type TextKey } from '../../i18n';

const SOUND_TEXT: Record<SoundHint['kind'], TextKey> = {
  'b-v': 'feedback.sound.b-v',
  'long-short-i': 'feedback.sound.long-short-i',
  word: 'feedback.sound.word',
};

/** Qué sonido o palabra corregir, en el idioma de la interfaz o en el que se pida. */
export function soundHintText({ kind, expected, heard }: SoundHint, lang?: Language): string {
  return t(SOUND_TEXT[kind], { expected, heard }, lang);
}

/** Lo que se dice al pedir el segundo intento de hablar. */
export function retryText(retry: SpeakRetry, lang?: Language): string {
  if (retry.kind === 'missing') return t('speak.retry.missing', { expected: retry.expected }, lang);
  if (retry.kind === 'unclear') return t('speak.retry.unclear', {}, lang);
  return soundHintText(retry, lang);
}
