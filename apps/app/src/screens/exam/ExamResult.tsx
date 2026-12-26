import { LEVELS, type ExerciseSkill, type Level } from '@linguapop/content';
import {
  EXAM_PASS_SKILL,
  EXAM_PASS_TOTAL,
  examMissing,
  examReinforce,
  gradedSkills,
  type ExamMode,
  type ExamScores,
  type ExamStatus,
} from '@linguapop/domain';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router';
import { useLevelPacks, useProgress, useServices } from '../../composition/context';
import { t, type TextKey } from '../../i18n';
import { Fox } from '../../mascots';
import { Confetti } from '../../ui/Confetti';
import { useSkillPractice } from '../learn/practica-de-habilidad';
import bars from '../learn/SkillBars.module.css';
import { AppealSheet } from './AppealSheet';
import styles from './ExamResult.module.css';
import { formatTime } from './formato';
import { appealTitle, mockVoided, mocksLeft, skillName, tm } from './modo';

/** Cuánto se espera la sincronización que abre el siguiente mundo antes de ir al mapa (milisegundos). */
export const OPEN_NEXT_TIMEOUT_MS = 10_000;

type ExamResultData = NonNullable<ExamStatus['result']>;

/**
 * Resultado del examen de nivel (maquetas `key-examen` y `key-no-aprobado-y-ubicacion`), armado solo con `estado`
 * (AD-51): la pantalla se elige con `result.passed` del servidor y la copia de la regla 75/60 solo explica. Sin
 * emojis. Al aprobar: confeti y `win` (una sola vez, solo al llegar de enviar), insignia dorada, «Ya eres …», la
 * línea «Puedes…», nota y barras, y el botón al siguiente mundo, que espera la sincronización. Al no aprobar: qué
 * faltó, la regla, barras con la marca de 60, «No estoy de acuerdo con mi nota» (`AppealNote`), hasta 3 refuerzos de las habilidades que faltaron y la hora de reapertura.
 *
 * El simulacro es sobrio: sin fiesta, insignia ni nivel. Aprobado, las notas y «Presentar el examen», que lleva a la
 * preparación (allí están las reglas) y solo sale si el servidor cuenta uno aprobado (`mocks.passed`). Reprobado, lo mismo
 * que el examen (sin apelación) con los simulacros que quedan hoy; la hora de reapertura, solo cuando no queda ninguno.
 */
export function ExamResult({
  mode,
  exitTo,
  status,
  celebrate,
}: {
  mode: ExamMode;
  /** A dónde se sale del simulacro: la preparación. */
  exitTo: string;
  status: ExamStatus & { result: ExamResultData };
  /** Se llega recién enviado: hay fiesta. Al volver a abrir la pantalla, no. */
  celebrate: boolean;
}) {
  const { result } = status;
  if (!result.passed) return <Failed mode={mode} exitTo={exitTo} status={status} />;
  return mode === 'simulacro' ? (
    <MockPassed exitTo={exitTo} status={status} />
  ) : (
    <Passed result={result} celebrate={celebrate} />
  );
}

/** Nombre en minúscula de una habilidad, para «Te faltó escucha». */
const lowerName = (skill: ExerciseSkill) => t(`exam.lower.${skill}` as TextKey);

/** «a», «a y b», «a, b y c». */
function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')}${t('exam.and')}${items.at(-1)}`;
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

/** ¿Se puede ir a presentar el examen? Solo con un simulacro de TU NIVEL que el servidor cuente como aprobado. */
const canPresent = (status: ExamStatus & { result: ExamResultData }) =>
  status.result.level === status.level && status.mocks?.passed === true;

function MockPassed({
  exitTo,
  status,
}: {
  exitTo: string;
  status: ExamStatus & { result: ExamResultData };
}) {
  const { requestSync } = useServices();
  const navigate = useNavigate();
  const { scores } = status.result;
  return (
    <div className={styles.screen} data-testid="exam-result" data-result="passed">
      <div className={styles.body}>
        <Fox mood="idle" width={130} className={styles.fox} />
        <h1 className={styles.title} role="status">
          {t('mock.passed')}
        </h1>
        {mockVoided(status) && <p className={styles.line}>{t('mock.voided')}</p>}
        {scores && (
          <ScoreBars
            scores={scores}
            title={tm('simulacro', 'exam.passed.score', { n: scores.total })}
          />
        )}
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            onClick={() => {
              requestSync();
              navigate(exitTo, { replace: true });
            }}
          >
            {t(canPresent(status) ? 'mock.present' : 'mock.toPrep')}
          </button>
        </div>
      </div>
    </div>
  );
}

