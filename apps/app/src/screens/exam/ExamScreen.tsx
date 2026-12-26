import { LEVELS, type Level } from '@linguapop/content';
import {
  ExamError,
  currentLevel,
  type ExamMode,
  type ExamQuestion,
  type ExamSection,
  type ExamStatus,
} from '@linguapop/domain';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import type { MicProblem } from '../../composition/adapters/mic-recorder';
import { useCurriculumFlag, useOnline, useProgress, useServices } from '../../composition/context';
import { t } from '../../i18n';
import { Modal } from '../../ui/Modal';
import styles from './Exam.module.css';
import { ExamResult } from './ExamResult';
import { clock } from './formato';
import { isTaskSkill, prepPath, skillName, tm } from './modo';
import { useExamVoice, type SlotVoice } from './useExamVoice';

type ScreenState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'leave' }
  /** Función del servidor anterior a los simulacros: se sale a la preparación. */
  | { kind: 'not-ready' }
  /** `celebrate`: se llega recién enviado (la fiesta del aprobado suena una sola vez y no al volver a abrir). */
  | { kind: 'ready'; status: ExamStatus; celebrate?: boolean };

const isLevel = (x: string | undefined): x is Level =>
  (LEVELS as readonly string[]).includes(x ?? '');

/** Cada cuánto se guarda sola la escritura mientras se escribe. */
export const AUTOSAVE_MS = 3_000;
/** Con el tiempo cumplido, lo que se espera lo que va en camino: la gracia del servidor (más larga para la voz). */
const SAVE_GRACE_MS = 30_000;
const VOICE_GRACE_MS = 120_000;
/** Lo que se espera el envío: el servidor califica en la misma petición. */
const SUBMIT_WAIT_MS = 150_000;
/** Desde cuántos segundos se avisa que queda poco. */
const LAST_SECONDS = 60;

/** El intento abierto con su sección abierta: hay preguntas que mostrar. */
const isOpen = (status: ExamStatus) =>
  status.attempt?.status === 'abierto' &&
  status.attempt.section?.open === true &&
  status.attempt.questions.length > 0;

/** El intento abierto con la sección ya cerrada, armado aquí cuando el servidor no contesta. */
function closedLocally(status: ExamStatus): ExamStatus {
  const { attempt } = status;
  if (!attempt?.section) return status;
  return {
    ...status,
    attempt: {
      ...attempt,
      questions: [],
      section: { ...attempt.section, open: false, remainingS: 0 },
    },
  };
}

/**
 * El estado releído con preguntas en pantalla. Si esa misma sección ya se cerró en el servidor, se queda lo que hay con
 * 0 segundos: `Quiz` guarda lo que falte y pasa, en vez de desaparecer con lo escrito.
 */
function reread(now: ExamStatus, next: ExamStatus): ExamStatus {
  const mine = now.attempt;
  const theirs = next.attempt;
  const closed =
    isOpen(now) &&
    theirs?.status === 'abierto' &&
    theirs.id === mine?.id &&
    theirs.section?.skill === mine.section?.skill &&
    theirs.section?.open === false;
  if (!closed) return next;
  return { ...now, attempt: { ...mine!, section: { ...mine!.section!, remainingS: 0 } } };
}

/** Espera a lo sumo `ms`; `null` si no alcanzó. */
function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Examen de nivel a pantalla completa (`/mundo/:level/examen`), sin barras, vidas, chip ni emojis (AD-51). Todo
 * sale de `estado` (AD-38), en este orden: con una sección abierta muestra una pregunta (de lectura o de escucha, que se
 * oye y se repite una vez, sin subtítulos) o tarea (de escritura, o de habla, que se graba) por pantalla, con el tiempo
 * que queda; entre secciones, la que sigue y «Empezar sección»; cerrado sin nota, «Estamos calificando»; y con el
 * resultado de hoy, «¡APROBASTE!» o «Esta vez no» (`ExamResult`). Un resultado nunca tapa un intento en curso. Al volver
 * al frente o recuperar la red se relee `estado` sin quitar las preguntas. Salir del resultado pide una sincronización
 * para traer el nivel aprobado.
 *
 * El simulacro (`/mundo/:level/simulacro`, `mode`) es la misma pantalla con sus textos y su resultado: de él se sale
 * siempre a la preparación de TU NIVEL, aunque el intento sea de otro.
 */
