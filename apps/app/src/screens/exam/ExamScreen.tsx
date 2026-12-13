import { LEVELS, type Level } from '@linguapop/content';
import { ExamError, type ExamQuestion, type ExamStatus } from '@linguapop/domain';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { useCurriculumFlag, useOnline, useServices } from '../../composition/context';
import { t } from '../../i18n';
import styles from './Exam.module.css';
import { skillName } from './ExamGate';

type ScreenState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'leave' }
  | { kind: 'ready'; status: ExamStatus };

const isLevel = (x: string | undefined): x is Level =>
  (LEVELS as readonly string[]).includes(x ?? '');

/**
 * Examen de nivel a pantalla completa (`/mundo/:level/examen`), sin barras, vidas, chip ni emojis (AD-51). Todo
 * sale de `estado` (AD-38): con un intento abierto muestra una pregunta por pantalla; con el resultado de hoy,
 * el resultado mínimo (aprobado o no). «Volver al mapa» pide una sincronización para traer el nivel aprobado.
 */
export function ExamScreen() {
  const param = useParams().level;
  const enabled = useCurriculumFlag();
  const { composition } = useServices();
  const online = useOnline();
  const [state, setState] = useState<ScreenState>({ kind: 'loading' });

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'ready', status: await composition.exam.status() });
    } catch (e) {
      const reason = e instanceof ExamError ? e.reason : 'unavailable';
      setState(
        reason === 'flag-off' || reason === 'signed-out' ? { kind: 'leave' } : { kind: 'error' },
      );
    }
  }, [composition]);

  useEffect(() => {
    if (online) void load();
  }, [online, load]);

  if (!isLevel(param) || !enabled || state.kind === 'leave')
    return <Navigate to="/aprender" replace />;
  const level = param;
  const world = `/mundo/${level}`;

  if (!online) {
    return (
      <Shell exitTo={world}>
        <p className={styles.notice} role="status">
          {t('exam.offline')}
        </p>
      </Shell>
    );
  }
  if (state.kind === 'loading') {
    return (
      <Shell exitTo={world}>
        <p className={styles.notice} role="status">
          {t('exam.loading')}
        </p>
      </Shell>
    );
  }
  if (state.kind === 'error') {
    return (
      <Shell exitTo={world}>
        <p className={styles.notice} role="status">
          {t('exam.gate.error')}
        </p>
        <button type="button" className={styles.ghost} onClick={() => void load()}>
          {t('exam.retry')}
        </button>
      </Shell>
    );
  }

  const { status } = state;
  if (status.attempt?.status === 'abierto' && status.attempt.questions.length > 0) {
    return (
      <Quiz
        key={status.attempt.id}
        status={status}
        exitTo={world}
        onSubmitted={(next) => setState({ kind: 'ready', status: next })}
      />
    );
  }
  if (status.result) return <Result result={status.result} />;
  if (status.attempt) {
    // Enviado o calificándose: otra lectura de `estado` lo termina de calificar.
    return (
      <Shell exitTo={world}>
        <p className={styles.notice} role="status">
          {t('exam.loading')}
        </p>
        <button type="button" className={styles.ghost} onClick={() => void load()}>
          {t('exam.retry')}
        </button>
      </Shell>
    );
  }
  return <Navigate to={world} replace />;
}

function Shell({ exitTo, children }: { exitTo: string; children: ReactNode }) {
  const navigate = useNavigate();
  return (
    <div className={styles.screen} data-testid="exam-screen">
      <div className={styles.header}>
        <button
          type="button"
          className={styles.close}
          aria-label={t('exam.exit')}
          onClick={() => navigate(exitTo, { replace: true })}
        >
          ✕
        </button>
      </div>
      <div className={styles.body}>{children}</div>
    </div>
  );
}

