import { LEVELS, type Level } from '@linguapop/content';
import { ExamError, type ExamQuestion, type ExamStatus } from '@linguapop/domain';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { useCurriculumFlag, useOnline, useServices } from '../../composition/context';
import { t } from '../../i18n';
import styles from './Exam.module.css';
import { ExamResult } from './ExamResult';
import { skillName } from './ExamGate';

type ScreenState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'leave' }
  /** `celebrate`: se llega recién enviado (la fiesta del aprobado suena una sola vez y no al volver a abrir). */
  | { kind: 'ready'; status: ExamStatus; celebrate?: boolean };

const isLevel = (x: string | undefined): x is Level =>
  (LEVELS as readonly string[]).includes(x ?? '');

/**
 * Examen de nivel a pantalla completa (`/mundo/:level/examen`), sin barras, vidas, chip ni emojis (AD-51). Todo
 * sale de `estado` (AD-38): con un intento abierto muestra una pregunta (de lectura o de escucha, que se oye y se
 * repite una vez, sin subtítulos) o tarea de escritura por pantalla; con el
 * resultado de hoy, «¡APROBASTE!» o «Esta vez no» (`ExamResult`); con la escritura pendiente de la IA, un aviso y la
 * vuelta al mapa. Salir del resultado pide una sincronización para traer el nivel aprobado.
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
  if (status.attempt?.status === 'pendiente_ia') return <PendingAi />;
  if (status.attempt?.status === 'abierto' && status.attempt.questions.length > 0) {
    return (
      <Quiz
        key={status.attempt.id}
        status={status}
        exitTo={world}
        onSubmitted={(next) => setState({ kind: 'ready', status: next, celebrate: true })}
        onStale={() => void load()}
      />
    );
  }
  if (status.result) {
    return (
      <ExamResult status={{ ...status, result: status.result }} celebrate={!!state.celebrate} />
    );
  }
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

function Shell({
  exitTo,
  beforeExit,
  children,
}: {
  exitTo: string;
  /** Se espera antes de salir (el examen guarda el texto de la tarea en pantalla). */
  beforeExit?: () => Promise<void>;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const exit = async () => {
    await beforeExit?.().catch(() => undefined);
    navigate(exitTo, { replace: true });
  };
  return (
    <div className={styles.screen} data-testid="exam-screen">
      <div className={styles.header}>
        <button
          type="button"
          className={styles.close}
          aria-label={t('exam.exit')}
          onClick={() => void exit()}
        >
          ✕
        </button>
      </div>
      <div className={styles.body}>{children}</div>
    </div>
  );
}

/** Palabras de un texto (para el contador de la escritura). */
const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Largo máximo de una respuesta escrita (el servidor lo vuelve a comprobar). */
const MAX_TEXT = 1000;

