import {
  dailyReviewCount,
  dayKey,
  isNovaUnlocked,
  learningPath,
  placementOffer,
  practiceConfig,
  reinforcementNeeded,
  visibleStreak,
} from '@linguapop/domain';
import { useNavigate } from 'react-router';
import { useCurriculumFlag, useProgress, useServices, useUi } from '../../composition/context';
import { localized, t } from '../../i18n';
import { Nova } from '../../mascots';
import { LEARN_PATH, PRACTICE_SESSION_PATH } from '../practice/PracticeScreen';
import styles from './LearnScreen.module.css';
import { UnitPath } from './UnitPath';
import { WorldsMap } from './WorldsMap';

/**
 * Pestaña Aprender: con el interruptor «currículo nuevo» encendido, el mapa de seis mundos A1–C2;
 * apagado, el camino de siempre (AD-23).
 */
export function LearnScreen() {
  return useCurriculumFlag() ? <WorldsMap /> : <CurrentPath />;
}

/** Pantalla de inicio: meta diaria, llamada con Nova y el camino de unidades, lecciones y cofres. */
function CurrentPath() {
  const { composition, lesson, ui } = useServices();
  const progress = useProgress((s) => s.progress);
  const navigate = useNavigate();
  const { units } = composition.course;

  const today = dayKey(composition.clock.now(), progress.settings.timeZone);
  const goal = progress.settings.dailyGoalXp;
  const xpToday = progress.xpByDay[today] ?? 0;
  const path = learningPath(units, {
    lessonsDone: progress.lessonsDone,
    chestsOpened: progress.chestsOpened,
  });
  const novaOpen = isNovaUnlocked(units, progress.lessonsDone);
  const pro = progress.settings.plan === 'pro';

  // Racha detenida: se dice sin culpa y se invita a retomar; desaparece con la primera actividad.
  const streakPaused =
    progress.streak.streak > 0 &&
    progress.streak.lastDay !== '' &&
    visibleStreak(progress.streak, today, progress.settings.plan) === 0;

  const dueCount = dailyReviewCount(
    { units, progress, random: composition.random, readings: composition.readings },
    today,
  );

  const reinforce = reinforcementNeeded(units, progress);

  const dismissed = useUi((s) => s.placementDismissed);
  const offered = placementOffer(units, progress.lessonsDone);
  const placement = pro && offered && !dismissed.includes(offered.id) ? offered : null;

  function startPlacement() {
    if (!placement) return;
    const result = practiceConfig(
      { kind: 'placement', unitId: placement.id },
      { units, progress, random: composition.random, readings: composition.readings },
      today,
    );
    if (!result.ok) return;
    void ui.getState().dismissPlacement(placement.id);
    lesson.getState().start(result.config);
    navigate(PRACTICE_SESSION_PATH, { state: { exitTo: LEARN_PATH } });
  }

  function startReinforce() {
    if (!reinforce) return;
    const result = practiceConfig(
      { kind: 'reinforce', ...(reinforce.reason === 'skill' ? { skill: reinforce.skill } : {}) },
      { units, progress, random: composition.random, readings: composition.readings },
      today,
    );
    if (!result.ok) return;
    lesson.getState().start(result.config);
    navigate(PRACTICE_SESSION_PATH, { state: { exitTo: LEARN_PATH } });
  }

  function startDaily() {
    const result = practiceConfig(
      { kind: 'daily' },
      { units, progress, random: composition.random, readings: composition.readings },
      today,
    );
    if (!result.ok) return;
    lesson.getState().start(result.config);
    navigate(PRACTICE_SESSION_PATH, { state: { exitTo: LEARN_PATH } });
  }

  return (
    <div>
      <h1 className={styles.srOnly}>{t('screen.learn.title')}</h1>

      <section className={styles.goal} aria-label={t('learn.goal', { xp: xpToday, goal })}>
        <div className={styles.goalIcon} aria-hidden="true">
          {xpToday >= goal ? '🎁' : '🎯'}
        </div>
        <div className={styles.goalBody}>
          <b>{t('learn.goal', { xp: xpToday, goal })}</b>
          <div className={styles.bar}>
            <i style={{ width: `${Math.min(100, Math.round((100 * xpToday) / goal))}%` }} />
          </div>
        </div>
      </section>

      {streakPaused && (
        <p className={styles.pause} role="status" data-testid="streak-paused">
          🌱{' '}
          {t('learn.streakBroken', {
            n: progress.streak.streak,
            best: progress.streak.best,
          })}
        </p>
      )}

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

      {reinforce && (
        <button
          type="button"
          className={styles.daily}
          data-testid="reinforce"
          onClick={startReinforce}
        >
          <span aria-hidden="true" style={{ fontSize: 28 }}>
            💪
          </span>
          <span className={styles.novaText}>
            <span className={styles.novaTitle}>{t('learn.reinforce.title')}</span>
            <span className={styles.novaSub}>
              {reinforce.reason === 'retention'
                ? t('learn.reinforce.retention')
                : t(`learn.reinforce.skill.${reinforce.skill}`)}
            </span>
          </span>
        </button>
      )}

      {placement && (
        <div className={styles.offer} data-testid="placement-offer">
          <button type="button" className={styles.daily} onClick={startPlacement}>
            <span aria-hidden="true" style={{ fontSize: 28 }}>
              🏁
            </span>
            <span className={styles.novaText}>
              <span className={styles.novaTitle}>{t('learn.placement.title')}</span>
              <span className={styles.novaSub}>
                {t('learn.placement.sub', { unit: localized(placement.name, placement.en?.name) })}
              </span>
            </span>
          </button>
          <button
            type="button"
            className={styles.offerDismiss}
            onClick={() => void ui.getState().dismissPlacement(placement.id)}
          >
            {t('learn.placement.dismiss')}
          </button>
        </div>
      )}

      <button
        type="button"
        className={styles.nova}
        disabled={!novaOpen}
        onClick={() => navigate('/llamada')}
      >
        <span className={styles.novaAvatar}>
          <Nova expression="smirk" decorative />
        </span>
        <span className={styles.novaText}>
          <span className={styles.novaTitle}>
            {t('learn.nova.title')} {pro && <span className={styles.pro}>{t('app.pro')}</span>}
          </span>
          <span className={styles.novaSub}>
            {novaOpen
              ? t('learn.nova.subtitle')
              : `🔒 ${t('learn.nova.locked', { unit: units[0] ? localized(units[0].name, units[0].en?.name) : '' })}`}
          </span>
        </span>
        <span aria-hidden="true" style={{ fontSize: 26 }}>
          {novaOpen ? '📞' : '🔒'}
        </span>
      </button>

      {!pro && (
        <div className={styles.ad}>
          📢 {t('learn.ad')}
          <br />
          <span className={styles.pro}>{t('app.pro')}</span> {t('learn.ad.pro')}
        </div>
      )}

      <UnitPath path={path} lessonHref={(u, l) => `/leccion/${u}/${l}`} skip />
    </div>
  );
}
