import { LEVELS, type ExerciseSkill, type Level } from '@linguapop/content';
import {
  EXAM_PASS_SKILL,
  EXAM_PASS_TOTAL,
  examMissing,
  gradedSkills,
  toReinforce,
  type ExamScores,
  type ExamStatus,
} from '@linguapop/domain';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router';
import { useLevelPacks, useProgress, useServices } from '../../composition/context';
import { interfaceLanguage, t, type TextKey } from '../../i18n';
import { Fox } from '../../mascots';
import { Confetti } from '../../ui/Confetti';
import { useSkillPractice } from '../learn/practica-de-habilidad';
import bars from '../learn/SkillBars.module.css';
import styles from './ExamResult.module.css';
import { skillName } from './ExamGate';

/** Cuánto se espera la sincronización que abre el siguiente mundo antes de ir al mapa (milisegundos). */
export const OPEN_NEXT_TIMEOUT_MS = 10_000;
/** Refuerzos que se listan como máximo. */
const MAX_REINFORCE = 3;

type ExamResultData = NonNullable<ExamStatus['result']>;

/**
 * Resultado del examen de nivel (maquetas `key-examen` y `key-no-aprobado-y-ubicacion`), armado solo con `estado`
 * (AD-51): la pantalla se elige con `result.passed` del servidor y la copia de la regla 75/60 solo explica. Sin
 * emojis. Al aprobar: confeti y `win` (una sola vez, solo al llegar de enviar), insignia dorada, «Ya eres …», la
 * línea «Puedes…», nota y barras, y el botón al siguiente mundo, que espera la sincronización. Al no aprobar: qué
 * faltó, la regla, barras con la marca de 60, hasta 3 refuerzos de la habilidad más baja y la hora de reapertura.
 */
export function ExamResult({
  status,
  celebrate,
}: {
  status: ExamStatus & { result: ExamResultData };
  /** Se llega recién enviado: hay fiesta. Al volver a abrir la pantalla, no. */
  celebrate: boolean;
}) {
  const { result } = status;
  return result.passed ? (
    <Passed result={result} celebrate={celebrate} />
  ) : (
    <Failed result={result} reopensAt={status.reopensAt} />
  );
}

/** Nombre en minúscula de una habilidad, para «Te faltó escucha». */
const lowerName = (skill: ExerciseSkill) => t(`exam.lower.${skill}` as TextKey);

/** «a», «a y b», «a, b y c». */
function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')}${t('exam.and')}${items.at(-1)}`;
}

/** Hora local de un instante ISO («12:00 a. m.»), en la zona del progreso. */
function formatTime(iso: string, timeZone: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const locale = interfaceLanguage() === 'en' ? 'en-US' : 'es-CO';
  try {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone }).format(
      date,
    );
  } catch {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date);
  }
}

