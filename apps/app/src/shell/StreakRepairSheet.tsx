import {
  brokenStreak,
  dayKey,
  daysBetween,
  localHour,
  practiceConfig,
  type DayKey,
} from '@linguapop/domain';
import { LEVELS } from '@linguapop/content';
import { useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useLevelPacks, useProgress, useServices, type AppServices } from '../composition/context';
import { t } from '../i18n';
import { Modal } from '../ui/Modal';
import { LEARN_PATH, PRACTICE_SESSION_PATH } from '../screens/practice/PracticeScreen';
import styles from './StreakRepairSheet.module.css';

/**
 * Día en que se tocó «Ahora no», por sesión de la app (en memoria): la hoja no vuelve ese día
 * aunque el marco se monte otra vez al salir de una lección.
 */
const dismissed = new WeakMap<AppServices, DayKey>();

/**
 * Hoja de racha reparable (currículo nuevo): al abrir la app con la racha rota y aún en plazo,
 * ofrece recuperarla con un repaso extra. Sin ejercicios que repasar no se muestra.
 */
export function StreakRepairSheet() {
  const services = useServices();
  const { composition, lesson } = services;
  const progress = useProgress((s) => s.progress);
  const packs = useLevelPacks((s) => s.packs);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const now = composition.clock.now();
  const { timeZone } = progress.settings;
  const today = dayKey(now, timeZone);
  const [closedOn, setClosedOn] = useState(() => dismissed.get(services));

  const levelUnits = useMemo(
    () => LEVELS.flatMap((l) => (packs[l] ? [packs[l].units] : [])),
    [packs],
  );
  const broken = brokenStreak(progress.streak, today, progress.settings.plan);
  const input = {
    units: composition.course.units,
    progress,
    readings: composition.readings,
    levelUnits,
  };
  // Solo para saber si hay qué repasar (sin ejercicios no se ofrece); el azar se toma al empezar.
  const available =
    broken !== null &&
    practiceConfig({ kind: 'streak-repair' }, { ...input, random: { next: () => 0 } }, today).ok;

  if (!broken || !available || closedOn === today) return null;

  // Las 48 h van desde el inicio del día de la rotura: lo que queda de hoy y, si toca, de mañana.
  const hoursLeft = Math.max(
    1,
    24 * (daysBetween(today, broken.deadline) ?? 0) - localHour(now, timeZone),
  );

  function later() {
    dismissed.set(services, today);
    setClosedOn(today);
  }

  function start() {
    const result = practiceConfig(
      { kind: 'streak-repair' },
      { ...input, random: composition.random },
      today,
    );
    if (!result.ok) return;
    lesson.getState().start(result.config);
    // Lanzado desde Aprender, al terminar o cerrar la sesión se vuelve a Aprender.
    const fromLearn = pathname === LEARN_PATH || pathname.startsWith(`${LEARN_PATH}/`);
    navigate(PRACTICE_SESSION_PATH, fromLearn ? { state: { exitTo: LEARN_PATH } } : {});
  }

  return (
    <Modal title={t('streakRepair.title')} onClose={later}>
      <div data-testid="streak-repair">
        <p className={styles.text}>
          {broken.lost === 1
            ? t('streakRepair.text.one')
            : t('streakRepair.text', { n: broken.lost })}
        </p>
        <p className={styles.left} role="status">
          {t('streakRepair.left', { h: hoursLeft })}
        </p>
        <div className={styles.actions}>
          <button type="button" className={styles.primary} onClick={start}>
            {t('streakRepair.start')}
          </button>
          <button type="button" onClick={later}>
            {t('streakRepair.later')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