function Quiz({
  status,
  exitTo,
  onSubmitted,
}: {
  status: ExamStatus;
  exitTo: string;
  onSubmitted: (next: ExamStatus) => void;
}) {
  const { composition } = useServices();
  const attempt = status.attempt!;
  const questions = attempt.questions;
  const [answers, setAnswers] = useState<(number | null)[]>(() => questions.map((q) => q.answer));
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      answers.findIndex((a) => a === null),
    ),
  );
  const [saveError, setSaveError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(false);
  const q = questions[index]!;
  const last = index === questions.length - 1;

  // Las respuestas se guardan de una en una, en orden; enviar espera a que terminen todas.
  const saves = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(new Map<number, number>());
  const saved = useRef<(number | null)[]>(questions.map((x) => x.answer));

  const choose = (question: ExamQuestion, i: number, choice: number) => {
    const seq = (latest.current.get(i) ?? 0) + 1;
    latest.current.set(i, seq);
    setAnswers((a) => a.map((x, k) => (k === i ? choice : x)));
    setSaveError(false);
    saves.current = saves.current.then(async () => {
      try {
        await composition.exam.answer(attempt.id, question.slot, choice);
        saved.current[i] = choice;
      } catch {
        // Solo se deshace si nadie eligió otra cosa después en esa pregunta.
        if (latest.current.get(i) !== seq) return;
        const back = saved.current[i] ?? null;
        setAnswers((a) => a.map((x, k) => (k === i ? back : x)));
        setSaveError(true);
      }
    });
  };

  const submit = async () => {
    setSubmitting(true);
    setSubmitError(false);
    try {
      await saves.current;
      onSubmitted(await composition.exam.submit(attempt.id));
    } catch {
      setSubmitError(true);
      setSubmitting(false);
    }
  };

  const sections = status.sections.filter((s) => s.count > 0);
  const sectionIndex = Math.max(
    0,
    sections.findIndex((s) => s.skill === q.skill),
  );
  const ofSkill = questions.filter((x) => x.skill === q.skill);

  return (
    <Shell exitTo={exitTo}>
      <p className={styles.progress} data-testid="exam-progress">
        {t('exam.section', {
          i: sectionIndex + 1,
          n: Math.max(1, sections.length),
          skill: skillName(q.skill),
          x: ofSkill.indexOf(q) + 1,
          y: ofSkill.length,
        })}
      </p>
      {q.passage && <p className={styles.passage}>{q.passage}</p>}
      <h1 className={styles.question}>{q.question}</h1>
      <div className={styles.choices} role="radiogroup" aria-label={t('exam.options')}>
        {q.options.map((text, choice) => (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={answers[index] === choice}
            className={`${styles.choice} ${answers[index] === choice ? styles.chosen : ''}`}
            onClick={() => choose(q, index, choice)}
          >
            {text}
          </button>
        ))}
      </div>
      {saveError && (
        <p className={styles.error} role="alert">
          {t('exam.saveError')}
        </p>
      )}
      {submitError && (
        <p className={styles.error} role="alert">
          {t('exam.submitError')}
        </p>
      )}
      <div className={styles.nav}>
        <button
          type="button"
          className={styles.ghost}
          disabled={index === 0}
          onClick={() => setIndex(index - 1)}
        >
          {t('exam.prev')}
        </button>
        {last ? (
          <button
            type="button"
            className={styles.primary}
            disabled={submitting}
            onClick={() => void submit()}
          >
            {submitting ? t('exam.submitting') : t('exam.submit')}
          </button>
        ) : (
          <button type="button" className={styles.primary} onClick={() => setIndex(index + 1)}>
            {t('exam.next')}
          </button>
        )}
      </div>
    </Shell>
  );
}

function Result({ result }: { result: NonNullable<ExamStatus['result']> }) {
  const { requestSync } = useServices();
  const navigate = useNavigate();
  const toMap = () => {
    requestSync();
    navigate('/aprender', { replace: true });
  };
  return (
    <div className={styles.screen} data-testid="exam-result">
      <div className={`${styles.body} ${styles.center}`}>
        <h1 className={styles.verdict} role="status">
          {result.passed ? t('exam.passed') : t('exam.failed')}
        </h1>
        <p className={styles.notice}>
          {result.passed
            ? t('exam.passed.line', { level: result.level })
            : t('exam.failed.line', { level: result.level })}
        </p>
        <button type="button" className={styles.primary} onClick={toMap}>
          {t('exam.toMap')}
        </button>
      </div>
    </div>
  );
}
