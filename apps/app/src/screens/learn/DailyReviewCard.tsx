import type { Course } from '@linguapop/content';
import { dailyReviewCount, dayKey, practiceConfig } from '@linguapop/domain';
import { useNavigate } from 'react-router';
import { useProgress, useServices } from '../../composition/context';
import { t } from '../../i18n';
import { LEARN_PATH, PRACTICE_SESSION_PATH } from '../practice/PracticeScreen';
import styles from './LearnScreen.module.css';

/**
 * Tarjeta «Repaso de hoy» (todos los planes): cuenta los ejercicios vencidos del curso y, si se
 * pasan, de los paquetes de niveles cargados; tocarla abre el repaso y al terminar vuelve a Aprender.
 * Sin vencidos se ve deshabilitada con «al día».
 */
export function DailyReviewCard({ levelUnits }: { levelUnits?: ReadonlyArray<Course['units']> }) {
  const { composition, lesson } = useServices();
  const progress = useProgress((s) => s.progress);
  const navigate = useNavigate();
  const today = dayKey(composition.clock.now(), progress.settings.timeZone);
  const input = {
    units: composition.course.units,
    progress,
    random: composition.random,
    readings: composition.readings,
    ...(levelUnits ? { levelUnits } : {}),
  };
  const dueCount = dailyReviewCount(input, today);

  function startDaily() {
    const result = practiceConfig({ kind: 'daily' }, input, today);
    if (!result.ok) return;
    lesson.getState().start(result.config);
    navigate(PRACTICE_SESSION_PATH, { state: { exitTo: LEARN_PATH } });
  }

  return (
    <button
      type="button"
      className={styles.daily}
      data-testid="daily-review"
      disabled={dueCount === 0}
      onClick={startDaily}
    >
      <span aria-hidden="true" style={{ fontSize: 28 }}>
        🔁
      </span>
      <span className={styles.novaText}>
        <span className={styles.novaTitle}>{t('learn.daily.title')}</span>
        <span className={styles.novaSub}>
          {dueCount === 0 ? t('learn.daily.done') : t('learn.daily.due', { n: dueCount })}
        </span>
      </span>
    </button>
  );
}