export function ExamScreen({ mode = 'examen' }: { mode?: ExamMode }) {
  const param = useParams().level;
  const enabled = useCurriculumFlag();
  const { composition } = useServices();
  const online = useOnline();
  const mine = useProgress((s) => currentLevel(s.progress));
  const [state, setState] = useState<ScreenState>({ kind: 'loading' });
  // Cada cambio de pantalla sube la cuenta: una lectura que empezó antes ya no la pisa.
  const epoch = useRef(0);
  const commit = useCallback((next: ScreenState) => {
    epoch.current += 1;
    setState(next);
  }, []);

  const load = useCallback(async () => {
    commit({ kind: 'loading' });
    const mine = epoch.current;
    let next: ScreenState;
    try {
      // Con el botón atrás la grabación sigue subiendo: sin esperarla, su tarea saldría sin ella.
      await composition.exam.voiceSettled();
      let status = await composition.exam.status(mode);
      const { attempt } = status;
      // La última sección ya se cerró y el envío no llegó: se envía ahora.
      if (attempt?.status === 'abierto' && attempt.section?.open === false && !attempt.section.next)
        status = await composition.exam.submit(attempt.id, mode).catch(() => status);
      next = { kind: 'ready', status };
    } catch (e) {
      const reason = e instanceof ExamError ? e.reason : 'unavailable';
      next =
        reason === 'flag-off' || reason === 'signed-out'
          ? { kind: 'leave' }
          : { kind: mode === 'simulacro' && reason === 'invalid' ? 'not-ready' : 'error' };
    }
    if (mine === epoch.current) commit(next);
  }, [composition, commit, mode]);

  /** Relee `estado` sin quitar la pantalla; si no se puede, se queda como está. */
  const refresh = useCallback(async () => {
    const mine = epoch.current;
    let status: ExamStatus;
    try {
      status = await composition.exam.status(mode);
    } catch (e) {
      const reason = e instanceof ExamError ? e.reason : 'unavailable';
      if (mine === epoch.current && (reason === 'flag-off' || reason === 'signed-out'))
        commit({ kind: 'leave' });
      return;
    }
    if (mine !== epoch.current) return;
    epoch.current += 1;
    setState((now) =>
      now.kind === 'ready' ? { kind: 'ready', status: reread(now.status, status) } : now,
    );
  }, [composition, commit, mode]);

  // Con las preguntas en pantalla, perder la conexión no las quita ni las recarga al volver: se perdería el texto o
  // la grabación que aún no subió. Solo se ajusta el tiempo.
  const quizOpen = state.kind === 'ready' && isOpen(state.status);
  const inAttempt = state.kind === 'ready' && state.status.attempt !== null;
  const showing = useRef({ quizOpen, inAttempt });
  useEffect(() => {
    showing.current = { quizOpen, inAttempt };
  }, [quizOpen, inAttempt]);
  useEffect(() => {
    if (online) void (showing.current.quizOpen ? refresh() : load());
  }, [online, load, refresh]);
  // En segundo plano el reloj del aparato puede detenerse: al volver manda el del servidor.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && showing.current.inAttempt) void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  if (!isLevel(param) || !enabled || state.kind === 'leave')
    return <Navigate to="/aprender" replace />;
  const exitTo = mode === 'simulacro' ? prepPath(mine) : `/mundo/${param}`;
  if (state.kind === 'not-ready') return <Navigate to={exitTo} replace />;

  if (!online && !quizOpen) {
    return (
      <Shell mode={mode} exitTo={exitTo}>
        <p className={styles.notice} role="status">
          {t('exam.offline')}
        </p>
      </Shell>
    );
  }
  if (state.kind === 'loading') {
    return (
      <Shell mode={mode} exitTo={exitTo}>
        <p className={styles.notice} role="status">
          {t('exam.loading')}
        </p>
      </Shell>
    );
  }
  const failed = (
    <Shell mode={mode} exitTo={exitTo}>
      <p className={styles.notice} role="status">
        {tm(mode, 'exam.gate.error')}
      </p>
      <button type="button" className={styles.ghost} onClick={() => void load()}>
        {t('exam.retry')}
      </button>
    </Shell>
  );
  if (state.kind === 'error') return failed;

  const { status } = state;
  const { attempt } = status;
  if (attempt?.status === 'abierto') {
    const { section } = attempt;
    if (section && isOpen(status)) {
      return (
        <Quiz
          // Cada sección trae sus preguntas: sin ella en la clave, las respuestas quedarían desalineadas.
          key={`${attempt.id}:${section.skill}`}
          status={status}
          section={section}
          mode={mode}
          exitTo={exitTo}
          online={online}
          onFinished={(next) =>
            commit({
              kind: 'ready',
              status: next ?? closedLocally(status),
              celebrate: next?.attempt === null,
            })
          }
          onStale={() => void refresh()}
        />
      );
    }
    if (section && !section.open && section.next) {
      return (
        <SectionBreak
          key={`${attempt.id}:${section.next.skill}`}
          status={status}
          next={section.next}
          mode={mode}
          exitTo={exitTo}
          onStarted={(next) => commit({ kind: 'ready', status: next })}
          onStale={() => void refresh()}
        />
      );
    }
    // Función anterior a las secciones: sin saber qué sección toca no se ofrece seguir ni enviar.
    if (!section || section.open) return failed;
  }
  if (attempt) return <Grading mode={mode} exitTo={exitTo} onRetry={() => void load()} />;
  if (status.result) {
    return (
      <ExamResult
        mode={mode}
        exitTo={exitTo}
        status={{ ...status, result: status.result }}
        celebrate={!!state.celebrate}
      />
    );
  }
  return <Navigate to={exitTo} replace />;
}

