import { isVideoExercise } from '@linguapop/content';
import type { ExerciseOf } from '@linguapop/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useServices } from '../composition/context';
import { t, type TextKey } from '../i18n';
import styles from '../screens/lesson/exercises/Exercise.module.css';

export type Heard = NonNullable<ExerciseOf<'mc'>['heard']>;

/** Cómo se cita lo que se oyó: la línea de un clip o la frase propia de una pregunta de un video. */
export const heardLabel = (exerciseId: string) =>
  (isVideoExercise(exerciseId) ? 'video.heard' : 'clip.heard') satisfies TextKey;

/**
 * La línea de un clip que acompaña a una pregunta: suena al entrar y un botón la repite, con el acento
 * elegido o, si esa grabación no está, con la americana. Escrita solo sale si no puede sonar o con
 * `reveal` (ya se respondió).
 */
export function HeardLine({
  heard,
  label,
  reveal,
}: {
  heard: Heard;
  /** Con qué texto se cita (`heardLabel`). */
  label: ReturnType<typeof heardLabel>;
  reveal: boolean;
}) {
  const { clipAudio, accentAudio } = useServices().composition;
  const [missing, setMissing] = useState(false);
  /** Cambia con cada reproducción y al salir: una anterior ya no sigue. */
  const run = useRef(0);
  const { text, voice, voiceGb } = heard;

  const play = useCallback(async () => {
    const mine = ++run.current;
    const voices = accentAudio.current() === 'gb' && voiceGb ? [voiceGb, voice] : [voice];
    for (const v of voices) {
      try {
        await clipAudio.play({ text, voice: v });
        if (mine === run.current) setMissing(false);
        return;
      } catch {
        if (mine !== run.current) return;
      }
    }
    setMissing(true);
  }, [clipAudio, accentAudio, text, voice, voiceGb]);

  useEffect(() => {
    void play();
    return () => {
      run.current++;
      clipAudio.stop();
    };
  }, [play, clipAudio]);

  return (
    <>
      <div className={styles.speakers}>
        <button
          type="button"
          className={styles.speaker}
          aria-label={t('clip.repeat')}
          onClick={() => void play()}
        >
          <span aria-hidden="true">🔊</span>
        </button>
      </div>
      {reveal ? (
        <p className={styles.notice} role="note" data-testid="heard-line">
          {t(label, { line: text })}
        </p>
      ) : (
        missing && (
          <p className={styles.notice} role="note" data-testid="heard-line">
            {t('clip.heard.missing')} <b lang="en">{text}</b>
          </p>
        )
      )}
    </>
  );
}
