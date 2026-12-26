import type { Level, LevelPack } from '@linguapop/content';
import { ExamError, currentLevel, type ExamMode, type ExamStatus } from '@linguapop/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { useOnline, useProgress, useServices } from '../../composition/context';
import { t } from '../../i18n';
import { SkillBars } from '../learn/SkillBars';
import { useWorldPack } from '../learn/useWorldPack';
import exam from './Exam.module.css';
import styles from './ExamPrep.module.css';
import { ExamRules } from './ExamRules';
import { formatTime } from './formato';
import { examPath, mockVoided, mocksLeft, prepPath, tm } from './modo';

type CardState =
  | { kind: 'loading' }
  | { kind: 'error' }
  /** Sin sesión o sin interruptor: no hay nada que ofrecer. */
  | { kind: 'hidden' }
  /** Función del servidor anterior a los simulacros. */
  | { kind: 'not-ready' }
  | { kind: 'ready'; status: ExamStatus };

/**
 * «Preparación» de TU NIVEL (`/mundo/:level/preparacion`): las barras por habilidad con sus refuerzos, que funcionan
 * sin conexión y son opcionales, el simulacro y el acceso al examen. Otro nivel vuelve al mapa. Todo lo del simulacro y
 * del examen sale de `estado` (AD-38), pedido una vez por modo y nunca a la vez: cada petición puede calificar.
 */
export function ExamPrep() {
  const world = useWorldPack(useParams().level);
  const mine = useProgress((s) => currentLevel(s.progress));
  if (world.kind === 'wait') return null;
  if (world.kind === 'leave' || world.level !== mine) return <Navigate to="/aprender" replace />;
  return <Prep key={world.level} level={world.level} pack={world.pack} />;
}

function Prep({ level, pack }: { level: Level; pack: LevelPack }) {
  const { composition } = useServices();
  const online = useOnline();
  const [mock, setMock] = useState<CardState>({ kind: 'loading' });
  const [real, setReal] = useState<CardState>({ kind: 'loading' });
  const [rules, setRules] = useState<{ mode: ExamMode; status: ExamStatus } | null>(null);
  const available = composition.exam.available();
  // Cada lectura nueva (o salir) deja sin efecto la anterior, que tampoco pide ya el segundo estado.
  const run = useRef(0);
  // Una lectura espera a que termine la petición de la anterior: nunca hay dos en curso.
  const queue = useRef(Promise.resolve());

  const load = useCallback(() => {
    const mine = ++run.current;
    const read = async (mode: ExamMode): Promise<CardState> => {
      try {
        return { kind: 'ready', status: await composition.exam.status(mode) };
      } catch (e) {
        const reason = e instanceof ExamError ? e.reason : 'unavailable';
        if (reason === 'flag-off' || reason === 'signed-out') return { kind: 'hidden' };
        return { kind: mode === 'simulacro' && reason === 'invalid' ? 'not-ready' : 'error' };
      }
    };
    setMock({ kind: 'loading' });
    setReal({ kind: 'loading' });
    queue.current = queue.current.then(async () => {
      if (mine !== run.current) return;
      const first = await read('simulacro');
      if (mine !== run.current) return;
      setMock(first);
      if (first.kind === 'hidden') {
        setReal(first);
        return;
      }
      const second = await read('examen');
      if (mine === run.current) setReal(second);
    });
  }, [composition]);

  useEffect(() => {
    if (available && online) load();
    return () => {
      run.current += 1;
    };
  }, [available, online, load]);

  const card = (mode: ExamMode, state: CardState) => (
    <Card
      mode={mode}
      level={level}
      state={state}
      onRetry={() => load()}
      onStart={(status) => setRules({ mode, status })}
    />
  );

  return (
    <div className={styles.prep} data-testid={`exam-prep-${level}`}>
      <Link className={styles.back} to={`/mundo/${level}`}>
        <span aria-hidden="true">←</span> {t('prep.back', { level })}
      </Link>
      <h1 className={styles.title}>{t('prep.title', { level })}</h1>
      <p className={styles.note}>{t('prep.intro', { level })}</p>
      <SkillBars level={level} units={pack.units} exitTo={prepPath(level)} />
      {available &&
        (online ? (
          <>
            {card('simulacro', mock)}
            {card('examen', real)}
          </>
        ) : (
          <section
            className={styles.card}
            data-testid="prep-simulacro"
            aria-label={t('prep.mock', { level })}
          >
            <h2 className={styles.cardTitle}>{t('prep.mock', { level })}</h2>
            <p className={styles.note} role="status">
              {t('exam.offline')}
            </p>
          </section>
        ))}
      {rules && online && (
        <ExamRules
          mode={rules.mode}
          level={level}
          status={rules.status}
          onClose={() => setRules(null)}
          onStale={() => {
            setRules(null);
            load();
          }}
        />
      )}
    </div>
  );
}

