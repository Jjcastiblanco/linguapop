import type { SoundHint, SpeakRetry } from '@linguapop/domain';
import { t, type TextKey } from '../../i18n';

const SOUND_TEXT: Record<SoundHint['kind'], TextKey> = {
  'b-v': 'feedback.sound.b-v',
  'long-short-i': 'feedback.sound.long-short-i',
  word: 'feedback.sound.word',
};

/** Qué sonido o palabra corregir, en el idioma de la interfaz. */
export function soundHintText({ kind, expected, heard }: SoundHint): string {
  return t(SOUND_TEXT[kind], { expected, heard });
}

/** Lo que se dice al pedir el segundo intento de hablar. */
export function retryText(retry: SpeakRetry): string {
  if (retry.kind === 'missing') return t('speak.retry.missing', { expected: retry.expected });
  if (retry.kind === 'unclear') return t('speak.retry.unclear');
  return soundHintText(retry);
}