/** Barras por habilidad del resultado (solo las evaluadas), con la pista y la marca de las barras del mundo. */
function ScoreBars({ scores, title }: { scores: ExamScores; title: string }) {
  return (
    <section className={`${bars.box} ${styles.card}`} data-testid="exam-bars">
      <div className={bars.meta}>
        <span>{title}</span>
        <span aria-hidden="true">{t('exam.mark', { n: EXAM_PASS_SKILL })}</span>
      </div>
      <div className={bars.skills}>
        {gradedSkills(scores).map((skill) => {
          const n = scores[skill] as number;
          const weak = n < EXAM_PASS_SKILL;
          const label = t(weak ? 'skills.aria.weak' : 'skills.aria', {
            skill: skillName(skill),
            n,
          });
          return (
            <div
              key={skill}
              className={`${bars.skill} ${bars.static}`}
              data-testid={`exam-skill-${skill}`}
              data-tone={weak ? 'weak' : 'ok'}
            >
              <span className={bars.name} aria-hidden="true">
                {skillName(skill)}
              </span>
              <span
                className={`${bars.track} ${weak ? bars.weak : bars.ok}`}
                role="progressbar"
                aria-label={label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={n}
                style={{ ['--mark' as string]: `${EXAM_PASS_SKILL}%` } as CSSProperties}
              >
                <i style={{ width: `${n}%` }} />
                <b aria-hidden="true" />
              </span>
              <span className={bars.value} aria-hidden="true">
                {n} %
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Passed({ result, celebrate }: { result: ExamResultData; celebrate: boolean }) {
  const { composition, requestSync, progress, levelPacks } = useServices();
  const navigate = useNavigate();
  const level = result.level;
  const next: Level | null = LEVELS[LEVELS.indexOf(level) + 1] ?? null;
  const [opening, setOpening] = useState(false);
  const played = useRef(false);

  useEffect(() => {
    if (!celebrate || played.current) return;
    played.current = true;
    composition.sound.play('win');
  }, [celebrate, composition]);

  // «Ir a B2»: espera a que la sincronización traiga el nivel aprobado y luego el paquete del siguiente. Listo: abre
  // su mundo; bajándose: sigue esperando; sin bajar (ahorro de datos, sin publicar o con error): al mapa ya, que tiene
  // «Descargar». Pasados 10 s, al mapa (el mundo se abre allí cuando llegue).
  useEffect(() => {
    if (!opening || !next) return;
    let done = false;
    let asked = false;
    const go = (to: string) => {
      if (done) return;
      done = true;
      navigate(to, { replace: true });
    };
    const ready = () => {
      const packs = levelPacks.getState();
      return packs.status[next] === 'ready' && !!packs.packs[next];
    };
    const check = () => {
      if (ready()) go(`/mundo/${next}`);
      if (asked || !progress.getState().progress.levelsPassed.includes(level)) return;
      asked = true;
      // `refresh` se une a la descarga en curso del nivel o la empieza; al terminar se sabe en qué quedó.
      void levelPacks
        .getState()
        .refresh()
        .then(() => {
          if (ready()) go(`/mundo/${next}`);
          else if (levelPacks.getState().status[next] !== 'downloading') go('/aprender');
        });
    };
    const timer = setTimeout(() => go('/aprender'), OPEN_NEXT_TIMEOUT_MS);
    const stops = [progress.subscribe(check), levelPacks.subscribe(check)];
    check();
    return () => {
      done = true;
      clearTimeout(timer);
      stops.forEach((stop) => stop());
    };
  }, [opening, next, level, navigate, progress, levelPacks]);

  const onContinue = () => {
    requestSync();
    if (next) setOpening(true);
    else navigate('/aprender', { replace: true });
  };

  return (
    <div className={styles.screen} data-testid="exam-result" data-result="passed">
      {celebrate && <Confetti count={90} />}
      <div className={styles.body}>
        <Fox mood="celebrate" sparkles={false} width={150} className={styles.fox} />
        <h1 className={styles.display} role="status">
          {t('exam.passed')}
        </h1>
        <div
          className={styles.badge}
          role="img"
          aria-label={t('exam.passed.badge', { level })}
          data-testid="exam-badge"
        >
          {level}
        </div>
        <p className={styles.now}>{t('exam.passed.now', { level })}</p>
        <p className={styles.line}>{t(`exam.can.${level}` as TextKey)}</p>
        {result.scores && (
          <ScoreBars
            scores={result.scores}
            title={t('exam.passed.score', { n: result.scores.total })}
          />
        )}
        <div className={styles.actions}>
          {opening && next ? (
            <p className={styles.opening} role="status">
              {t('exam.opening', { level: next })}
            </p>
          ) : (
            <button type="button" className={styles.ok} onClick={onContinue}>
              {next ? t('exam.toLevel', { level: next }) : t('exam.goMap')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Failed({ result, reopensAt }: { result: ExamResultData; reopensAt: string | null }) {
  const { requestSync } = useServices();
  const navigate = useNavigate();
  const progress = useProgress((s) => s.progress);
  const level = result.level;
  const units = useLevelPacks((s) => s.packs[level]?.units);
  const skillPractice = useSkillPractice(units ?? []);
  const { scores } = result;

  const missing = scores ? examMissing(scores) : null;
  // Habilidad a reforzar: la más baja de las que faltaron; si solo faltó el total, la de nota más baja.
  const focus: ExerciseSkill | null = scores
    ? (missing!.skills[0] ??
      [...gradedSkills(scores)].sort((a, b) => (scores[a] as number) - (scores[b] as number))[0] ??
      null)
    : null;
  const items = units && focus ? toReinforce(units, progress, focus).slice(0, MAX_REINFORCE) : [];
  const time = reopensAt ? formatTime(reopensAt, progress.settings.timeZone) : null;

  const leave = (to: string) => {
    requestSync();
    navigate(to, { replace: true });
  };
  const startPractice = () => {
    if (!focus) return;
    requestSync();
    skillPractice.practice(focus);
  };
  const canPractice = items.length > 0 && focus !== null && skillPractice.canPractice(focus);

  return (
    <div className={styles.screen} data-testid="exam-result" data-result="failed">
      <div className={styles.header}>
        <button
          type="button"
          className={styles.close}
          aria-label={t('exam.goMap')}
          onClick={() => leave('/aprender')}
        >
          ✕
        </button>
      </div>
      <div className={styles.body}>
        <Fox mood="idle" width={130} className={styles.fox} />
        <h1 className={styles.title} role="status">
          {t('exam.failed')}
        </h1>
        {scores && missing && (
          <p className={styles.line} data-testid="exam-missing">
            {missing.skills.length > 0
              ? t('exam.failed.skills', {
                  skills: joinList(
                    missing.skills.map((k) =>
                      t('exam.failed.item', { skill: lowerName(k), n: scores[k] as number }),
                    ),
                  ),
                })
              : t('exam.failed.total')}{' '}
            {t('exam.failed.rule', {
              n: scores.total,
              total: EXAM_PASS_TOTAL,
              skill: EXAM_PASS_SKILL,
            })}
          </p>
        )}
        {scores && <ScoreBars scores={scores} title={t('exam.bySkill')} />}
        {items.length > 0 && (
          <section className={`${bars.box} ${styles.card}`} data-testid="exam-reinforce">
            <p className={styles.reinforceTitle}>
              {items.length === 1
                ? t('exam.reinforce.one')
                : t('exam.reinforce', { n: items.length })}
            </p>
            <ul className={styles.reinforce}>
              {items.map((i) => (
                <li key={i.exercise.id} lang="en">
                  {i.text}
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className={styles.actions}>
          {canPractice ? (
            <button type="button" className={styles.primary} onClick={startPractice}>
              {t('exam.reinforce.start')}
            </button>
          ) : units ? (
            <button
              type="button"
              className={styles.primary}
              onClick={() => leave(`/mundo/${level}`)}
            >
              {t('exam.keepGoing', { level })}
            </button>
          ) : (
            <button type="button" className={styles.primary} onClick={() => leave('/aprender')}>
              {t('exam.toMap')}
            </button>
          )}
          {time && (
            <p className={styles.tomorrow} role="status" data-testid="exam-reopens">
              {t('exam.tomorrow', { time })}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