/** La tarjeta de un modo: su título y lo que el servidor deja hacer. Nada si no hay qué ofrecer. */
function Card({
  mode,
  level,
  state,
  onRetry,
  onStart,
}: {
  mode: ExamMode;
  level: Level;
  state: CardState;
  onRetry: () => void;
  onStart: (status: ExamStatus) => void;
}) {
  const isMock = mode === 'simulacro';
  if (state.kind === 'hidden') return null;
  let content;
  if (state.kind === 'loading') {
    content = (
      <p className={styles.note} role="status">
        {t(isMock ? 'exam.loading' : 'exam.gate.loading')}
      </p>
    );
  } else if (state.kind === 'error') {
    content = (
      <>
        <p className={styles.note} role="status">
          {tm(mode, 'exam.gate.error')}
        </p>
        <button type="button" className={exam.ghost} onClick={onRetry}>
          {t('exam.retry')}
        </button>
      </>
    );
  } else if (state.kind === 'not-ready') {
    content = <p className={styles.note}>{t('prep.mock.notReady', { level })}</p>;
  } else if (state.status.attempt) {
    content = (
      <InProgress mode={mode} level={level} attempt={state.status.attempt} onRetry={onRetry} />
    );
  } else if (state.status.level !== level) {
    // La app y el servidor no coinciden en TU NIVEL (falta sincronizar): aquí no se empieza nada.
    if (!isMock) return null;
    content = <p className={styles.note}>{t('prep.otherLevel', { level: state.status.level })}</p>;
  } else if (isMock) {
    if (state.status.detail === 'c2') return null;
    content = (
      <MockOffer level={level} status={state.status} onStart={() => onStart(state.status)} />
    );
  } else {
    const { blocked, detail } = state.status;
    if (blocked === 'not_eligible' && detail !== 'sin_simulacro') return null;
    content = (
      <ExamOffer level={level} status={state.status} onStart={() => onStart(state.status)} />
    );
  }
  const title = t(isMock ? 'prep.mock' : 'exam.gate', { level });
  return (
    <section className={styles.card} data-testid={`prep-${mode}`} aria-label={title}>
      <h2 className={styles.cardTitle}>{title}</h2>
      {content}
    </section>
  );
}

/** Un intento en curso (de cualquier nivel): seguirlo, o esperar su nota. */
function InProgress({
  mode,
  level,
  attempt,
  onRetry,
}: {
  mode: ExamMode;
  level: Level;
  attempt: NonNullable<ExamStatus['attempt']>;
  onRetry: () => void;
}) {
  const navigate = useNavigate();
  if (attempt.status !== 'abierto') {
    return (
      <>
        <p className={styles.note} role="status">
          {tm(mode, 'exam.gate.grading')}
        </p>
        <button type="button" className={exam.ghost} onClick={onRetry}>
          {t('exam.retry')}
        </button>
      </>
    );
  }
  const other = attempt.level !== level;
  return (
    <>
      {mode === 'examen' && <p className={styles.note}>{t('exam.gate.open')}</p>}
      <button
        type="button"
        className={exam.primary}
        onClick={() => navigate(examPath(mode, attempt.level))}
      >
        {mode === 'examen'
          ? t('exam.gate.continue')
          : t(other ? 'prep.mock.continueOf' : 'prep.mock.continue', { level: attempt.level })}
      </button>
    </>
  );
}

function MockOffer({
  level,
  status,
  onStart,
}: {
  level: Level;
  status: ExamStatus;
  onStart: () => void;
}) {
  const navigate = useNavigate();
  const timeZone = useProgress((s) => s.progress.settings.timeZone);
  const { result, blocked } = status;
  const left = mocksLeft(status);
  const time = status.reopensAt ? formatTime(status.reopensAt, timeZone) : null;
  return (
    <>
      {status.mocks?.passed && (
        <p className={styles.note} data-testid="prep-passed">
          {t('prep.mock.passed', { level })}
        </p>
      )}
      {mockVoided(status) && (
        <p className={styles.note} role="status">
          {t('mock.voided')}
        </p>
      )}
      {status.canStart && status.annulled && (
        <p className={styles.note} role="status">
          {tm('simulacro', 'exam.gate.annulled', { level: status.annulled.level })}
        </p>
      )}
      {status.canStart ? (
        <>
          <button type="button" className={exam.primary} onClick={onStart}>
            {t('prep.mock.start')}
          </button>
          {left !== null && (
            <p className={styles.note} data-testid="prep-left">
              {left === 1 ? t('mock.left.one') : t('mock.left', { n: left })}
            </p>
          )}
        </>
      ) : blocked === 'attempt_used' ? (
        <p className={styles.note} role="status">
          {t('prep.mock.used')} {time && t('exam.tomorrow', { time })}
        </p>
      ) : (
        <p className={styles.note}>{t('prep.mock.notReady', { level })}</p>
      )}
      {result && (
        <button
          type="button"
          className={exam.ghost}
          onClick={() => navigate(examPath('simulacro', result.level))}
        >
          {result.level === level
            ? t('exam.gate.result')
            : t('exam.gate.resultOf', { level: result.level })}
        </button>
      )}
    </>
  );
}

function ExamOffer({
  level,
  status,
  onStart,
}: {
  level: Level;
  status: ExamStatus;
  onStart: () => void;
}) {
  const timeZone = useProgress((s) => s.progress.settings.timeZone);
  const time = status.reopensAt ? formatTime(status.reopensAt, timeZone) : null;
  if (status.canStart) {
    return (
      <>
        <p className={styles.note}>{t('exam.gate.hint')}</p>
        <button type="button" className={exam.primary} onClick={onStart}>
          {t('mock.present')}
        </button>
        {status.annulled && (
          <p className={styles.note} role="status">
            {t('exam.gate.annulled', { level: status.annulled.level })}
          </p>
        )}
      </>
    );
  }
  return (
    <p className={styles.note} role="status">
      {status.blocked === 'attempt_used'
        ? time
          ? t('exam.tomorrow', { time })
          : t('exam.gate.used')
        : t('prep.exam.needMock', { level })}
    </p>
  );
}