function Failed({
  mode,
  exitTo,
  status,
}: {
  mode: ExamMode;
  exitTo: string;
  status: ExamStatus & { result: ExamResultData };
}) {
  const { result, reopensAt } = status;
  const isMock = mode === 'simulacro';
  const { requestSync } = useServices();
  const navigate = useNavigate();
  const progress = useProgress((s) => s.progress);
  const level = result.level;
  const units = useLevelPacks((s) => s.packs[level]?.units);
  const skillPractice = useSkillPractice(units ?? [], isMock ? exitTo : undefined);
  const { scores } = result;

  const missing = scores ? examMissing(scores) : null;
  // La misma función arma esta lista y la práctica que abre «Empezar refuerzos».
  const items =
    units && scores
      ? examReinforce(units, progress, scores, { speak: skillPractice.canPractice('speak') })
      : [];
  const time = reopensAt ? formatTime(reopensAt, progress.settings.timeZone) : null;
  const left = isMock ? mocksLeft(status) : null;

  const leave = (to: string) => {
    requestSync();
    navigate(to, { replace: true });
  };
  const startPractice = () => {
    if (!scores) return;
    requestSync();
    skillPractice.practiceExam(scores);
  };

  return (
    <div className={styles.screen} data-testid="exam-result" data-result="failed">
      <div className={styles.header}>
        <button
          type="button"
          className={styles.close}
          aria-label={t(isMock ? 'mock.toPrep' : 'exam.goMap')}
          onClick={() => leave(isMock ? exitTo : '/aprender')}
        >
          ✕
        </button>
      </div>
      <div className={styles.body}>
        <Fox mood="idle" width={130} className={styles.fox} />
        <h1 className={styles.title} role="status">
          {t(isMock ? 'mock.failed' : 'exam.failed')}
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
        {scores && !isMock && <AppealNote status={status} scores={scores} />}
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
          {items.length > 0 ? (
            <button type="button" className={styles.primary} onClick={startPractice}>
              {t('exam.reinforce.start')}
            </button>
          ) : isMock ? null : units ? (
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
          {isMock && (
            <button
              type="button"
              className={items.length > 0 ? styles.ghost : styles.primary}
              onClick={() => leave(exitTo)}
            >
              {t(canPresent(status) ? 'mock.present' : 'mock.toPrep')}
            </button>
          )}
          {left !== null && left > 0 && (
            <p className={styles.tomorrow} role="status" data-testid="mock-left">
              {left === 1 ? t('mock.left.one') : t('mock.left', { n: left })}
            </p>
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

/**
 * La apelación de este intento: el botón para pedirla (una vez, y solo si la IA calificó algo), «En revisión», o en qué
 * quedó si ya se revisó y no alcanzó para aprobar. Con una función anterior a las apelaciones no hay nada.
 */
function AppealNote({
  status,
  scores,
}: {
  status: ExamStatus & { result: ExamResultData };
  scores: ExamScores;
}) {
  const { attemptId } = status.result;
  const [open, setOpen] = useState(false);
  // Lo que devolvió `apelar`: la pantalla sigue con el resultado que ya mostraba.
  const [sent, setSent] = useState<ExamStatus['appeals']>(null);
  const appeals = sent ?? status.appeals;
  if (!appeals) return null;
  const mine = appeals.find((a) => a.attemptId === attemptId);
  if (mine) {
    return (
      <div className={styles.appeal} role="status" data-testid="exam-appeal">
        <b>{t(mine.outcome ? appealTitle(mine.outcome) : 'appeal.waiting')}</b>
        <p className={styles.line}>
          {mine.outcome ? t('appeal.reason', { reason: mine.outcome.reason }) : t('appeal.hint')}
        </p>
      </div>
    );
  }
  const skills = (['write', 'speak'] as const).filter((k) => scores[k] !== null);
  if (skills.length === 0) return null;
  return (
    <>
      <button type="button" className={styles.appealLink} onClick={() => setOpen(true)}>
        {t('appeal.open')}
      </button>
      {open && (
        <AppealSheet
          attemptId={attemptId}
          skills={skills}
          onClose={() => setOpen(false)}
          onSent={(next) => {
            setSent(next.appeals);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
