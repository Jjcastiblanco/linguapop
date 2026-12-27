import { clipExercises, type Clip } from '@linguapop/content';
import { useMemo, useState } from 'react';
import { useServices } from '../../composition/context';
import { localized, t } from '../../i18n';
import { HeardLine } from '../../ui/HeardLine';
import { Meaning } from '../../ui/Meaning';
import { QuestionStep } from '../practice/QuestionStep';
import styles from '../practice/ReadingScreen.module.css';

/**
 * Las preguntas de un clip: cada una suena con su línea, que solo se ve escrita después de responder.
 * No usan vidas ni dan XP; cada respuesta se registra y lo fallado queda pendiente en el repaso.
 */
export function ClipQuestions({
  clip,
  onLeave,
  onDone,
  onSummary,
}: {
  clip: Clip;
  /** Vuelve al clip. */
  onLeave: () => void;
  /** Al terminar: vuelve al camino. */
  onDone: () => void;
  /** Abre el resumen, que es opcional. */
  onSummary: () => void;
}) {
  const { progress } = useServices();
  const exercises = useMemo(() => clipExercises(clip), [clip]);
  const questions = clip.questions ?? [];
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [hits, setHits] = useState(0);
  const question = questions[index];
  const exercise = exercises[index];
  const heard = exercise?.type === 'mc' ? exercise.heard : undefined;

  function answer(option: number) {
    if (!question || !exercise || picked !== null) return;
    const correct = option === question.answerIndex;
    setPicked(option);
    if (correct) setHits((n) => n + 1);
    void progress.getState().record([
      {
        type: 'exercise_answered@1',
        payload: { exerciseId: exercise.id, correct, mode: 'practice' },
      },
    ]);
  }

  return (
    <div className={styles.screen} data-testid="clip-questions">
      <div className={styles.header}>
        <button
          type="button"
          className={styles.close}
          aria-label={t('clip.questions.leave')}
          onClick={onLeave}
        >
          ✕
        </button>
        <span className={styles.count}>
          {question
            ? t('practice.read.progress', { n: index + 1, total: questions.length })
            : t('clip.questions.done')}
        </span>
      </div>
      <div className={styles.body}>
        <h1>{localized(clip.title, clip.en.title)}</h1>
        {question && heard ? (
          <>
            <div>
              <HeardLine key={index} heard={heard} reveal={picked !== null} />
              {picked !== null && <Meaning key={index}>{heard.es}</Meaning>}
            </div>
            <QuestionStep
              key={index}
              question={question}
              picked={picked}
              onPick={answer}
              missKey="clip.questions.miss"
              last={index + 1 >= questions.length}
              onNext={() => {
                setPicked(null);
                setIndex((i) => i + 1);
              }}
            />
          </>
        ) : (
          <>
            <p className={styles.notice} data-testid="clip-score">
              {t('practice.read.score', { n: hits, total: questions.length })}
            </p>
            {hits < questions.length && (
              <p className={styles.notice}>{t('clip.questions.again')}</p>
            )}
            <button type="button" className={styles.action} onClick={onDone}>
              {t('clip.questions.continue')}
            </button>
            <p className={styles.notice}>{t('summary.optional')}</p>
            <button type="button" className={styles.card} onClick={onSummary}>
              <span aria-hidden="true">✍️</span> {t('summary.open')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
