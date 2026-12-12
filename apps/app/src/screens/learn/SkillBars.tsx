import { type ExerciseSkill, type Level, type Unit } from '@linguapop/content';
import {
  SKILL_PASS_PERCENT,
  dayKey,
  practiceConfig,
  skillReport,
  toReinforce,
  type SkillBar,
} from '@linguapop/domain';
import { useMemo, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router';
import { useProgress, useServices } from '../../composition/context';
import { t } from '../../i18n';
import { Modal } from '../../ui/Modal';
import { PRACTICE_SESSION_PATH } from '../practice/PracticeScreen';
import styles from './SkillBars.module.css';

/** Orden de las barras, como en la maqueta: Lectura, Escucha, Escritura, Habla. */
const BAR_ORDER: readonly ExerciseSkill[] = ['read', 'listen', 'write', 'speak'];

/** Gris si aún no hay nada que medir: sin ejercicios de la habilidad o sin ninguno respondido. */
const isIdle = (bar: SkillBar) => bar.total === 0 || !bar.started;

function ariaLabel(skill: ExerciseSkill, bar: SkillBar): string {
  const name = t(`skills.${skill}`);
  if (bar.total === 0) return t('skills.aria.empty', { skill: name });
  if (!bar.started) return t('skills.aria.idle', { skill: name, n: bar.percent });
  return t(bar.weak ? 'skills.aria.weak' : 'skills.aria', { skill: name, n: bar.percent });
}

/**
 * Las cuatro barras por habilidad de un nivel (lectura, escucha, escritura, habla) con la marca de
 * `SKILL_PASS_PERCENT`: verde por encima, rojo por debajo, gris sin nada que medir. Tocar una abre
 * qué reforzar de esa habilidad y «Practicar» arma una práctica con esos ejercicios (para todos los
 * planes). En habla, sin micrófono, se dice el motivo y no hay botón.
 */
export function SkillBars({ level, units }: { level: Level; units: Unit[] }) {
  const { composition, lesson } = useServices();
  const progress = useProgress((s) => s.progress);
  const navigate = useNavigate();
  const [open, setOpen] = useState<ExerciseSkill | null>(null);
  const report = useMemo(() => skillReport(units, progress), [units, progress]);

  function practice(skill: ExerciseSkill) {
    const today = dayKey(composition.clock.now(), progress.settings.timeZone);
    const result = practiceConfig(
      { kind: 'reinforce-level', units, skill },
      { units: composition.course.units, progress, random: composition.random },
      today,
    );
    if (!result.ok) return;
    setOpen(null);
    lesson.getState().start(result.config);
    navigate(PRACTICE_SESSION_PATH);
  }

  return (
    <div className={styles.box} data-testid="skill-bars">
      <div className={styles.meta}>
        <span>{t('skills.title')}</span>
        <span>{t('skills.mark', { n: SKILL_PASS_PERCENT })}</span>
      </div>
      <div className={styles.skills}>
        {BAR_ORDER.map((skill) => {
          const bar = report[skill];
          const tone = isIdle(bar) ? 'idle' : bar.weak ? 'weak' : 'ok';
          // Dentro del botón la pista es decorativa: lo dicho va en el nombre del botón.
          const meter =
            bar.total === 0
              ? {
                  role: 'progressbar',
                  'aria-label': ariaLabel(skill, bar),
                  'aria-valuemin': 0,
                  'aria-valuemax': 100,
                  'aria-valuenow': bar.percent,
                }
              : { 'aria-hidden': true };
          const row = (
            <>
              <span className={styles.name}>{t(`skills.${skill}`)}</span>
              <span
                className={`${styles.track} ${styles[tone]}`}
                {...meter}
                style={{ ['--mark' as string]: `${SKILL_PASS_PERCENT}%` } as CSSProperties}
              >
                <i style={{ width: `${bar.percent}%` }} />
                <b aria-hidden="true" />
              </span>
              <span className={styles.value}>
                {bar.total === 0 ? t('skills.empty') : `${bar.percent} %`}
              </span>
            </>
          );
          return bar.total === 0 ? (
            <div
              key={skill}
              className={`${styles.skill} ${styles.static}`}
              data-testid={`skill-${skill}`}
              data-tone={tone}
            >
              {row}
            </div>
          ) : (
            <button
              key={skill}
              type="button"
              className={styles.skill}
              aria-label={ariaLabel(skill, bar)}
              data-testid={`skill-${skill}`}
              data-tone={tone}
              onClick={() => setOpen(skill)}
            >
              {row}
            </button>
          );
        })}
      </div>
      {open && (
        <ReinforceSheet
          skill={open}
          bar={report[open]}
          level={level}
          units={units}
          onPractice={() => practice(open)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

function ReinforceSheet({
  skill,
  bar,
  level,
  units,
  onPractice,
  onClose,
}: {
  skill: ExerciseSkill;
  bar: SkillBar;
  level: Level;
  units: Unit[];
  onPractice: () => void;
  onClose: () => void;
}) {
  const { composition } = useServices();
  const progress = useProgress((s) => s.progress);
  const items = toReinforce(units, progress, skill);
  const noMic = skill === 'speak' && !composition.speech.capabilities().canListen;

  return (
    <Modal title={t('skills.sheet', { skill: t(`skills.${skill}`) })} onClose={onClose}>
      {items.length === 0 ? (
        <p className={styles.empty} role="status">
          {bar.weak ? t('skills.keepGoing', { level }) : t('skills.nothing')}
        </p>
      ) : (
        <ul className={styles.list} data-testid="reinforce-list">
          {items.map((i) => (
            <li key={i.exercise.id}>
              <span lang="en">{i.text}</span>
              {i.reason === 'voice' && <small className={styles.voice}>{t('skills.voice')}</small>}
            </li>
          ))}
        </ul>
      )}
      {noMic && (
        <p className={styles.empty} role="status">
          {t('skills.noMic')}
        </p>
      )}
      <div className={styles.actions}>
        {items.length > 0 && !noMic && (
          <button type="button" className={styles.practice} onClick={onPractice}>
            {t('skills.practice')}
          </button>
        )}
        <button type="button" className={styles.close} onClick={onClose}>
          {t('skills.close')}
        </button>
      </div>
    </Modal>
  );
}
