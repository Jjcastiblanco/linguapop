import {
  LESSON_PASS_PERCENT,
  dayKey,
  passesLesson,
  visibleStreak,
  type LessonState,
  type LessonSummary,
} from '@linguapop/domain';
import type { Unit } from '@linguapop/content';
import { useProgress, useServices } from '../../composition/context';
import { localized, t } from '../../i18n';
import { Fox } from '../../mascots';
import { Confetti } from '../../ui/Confetti';
import styles from './LessonResult.module.css';

const TITLES = {
  lesson: 'lesson.finished.title',
  review: 'session.finished.practice',
  practice: 'session.finished.practice',
  timed: 'session.finished.timed',
  test: 'session.finished.test',
} as const;

type Props = {
  lesson: LessonState;
  summary: LessonSummary;
  /** Unidad de la lección; las sesiones de práctica sueltas no la tienen. */
  unit?: Unit;
  onContinue: () => void;
  /** Vuelve a empezar la misma lección (lección de un mundo sin el 80 %). */
  onRetry?: () => void;
};

/** Minutos y segundos con dos dígitos en los segundos: `1:05`. */
export function formatDuration(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** Pantalla final de lección: premio, precisión, tiempo, racha y, si toca, la unidad completada. */
export function LessonResult({ lesson, summary, unit, onContinue, onRetry }: Props) {
  const { composition } = useServices();
  const progress = useProgress((s) => s.progress);
  const { score, outOfHearts } = summary;
  const { config } = lesson;

  const today = dayKey(composition.clock.now(), progress.settings.timeZone);
  const streak = visibleStreak(progress.streak, today, progress.settings.plan);
  const lastOfUnit = unit?.lessons.at(-1)?.id === config.lessonId;
  // Lección nueva de un mundo: se aprueba (y abre la siguiente) solo con `LESSON_PASS_PERCENT`.
  const worldLesson =
    config.mode === 'lesson' && config.level !== undefined && !outOfHearts && !config.isReplay;
  const lessonPassed = worldLesson && passesLesson(lesson.correct, lesson.answered);
  const lessonFailed = worldLesson && !lessonPassed;
  const unitCompleted =
    unit !== undefined && !outOfHearts && !config.isReplay && lastOfUnit && !lessonFailed;
  const testUnit =
    config.mode === 'test'
      ? composition.course.units.find((u) => u.id === config.unitId)
      : undefined;

  return (
    <div className={`${styles.body}`}>
      {!outOfHearts && !lessonFailed && (
        <Confetti count={unitCompleted || score.perfect ? 90 : 50} />
      )}
      <Fox
        mood={outOfHearts ? 'sad' : lessonFailed ? 'idle' : 'celebrate'}
        className={styles.fox}
      />
      <h2>
        {outOfHearts
          ? t('lesson.finished.nohearts')
          : lessonFailed
            ? t('result.lesson.almost')
            : t(TITLES[config.mode])}
      </h2>
      {outOfHearts && <p className={styles.note}>{t('lesson.nohearts.text')}</p>}
      {score.perfect && <p className={styles.badge}>{t('result.perfect')}</p>}
      {lessonPassed && (
        <p className={styles.unit} role="status" data-testid="result-lesson">
          {t('result.lesson.passed', { n: score.accuracy })}
        </p>
      )}
      {lessonFailed && (
        <p className={styles.note} role="status" data-testid="result-lesson">
          {t('result.lesson.failed', { need: LESSON_PASS_PERCENT, n: score.accuracy })}
        </p>
      )}
      {unit && unitCompleted && (
        <p className={styles.unit} role="status">
          {t('result.unit', { unit: localized(unit.name, unit.en?.name) })}
        </p>
      )}

      {config.mode === 'timed' && (
        <p className={styles.note} role="status" data-testid="result-timed">
          {t('result.timed', { n: lesson.correct, best: progress.stats.timedBest })}
        </p>
      )}
      {testUnit && score.passed !== null && (
        <p className={score.passed ? styles.unit : styles.note} role="status">
          {t(score.passed ? 'result.test.passed' : 'result.test.failed', {
            unit: localized(testUnit.name, testUnit.en?.name),
          })}
        </p>
      )}

      <dl className={styles.stats}>
        <div className={`${styles.stat} ${styles.xp}`}>
          <dt>{t('result.xp')}</dt>
          <dd data-testid="result-xp">⚡ {score.xp}</dd>
        </div>
        <div className={`${styles.stat} ${styles.acc}`}>
          <dt>{t('result.accuracy')}</dt>
          <dd data-testid="result-accuracy">🎯 {score.accuracy}%</dd>
        </div>
        <div className={`${styles.stat} ${styles.time}`}>
          <dt>{t('result.time')}</dt>
          <dd data-testid="result-time">⏱ {formatDuration(summary.durationSec)}</dd>
        </div>
        <div className={`${styles.stat} ${styles.gems}`}>
          <dt>{t('result.gems')}</dt>
          <dd data-testid="result-gems">💎 {score.gems}</dd>
        </div>
      </dl>

      {config.isReplay && !outOfHearts && <p className={styles.note}>{t('result.replay')}</p>}
      {streak > 0 && (
        <p className={styles.streak} data-testid="result-streak">
          🔥 {t(streak === 1 ? 'result.streak.one' : 'result.streak', { n: streak })}
        </p>
      )}

      {lessonFailed && onRetry && (
        <button type="button" className={styles.action} onClick={onRetry}>
          {t('result.lesson.retry')}
        </button>
      )}
      <button
        type="button"
        className={lessonFailed && onRetry ? styles.ghost : styles.action}
        onClick={onContinue}
      >
        {t('lesson.finished.continue')}
      </button>
    </div>
  );
}