function Quiz({
  status,
  exitTo,
  onSubmitted,
  onStale,
}: {
  status: ExamStatus;
  exitTo: string;
  onSubmitted: (next: ExamStatus) => void;
  /**
   * El intento ya no está como se ve (cerrado, vencido o enviado en otra pestaña) o la sesión o el interruptor
   * cambiaron: vuelve a leer `estado`, que muestra el resultado o sale.
   */
  onStale: () => void;
}) {
  const { composition } = useServices();
  const attempt = status.attempt!;
  const questions = attempt.questions;
  const [answers, setAnswers] = useState<(number | null)[]>(() => questions.map((q) => q.answer));
  // Escritura: el texto de cada tarea, restaurado desde `estado`.
  const [texts, setTexts] = useState<string[]>(() => questions.map((q) => q.text ?? ''));
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      questions.findIndex((q) => (q.skill === 'write' ? !q.text?.trim() : q.answer === null)),
    ),
  );
  const [saveError, setSaveError] = useState(false);
  // Escucha: reproducciones contadas por el servidor (restauradas desde `estado`), la pregunta cuyo audio se pide o
  // suena, el error de la pantalla y los slots cuyo último intento falló (el siguiente se pide como reintento).
  const [plays, setPlays] = useState<number[]>(() => questions.map((x) => x.plays ?? 0));
  const [listening, setListening] = useState<number | null>(null);
  const [listenError, setListenError] = useState<'network' | 'play' | null>(null);
  const [retrySlots, setRetrySlots] = useState<ReadonlySet<number>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(false);
  const q = questions[index]!;
  const last = index === questions.length - 1;

  // Las respuestas se guardan de una en una, en orden; enviar espera a que terminen todas.
  const saves = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(new Map<number, number>());
  const saved = useRef<(number | null)[]>(questions.map((x) => x.answer));
  const savedTexts = useRef<string[]>(questions.map((x) => x.text ?? ''));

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

  /** Guarda el texto de la tarea `i` si cambió desde lo último guardado (al cambiar de pregunta y al enviar). */
  const saveText = (i: number) => {
    const question = questions[i]!;
    if (question.skill !== 'write') return;
    const text = texts[i] ?? '';
    if (text === savedTexts.current[i]) return;
    saves.current = saves.current.then(async () => {
      try {
        await composition.exam.answerText(attempt.id, question.slot, text);
        savedTexts.current[i] = text;
      } catch {
        // El texto queda en pantalla para reintentar: no se pierde lo escrito.
        setSaveError(true);
      }
    });
  };

  const go = (next: number) => {
    saveText(index);
    setListenError(null);
    setIndex(next);
  };

  // El audio se corta al cambiar de pregunta y al salir del examen.
  const player = composition.examAudio;
  useEffect(() => () => player.stop(), [index, player]);
  const shown = useRef(index);
  useEffect(() => {
    shown.current = index;
  }, [index]);
  const inFlight = useRef(false);

  const markRetry = (slot: number, on: boolean) =>
    setRetrySlots((all) => {
      const next = new Set(all);
      if (on) next.add(slot);
      else next.delete(slot);
      return next;
    });

  /**
   * Toca «Escuchar»: el audio se prepara en el mismo toque, el servidor cuenta la reproducción y firma la URL, y
   * entonces suena. Sin respuesta o si no suena, el siguiente toque es un reintento (dentro de 30 s no cuenta).
   */
  const listen = async (question: ExamQuestion, i: number) => {
    if (inFlight.current) return;
    inFlight.current = true;
    player.unlock();
    setListening(i);
    setListenError(null);
    let url: string;
    try {
      const r = await composition.exam.listen(
        attempt.id,
        question.slot,
        retrySlots.has(question.slot),
      );
      setPlays((all) => all.map((x, k) => (k === i ? r.plays : x)));
      url = r.url;
    } catch (e) {
      const reason = e instanceof ExamError ? e.reason : 'unavailable';
      inFlight.current = false;
      setListening(null);
      if (reason === 'invalid' && e instanceof ExamError && e.detail === 'listen_used') {
        setPlays((all) => all.map((x, k) => (k === i ? 2 : x)));
        markRetry(question.slot, false);
      } else if (reason === 'network' || reason === 'unavailable') {
        markRetry(question.slot, true);
        setListenError(reason === 'network' ? 'network' : 'play');
      } else {
        onStale();
      }
      return;
    }
    // Ya cambió de pregunta: no suena aquí; volver a esta pide un reintento.
    if (shown.current !== i) {
      markRetry(question.slot, true);
      inFlight.current = false;
      setListening(null);
      return;
    }
    try {
      // Solo cuenta como oído si terminó; cortado (cambio de pregunta, salir) queda para reintentar.
      markRetry(question.slot, (await player.play(url, 1)) !== 'ended');
    } catch {
      markRetry(question.slot, true);
      setListenError('play');
    }
    inFlight.current = false;
    setListening(null);
  };

  const submit = async () => {
    setSubmitting(true);
    setSubmitError(false);
    setSaveError(false);
    // Todas las tareas con texto sin guardar (también una que falló antes), no solo la de esta pantalla.
    questions.forEach((_, i) => saveText(i));
    try {
      await saves.current;
      // Con un texto sin guardar no se envía: el servidor calificaría otra cosa.
      if (questions.some((x, i) => x.skill === 'write' && texts[i] !== savedTexts.current[i])) {
        throw new Error('texto sin guardar');
      }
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
  const text = texts[index] ?? '';
  const heard = plays[index] ?? 0;
  const canRetry = retrySlots.has(q.slot);
  const listenUsed = heard >= 2 && !canRetry;

  return (
    <Shell
      exitTo={exitTo}
      beforeExit={() => {
        saveText(index);
        return saves.current;
      }}
    >
      <p className={styles.progress} data-testid="exam-progress">
        {t(q.skill === 'write' ? 'exam.section.task' : 'exam.section', {
          i: sectionIndex + 1,
          n: Math.max(1, sections.length),
          skill: skillName(q.skill),
          x: ofSkill.indexOf(q) + 1,
          y: ofSkill.length,
        })}
      </p>
      {q.passage && <p className={styles.passage}>{q.passage}</p>}
      {q.skill === 'listen' && (
        <div className={styles.listen} data-testid="exam-listen">
          <button
            type="button"
            className={styles.primary}
            disabled={listening !== null || listenUsed}
            aria-busy={listening === index}
            onClick={() => void listen(q, index)}
          >
            {t(
              listenUsed
                ? 'exam.listen.used'
                : heard === 1 && !canRetry
                  ? 'exam.listen.repeat'
                  : 'exam.listen.play',
            )}
          </button>
          {listenError && (
            <p className={styles.error} role="alert">
              {t(listenError === 'network' ? 'exam.offline' : 'exam.listen.error')}
            </p>
          )}
        </div>
      )}
      <h1 className={styles.question}>{q.question}</h1>
      {q.skill === 'write' ? (
        <div className={styles.writing}>
          {/* Textarea propia: Enter hace un salto de línea, nunca envía (a diferencia de las lecciones). */}
          <textarea
            className={styles.text}
            value={text}
            maxLength={MAX_TEXT}
            placeholder={t('exam.write.placeholder')}
            aria-label={t('exam.write.label')}
            autoComplete="off"
            autoCapitalize="sentences"
            spellCheck={false}
            onChange={(e) => {
              const value = e.target.value;
              setTexts((all) => all.map((x, k) => (k === index ? value : x)));
              setSaveError(false);
            }}
          />
          <p className={styles.counter} data-testid="exam-words" aria-live="polite">
            {t('exam.write.words', { n: wordCount(text) })}
          </p>
        </div>
      ) : (
        <div className={styles.choices} role="radiogroup" aria-label={t('exam.options')}>
          {q.options.map((option, choice) => (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={answers[index] === choice}
              className={`${styles.choice} ${answers[index] === choice ? styles.chosen : ''}`}
              onClick={() => choose(q, index, choice)}
            >
              {option}
            </button>
          ))}
        </div>
      )}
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
          onClick={() => go(index - 1)}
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
          <button type="button" className={styles.primary} onClick={() => go(index + 1)}>
            {t('exam.next')}
          </button>
        )}
      </div>
    </Shell>
  );
}

/** La IA no pudo calificar la escritura: el intento queda pendiente y se califica en otra visita (AD-45). */
function PendingAi() {
  const navigate = useNavigate();
  return (
    <div className={styles.screen} data-testid="exam-pending">
      <div className={`${styles.body} ${styles.center}`}>
        <p className={styles.notice} role="status">
          {t('exam.pendingAi')}
        </p>
        <button
          type="button"
          className={styles.primary}
          onClick={() => navigate('/aprender', { replace: true })}
        >
          {t('exam.toMap')}
        </button>
      </div>
    </div>
  );
}