function Shell({
  mode,
  exitTo,
  beforeExit,
  children,
}: {
  mode: ExamMode;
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
          aria-label={tm(mode, 'exam.exit')}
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

/** Lo que dura como máximo una grabación, en segundos (la corta la grabadora). */
const MAX_VOICE_SECONDS = 60;

/** ¿Falta responder esta pregunta? (dónde se retoma al abrir) */
function unanswered(q: ExamQuestion): boolean {
  if (q.skill === 'write') return !q.text?.trim();
  if (q.skill === 'speak') return !q.takes;
  return q.answer === null;
}

/**
 * Segundos que le quedan a la sección: cuenta hacia atrás desde los que mandó el servidor con un reloj que no depende de
 * la hora del teléfono. Vuelve a empezar con cada lectura de `estado`.
 */
function useCountdown(section: ExamSection): number {
  const [left, setLeft] = useState(section.remainingS);
  useEffect(() => {
    const from = performance.now();
    const tick = () => {
      const spent = Math.floor((performance.now() - from) / 1000);
      setLeft(Math.max(0, section.remainingS - spent));
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [section]);
  return left;
}

/** Largo máximo de una respuesta escrita (el servidor lo vuelve a comprobar). */
const MAX_TEXT = 1000;

/** Las preguntas de la sección abierta, con el tiempo que queda. Se monta de nuevo en cada sección. */
function Quiz({
  mode,
  status,
  section,
  exitTo,
  online,
  onFinished,
  onStale,
}: {
  mode: ExamMode;
  status: ExamStatus;
  section: ExamSection;
  exitTo: string;
  online: boolean;
  /** La sección terminó (o el examen se envió); `null` si se cumplió el plazo y el servidor no contestó. */
  onFinished: (next: ExamStatus | null) => void;
  /**
   * La sección ya no está como se ve (terminada o enviada en otra pestaña, vencida) o la sesión o el interruptor
   * cambiaron: vuelve a leer `estado`.
   */
  onStale: () => void;
}) {
  const { composition } = useServices();
  const attempt = status.attempt!;
  const questions = attempt.questions;
  const lastSection = section.next === null;
  const [answers, setAnswers] = useState<(number | null)[]>(() => questions.map((q) => q.answer));
  // Escritura: el texto de cada tarea, restaurado desde `estado`. La referencia la leen el autoguardado y el cierre.
  const [texts, setTexts] = useState<string[]>(() => questions.map((q) => q.text ?? ''));
  const written = useRef(texts);
  const [index, setIndex] = useState(() => Math.max(0, questions.findIndex(unanswered)));
  const [saveError, setSaveError] = useState(false);
  // Escucha: reproducciones contadas por el servidor (restauradas desde `estado`), la pregunta cuyo audio se pide o
  // suena, el error de la pantalla y los slots cuyo último intento falló (el siguiente se pide como reintento).
  const [plays, setPlays] = useState<number[]>(() => questions.map((x) => x.plays ?? 0));
  const [listening, setListening] = useState<number | null>(null);
  const [listenError, setListenError] = useState<'network' | 'play' | null>(null);
  const [retrySlots, setRetrySlots] = useState<ReadonlySet<number>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(false);
  // Terminar con preguntas sin responder pide confirmar: una sección terminada no se vuelve a abrir.
  const [confirming, setConfirming] = useState(false);
  // Se cumplió el plazo: la pantalla se cierra sola y nada más cambia lo respondido.
  const [timeUp, setTimeUp] = useState(false);
  const over = useRef(false);
  // «Terminar sección» o «Enviar» ya está en el servidor: vale su respuesta aunque el plazo se cumpla mientras tanto.
  const closing = useRef(false);
  const leaving = useRef(false);
  const mounted = useRef(true);
  const stale = () => {
    if (!over.current) onStale();
  };
  // Habla: grabar y subir; `lost`, las tareas cuya grabación no llegó y hay que confirmar antes de enviar.
  const voice = useExamVoice(attempt.id, questions, stale);
  const [lost, setLost] = useState<number[]>([]);
  const [exiting, setExiting] = useState(false);
  const left = useCountdown(section);
  const busy = submitting || exiting || timeUp;
  const q = questions[index]!;
  const last = index === questions.length - 1;

  // Las respuestas se guardan de una en una, en orden; terminar espera a que terminen todas.
  const saves = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(new Map<number, number>());
  const saved = useRef<(number | null)[]>(questions.map((x) => x.answer));
  const failedChoices = useRef(0);
  // Lo último guardado y lo último puesto en la cola de cada texto: así no se guarda dos veces lo mismo.
  const savedTexts = useRef<string[]>(questions.map((x) => x.text ?? ''));
  const queuedTexts = useRef<string[]>(questions.map((x) => x.text ?? ''));
  const unsaved = () =>
    questions.some((x, i) => x.skill === 'write' && written.current[i] !== savedTexts.current[i]);

  /** Un guardado rechazado porque la sección o el intento ya se cerraron: hay que releer `estado`. */
  const checkClosed = (e: unknown) => {
    if (e instanceof ExamError && (e.detail === 'seccion_cerrada' || e.detail === 'cerrado'))
      stale();
  };

  const choose = (question: ExamQuestion, i: number, choice: number) => {
    const seq = (latest.current.get(i) ?? 0) + 1;
    latest.current.set(i, seq);
    setAnswers((a) => a.map((x, k) => (k === i ? choice : x)));
    setSaveError(false);
    saves.current = saves.current.then(async () => {
      try {
        await composition.exam.answer(attempt.id, question.slot, choice);
        saved.current[i] = choice;
      } catch (e) {
        checkClosed(e);
        // Solo se deshace si nadie eligió otra cosa después en esa pregunta.
        if (latest.current.get(i) !== seq) return;
        failedChoices.current += 1;
        const back = saved.current[i] ?? null;
        setAnswers((a) => a.map((x, k) => (k === i ? back : x)));
        setSaveError(true);
      }
    });
  };

  /** Guarda el texto de la tarea `i` si cambió desde lo último puesto en la cola. */
  const saveText = (i: number) => {
    const question = questions[i]!;
    if (question.skill !== 'write') return;
    const text = written.current[i] ?? '';
    if (text === queuedTexts.current[i]) return;
    queuedTexts.current[i] = text;
    saves.current = saves.current.then(async () => {
      try {
        await composition.exam.answerText(attempt.id, question.slot, text);
        savedTexts.current[i] = text;
        if (!unsaved()) setSaveError(false);
      } catch (e) {
        // El texto queda en pantalla para reintentar: no se pierde lo escrito.
        if (queuedTexts.current[i] === text) queuedTexts.current[i] = savedTexts.current[i]!;
        setSaveError(true);
        checkClosed(e);
      }
    });
  };
  const saveTexts = () => questions.forEach((_, i) => saveText(i));

  // Autoguardado: a lo sumo un guardado cada 3 s mientras se escribe, para no perder el texto si la app se corta.
  const autosave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelAutosave = () => {
    if (autosave.current) clearTimeout(autosave.current);
    autosave.current = null;
  };
  const write = (i: number, value: string) => {
    written.current = written.current.map((x, k) => (k === i ? value : x));
    setTexts(written.current);
    autosave.current ??= setTimeout(() => {
      autosave.current = null;
      saveText(i);
    }, AUTOSAVE_MS);
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelAutosave();
    };
  }, []);
  // Al volver la red se reintenta el texto que no se pudo guardar.
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current && !over.current) saveTexts();
    wasOnline.current = online;
  });

  const go = (next: number) => {
    cancelAutosave();
    saveText(index);
    void voice.stop();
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
        stale();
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

  /** Lo que queda sin responder en esta sección. */
  const missing = questions.filter((x, i) =>
    x.skill === 'write'
      ? !texts[i]?.trim()
      : x.skill === 'speak'
        ? !voice.voices.get(x.slot)?.takes
        : answers[i] === null,
  ).length;

  const closeWaitMs = lastSection ? SUBMIT_WAIT_MS : SAVE_GRACE_MS;
  /** Termina la sección en el servidor; en la última, envía el intento. */
  const close = () =>
    lastSection
      ? composition.exam.submit(attempt.id, mode)
      : composition.exam.closeSection(attempt.id, section.skill, mode);

  /**
   * «Terminar sección» o «Enviar». `sure`: ya aceptó dejar preguntas sin responder; `anyway`: ya aceptó enviar aunque una
   * grabación no haya subido. Si el plazo se cumple antes de pedir el cierre, o el cierre falla, sigue `expire`.
   */
  const finish = async ({ sure = false, anyway = false } = {}) => {
    if (over.current) return;
    if (!lastSection && !sure && missing > 0) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    setSubmitting(true);
    setLost([]);
    setSubmitError(false);
    setSaveError(false);
    cancelAutosave();
    // Todas las tareas con texto sin guardar (también una que falló antes), no solo la de esta pantalla.
    saveTexts();
    const failures = failedChoices.current;
    try {
      await saves.current;
      if (over.current) return;
      // Con una respuesta sin guardar no se termina: el servidor calificaría otra cosa.
      if (unsaved() || failedChoices.current !== failures) throw new Error('respuesta sin guardar');
      const settled = await voice.settle();
      if (over.current) return;
      if (settled.stale) {
        // `onStale` ya vuelve a leer el estado.
        setSubmitting(false);
        return;
      }
      if (settled.lost.length > 0 && !anyway) {
        setLost(settled.lost);
        setSubmitting(false);
        return;
      }
      closing.current = true;
      // Con tope: una petición colgada no puede frenar para siempre el cierre por plazo.
      const next = await within(closeWaitMs, close()).finally(() => (closing.current = false));
      if (!next) throw new Error('sin respuesta');
      // El envío puede tardar (califica): su resultado vale aunque una relectura ya haya quitado las preguntas.
      if (!over.current && (mounted.current || lastSection)) onFinished(next);
    } catch (e) {
      if (over.current) return;
      setSubmitting(false);
      if (e instanceof ExamError && e.reason === 'invalid') stale();
      else setSubmitError(true);
    }
  };

  /**
   * Se cumplió el plazo: guarda una vez lo escrito, detiene y sube lo grabado, y cierra la sección (o envía) sin
   * preguntar nada y aunque algo falle.
   */
  const expire = async () => {
    if (over.current || leaving.current || closing.current) return;
    over.current = true;
    setTimeUp(true);
    setSubmitError(false);
    setConfirming(false);
    setLost([]);
    cancelAutosave();
    player.stop();
    saveTexts();
    await within(
      section.skill === 'speak' ? VOICE_GRACE_MS : SAVE_GRACE_MS,
      Promise.all([saves.current, voice.flush()]),
    );
    if (!mounted.current) return;
    const next = await within(
      closeWaitMs,
      close()
        .catch(() => composition.exam.status(mode))
        .catch(() => null),
    );
    if (!mounted.current && !(lastSection && next)) return;
    const stuck = next && isOpen(next) && next.attempt?.section?.skill === section.skill;
    onFinished(stuck ? null : next);
  };
  useEffect(() => {
    if (left === 0) void expire();
  });

  const sections = status.sections.filter((s) => s.count > 0);
  const sectionIndex = Math.max(
    0,
    sections.findIndex((s) => s.skill === q.skill),
  );
  const ofSkill = questions.filter((x) => x.skill === q.skill);
  const spoken = questions.filter((x) => x.skill === 'speak');
  // La tarea en pantalla ya muestra su propia subida.
  const uploadingElsewhere = [...voice.voices].some(
    ([slot, v]) => slot !== q.slot && v.phase === 'uploading',
  );
  const text = texts[index] ?? '';
  const heard = plays[index] ?? 0;
  const canRetry = retrySlots.has(q.slot);
  const listenUsed = heard >= 2 && !canRetry;

  return (
    <Shell
      mode={mode}
      exitTo={exitTo}
      beforeExit={() => {
        leaving.current = true;
        cancelAutosave();
        // Salir descarta lo que se esté grabando y suelta el micrófono. Lo que ya se está subiendo se espera: al
        // volver a abrir antes de que llegue, la tarea saldría sin grabar y la grabación nueva se perdería.
        voice.discard();
        setExiting(true);
        // Todos: el de otra tarea pudo fallar antes.
        saveTexts();
        return Promise.all([saves.current, voice.uploaded()]).then(() => undefined);
      }}
    >
      {!online && (
        <p className={styles.notice} role="status">
          {t('exam.offline')}
        </p>
      )}
      {exiting && uploadingElsewhere && (
        <p className={styles.notice} role="status">
          {t('exam.speak.uploading')}
        </p>
      )}
      <p
        className={`${styles.clock} ${left <= LAST_SECONDS ? styles.clockLow : ''}`}
        data-testid="exam-clock"
      >
        {t('exam.time', { time: clock(left) })}
      </p>
      {/* Siempre presente para que el lector de pantalla anuncie el cambio. */}
      <p className={styles.gateNote} role="status" data-testid="exam-time-notice">
        {timeUp ? t('exam.time.up') : left <= LAST_SECONDS ? t('exam.time.last') : ''}
      </p>
      <p className={styles.progress} data-testid="exam-progress">
        {t(isTaskSkill(q.skill) ? 'exam.section.task' : 'exam.section', {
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
            disabled={listening !== null || listenUsed || busy}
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
            readOnly={busy}
            onChange={(e) => {
              write(index, e.target.value);
              setSaveError(false);
            }}
          />
          <p className={styles.counter} data-testid="exam-words" aria-live="polite">
            {t('exam.write.words', { n: wordCount(text) })}
          </p>
        </div>
      ) : q.skill === 'speak' ? (
        <SpeakTask
          voice={voice.voices.get(q.slot)!}
          seconds={voice.seconds}
          disabled={busy}
          onRecord={() => void voice.record(q.slot)}
          onStop={() => void voice.stop()}
          onRetry={() => void voice.retry(q.slot)}
        />
      ) : (
        <div className={styles.choices} role="radiogroup" aria-label={t('exam.options')}>
          {q.options.map((option, choice) => (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={answers[index] === choice}
              className={`${styles.choice} ${answers[index] === choice ? styles.chosen : ''}`}
              disabled={busy}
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
          {tm(mode, lastSection ? 'exam.submitError' : 'exam.section.finishError')}
        </p>
      )}
      <div className={styles.nav}>
        <button
          type="button"
          className={styles.ghost}
          disabled={index === 0 || timeUp}
          onClick={() => go(index - 1)}
        >
          {t('exam.prev')}
        </button>
        {last ? (
          <button
            type="button"
            className={styles.primary}
            disabled={busy}
            onClick={() => void finish()}
          >
            {t(
              lastSection
                ? submitting
                  ? 'exam.submitting'
                  : 'exam.submit'
                : submitting
                  ? 'exam.section.finishing'
                  : 'exam.section.finish',
            )}
          </button>
        ) : (
          <button
            type="button"
            className={styles.primary}
            disabled={timeUp}
            onClick={() => go(index + 1)}
          >
            {t('exam.next')}
          </button>
        )}
      </div>
      {confirming && (
        <Modal title={t('exam.section.confirm')} onClose={() => setConfirming(false)}>
          <p className={styles.modalText} data-testid="exam-left">
            {missing === 1 ? t('exam.section.left.one') : t('exam.section.left', { n: missing })}
          </p>
          <button type="button" className={styles.primary} onClick={() => setConfirming(false)}>
            {t('exam.section.back')}
          </button>
          <button
            type="button"
            className={styles.ghost}
            onClick={() => void finish({ sure: true })}
          >
            {t('exam.section.finish')}
          </button>
        </Modal>
      )}
      {lost.length > 0 && (
        <Modal title={t('exam.lost.title')} onClose={() => setLost([])}>
          <ul className={styles.rules} data-testid="exam-lost">
            {lost.map((slot) => (
              <li key={slot}>
                {t(voice.voices.get(slot)?.takes ? 'exam.lost.first' : 'exam.lost.zero', {
                  x: spoken.findIndex((x) => x.slot === slot) + 1,
                })}
              </li>
            ))}
          </ul>
          <button type="button" className={styles.primary} onClick={() => setLost([])}>
            {tm(mode, 'exam.lost.back')}
          </button>
          <button
            type="button"
            className={styles.ghost}
            onClick={() => void finish({ sure: true, anyway: true })}
          >
            {t('exam.lost.send')}
          </button>
        </Modal>
      )}
    </Shell>
  );
}

/** Una tarea de habla: grabar con el tiempo a la vista, detener, regrabar una vez y reintentar la subida. */
function SpeakTask({
  voice,
  seconds,
  disabled,
  onRecord,
  onStop,
  onRetry,
}: {
  voice: SlotVoice;
  seconds: number;
  disabled: boolean;
  onRecord: () => void;
  onStop: () => void;
  onRetry: () => void;
}) {
  const { phase, takes, problem } = voice;
  const idle = phase === 'idle';
  return (
    <div className={styles.speak} data-testid="exam-speak">
      {phase === 'recording' && (
        <p className={styles.timer} role="timer">
          {t('exam.speak.recording', {
            now: clock(Math.min(seconds, MAX_VOICE_SECONDS)),
            max: clock(MAX_VOICE_SECONDS),
          })}
        </p>
      )}
      <p className={styles.notice} role="status">
        {phase === 'uploading'
          ? t('exam.speak.uploading')
          : idle && takes > 0
            ? t('exam.speak.done')
            : ''}
      </p>
      {idle && takes === 0 && <p className={styles.gateNote}>{t('exam.speak.hint')}</p>}
      {(problem || phase === 'failed') && (
        <p className={styles.error} role="alert">
          {t(
            phase === 'failed'
              ? 'exam.speak.uploadError'
              : problem === 'cut'
                ? 'exam.speak.cut'
                : `exam.mic.${problem!}`,
          )}
        </p>
      )}
      {phase === 'recording' ? (
        <button type="button" className={styles.primary} onClick={onStop}>
          {t('exam.speak.stop')}
        </button>
      ) : phase === 'failed' ? (
        <button type="button" className={styles.primary} disabled={disabled} onClick={onRetry}>
          {t('exam.speak.retry')}
        </button>
      ) : takes < 2 && phase !== 'uploading' ? (
        <button
          type="button"
          className={takes === 0 ? styles.primary : styles.ghost}
          disabled={disabled || phase === 'starting'}
          aria-busy={phase === 'starting'}
          onClick={onRecord}
        >
          {t(takes === 0 ? 'exam.speak.record' : 'exam.speak.rerecord')}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Entre dos secciones: cuál sigue, cuántas preguntas trae y cuánto dura. Su reloj arranca al tocar «Empezar sección».
 * Antes de la de habla se comprueba el micrófono; sin él se avisa y se puede seguir.
 */
function SectionBreak({
  mode,
  status,
  next,
  exitTo,
  onStarted,
  onStale,
}: {
  mode: ExamMode;
  status: ExamStatus;
  next: NonNullable<ExamSection['next']>;
  exitTo: string;
  onStarted: (next: ExamStatus) => void;
  /** La sección no está como se ve (otra pestaña, intento cerrado): vuelve a leer `estado`. */
  onStale: () => void;
}) {
  const { composition } = useServices();
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [micProblem, setMicProblem] = useState<MicProblem | null>(null);
  // El permiso del micrófono puede tardar: si ya salió, no se empieza.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const sections = status.sections.filter((s) => s.count > 0);
  const index = sections.findIndex((s) => s.skill === next.skill);

  const start = async (withoutMic = false) => {
    setStarting(true);
    setFailed(false);
    setMicProblem(null);
    try {
      if (next.skill === 'speak' && !withoutMic) {
        const problem = await composition.examRecorder.check();
        if (!mounted.current) return;
        if (problem) {
          setMicProblem(problem);
          setStarting(false);
          return;
        }
      }
      const opened = await composition.exam.startSection(status.attempt!.id, next.skill, mode);
      if (mounted.current) onStarted(opened);
    } catch (e) {
      if (!mounted.current) return;
      setStarting(false);
      if (e instanceof ExamError && e.reason === 'invalid') onStale();
      else setFailed(true);
    }
  };

  return (
    <Shell mode={mode} exitTo={exitTo}>
      <div className={styles.break} data-testid="exam-break">
        <h1 className={styles.question}>
          {t(isTaskSkill(next.skill) ? 'exam.section.next.task' : 'exam.section.next', {
            i: index + 1,
            n: sections.length,
            skill: skillName(next.skill),
            count: sections[index]?.count ?? 0,
            minutes: Math.max(1, Math.round(next.seconds / 60)),
          })}
        </h1>
        <p className={styles.gateNote}>{t('exam.section.next.hint')}</p>
        {micProblem && (
          <p className={styles.error} role="alert">
            {t(`exam.mic.${micProblem}`)} {t('exam.section.noMic')}
          </p>
        )}
        {failed && (
          <p className={styles.error} role="alert">
            {t('exam.section.startError')}
          </p>
        )}
        <button
          type="button"
          className={styles.primary}
          disabled={starting}
          onClick={() => void start()}
        >
          {t(starting ? 'exam.section.starting' : 'exam.section.start')}
        </button>
        {micProblem && (
          <button
            type="button"
            className={styles.ghost}
            disabled={starting}
            onClick={() => void start(true)}
          >
            {t('exam.section.startAnyway')}
          </button>
        )}
      </div>
    </Shell>
  );
}

/** El intento se cerró y aún no tiene nota (calificándose, o pendiente de la IA, AD-45): se relee al reintentar. */
function Grading({
  mode,
  exitTo,
  onRetry,
}: {
  mode: ExamMode;
  exitTo: string;
  onRetry: () => void;
}) {
  const navigate = useNavigate();
  return (
    <div className={styles.screen} data-testid="exam-pending">
      <div className={`${styles.body} ${styles.center}`}>
        <p className={styles.notice} role="status">
          {tm(mode, 'exam.grading')}
        </p>
        <button type="button" className={styles.primary} onClick={onRetry}>
          {t('exam.retry')}
        </button>
        <button
          type="button"
          className={styles.ghost}
          onClick={() => navigate(mode === 'simulacro' ? exitTo : '/aprender', { replace: true })}
        >
          {t(mode === 'simulacro' ? 'mock.toPrep' : 'exam.toMap')}
        </button>
      </div>
    </div>
  );
}
