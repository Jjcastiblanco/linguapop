import type { Level } from '@linguapop/content';
import { ExamError, type ExamSkill, type ExamStatus } from '@linguapop/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { MicProblem } from '../../composition/adapters/mic-recorder';
import { useOnline, useProgress, useServices } from '../../composition/context';
import { t, type TextKey } from '../../i18n';
import { Modal } from '../../ui/Modal';
import styles from './Exam.module.css';
import { formatTime } from './formato';

type GateState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'hidden' }
  | { kind: 'ready'; status: ExamStatus };

/** Nombre de una habilidad del examen. */
export const skillName = (skill: string) => t(`exam.skill.${skill}` as TextKey);

/** Escritura y habla son tareas; lectura y escucha, preguntas. */
export const isTaskSkill = (skill: ExamSkill) => skill === 'write' || skill === 'speak';

/**
 * Puerta dorada del examen (EXPERIENCE, «Puerta del examen») al final del camino del mundo de TU NIVEL. Se arma
 * solo con `estado` del servidor (AD-38): sin interruptor, sin sesión, con C2 aprobado, sin banco o sin calibrar
 * no se muestra, salvo que haya un intento o un resultado de hoy. Tocarla abre las reglas (solo lectura) y «Empezar»;
 * con un intento abierto dice «Tienes un examen en curso» y «Continuar» entra a él; calificándose, también entra. Con
 * el día gastado queda cerrada con la hora del servidor en que reabre. Con un resultado de hoy y ningún intento,
 * «Ver mi resultado» lo abre; tras aprobar sale en la puerta del nivel nuevo, aunque ese examen esté cerrado. Si el examen tiene habla, «Empezar» comprueba antes el
 * micrófono: sin él no empieza, así no se gasta el intento del día.
 */
export function ExamGate({ level }: { level: Level }) {
  const { composition } = useServices();
  const online = useOnline();
  const navigate = useNavigate();
  const [state, setState] = useState<GateState>({ kind: 'loading' });
  const [rules, setRules] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState(false);
  const [micError, setMicError] = useState<MicProblem | null>(null);
  // Las reglas siguen abiertas: el permiso del micrófono puede tardar y cerrarlas mientras tanto cancela.
  const asking = useRef(false);
  useEffect(
    () => () => {
      asking.current = false;
    },
    [],
  );
  const timeZone = useProgress((s) => s.progress.settings.timeZone);
  const available = composition.exam.available();

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'ready', status: await composition.exam.status() });
    } catch (e) {
      const reason = e instanceof ExamError ? e.reason : 'unavailable';
      setState(
        reason === 'flag-off' || reason === 'signed-out' ? { kind: 'hidden' } : { kind: 'error' },
      );
    }
  }, [composition]);

  useEffect(() => {
    if (available && online) void load();
  }, [available, online, load]);

  const examHref = `/mundo/${level}/examen`;

  const closeRules = () => {
    asking.current = false;
    setRules(false);
    setStartError(false);
    setMicError(null);
  };

  const start = async (speaks: boolean) => {
    setStarting(true);
    setStartError(false);
    setMicError(null);
    asking.current = true;
    try {
      if (speaks) {
        const problem = await composition.examRecorder.check();
        if (!asking.current) return;
        if (problem) {
          setMicError(problem);
          return;
        }
      }
      await composition.exam.start();
      navigate(examHref);
    } catch (e) {
      if (e instanceof ExamError && e.reason === 'attempt-open') navigate(examHref);
      else setStartError(true);
    } finally {
      setStarting(false);
    }
  };

  if (!available || state.kind === 'hidden') return null;
  const title = t('exam.gate', { level });

  if (!online) {
    return (
      <section className={styles.gateBox} data-testid="exam-gate" aria-label={title}>
        <button type="button" className={styles.gate} disabled>
          {title}
        </button>
        <p className={styles.gateNote}>{t('exam.offline')}</p>
      </section>
    );
  }
  if (state.kind === 'loading') {
    return (
      <section
        className={styles.gateBox}
        data-testid="exam-gate"
        aria-label={title}
        aria-busy="true"
      >
        <p className={styles.gateNote} role="status">
          {t('exam.gate.loading')}
        </p>
      </section>
    );
  }
  if (state.kind === 'error') {
    return (
      <section className={styles.gateBox} data-testid="exam-gate" aria-label={title}>
        <p className={styles.gateNote} role="status">
          {t('exam.gate.error')}
        </p>
        <button type="button" className={styles.ghost} onClick={() => void load()}>
          {t('exam.retry')}
        </button>
      </section>
    );
  }

  const { status } = state;
  const { attempt } = status;
  const open = attempt?.status === 'abierto';
  // Con un intento, la puerta se ve en el mundo de su nivel, aunque el nivel ya no se pueda empezar. Sin intento manda
  // el servidor: si su TU NIVEL es otro (por ejemplo, el aprobado aún no llegó a la app), o no puede presentar (C2, sin
  // banco, sin calibrar), aquí no hay examen.
  if (attempt && attempt.level !== level) return null;
  const offered = attempt !== null || (status.level === level && status.blocked !== 'not_eligible');
  // El resultado de hoy se puede volver a ver en la puerta de TU NIVEL y en la del nivel presentado.
  const result =
    !attempt && (status.level === level || status.result?.level === level) ? status.result : null;
  if (!offered && !result) return null;
  const speaks = status.sections.some((s) => s.skill === 'speak' && s.count > 0);
  const reopens = status.reopensAt ? formatTime(status.reopensAt, timeZone) : null;
  const note = open
    ? t('exam.gate.open')
    : attempt
      ? t('exam.gate.grading')
      : status.blocked === 'attempt_used'
        ? reopens
          ? t('exam.tomorrow', { time: reopens })
          : t('exam.gate.used')
        : t('exam.gate.hint');

  return (
    <section className={styles.gateBox} data-testid="exam-gate" aria-label={title}>
      {offered && (
        <>
          <button
            type="button"
            className={styles.gate}
            disabled={!attempt && !status.canStart}
            onClick={() => (attempt ? navigate(examHref) : setRules(true))}
          >
            {open ? t('exam.gate.continue') : title}
          </button>
          <p className={styles.gateNote}>{note}</p>
        </>
      )}
      {result && (
        <button
          type="button"
          className={styles.ghost}
          onClick={() => navigate(`/mundo/${result.level}/examen`)}
        >
          {result.level === level
            ? t('exam.gate.result')
            : t('exam.gate.resultOf', { level: result.level })}
        </button>
      )}
      {!attempt && status.canStart && status.annulled?.level === level && (
        <p className={styles.gateNote} role="status">
          {t('exam.gate.annulled', { level })}
        </p>
      )}
      {rules && (
        <Modal title={t('exam.rules.title', { level })} onClose={closeRules}>
          <ul className={styles.rules} data-testid="exam-rules">
            {status.sections.map((s) => (
              <li key={s.skill}>
                {t(isTaskSkill(s.skill) ? 'exam.rules.task' : 'exam.rules.section', {
                  skill: skillName(s.skill),
                  count: s.count,
                  minutes: s.minutes,
                })}
              </li>
            ))}
            {speaks && <li>{t('exam.rules.mic')}</li>}
            <li>{t('exam.rules.pass')}</li>
            <li>{t('exam.rules.time')}</li>
            <li>{t('exam.rules.once')}</li>
            <li>{t('exam.rules.what', { level })}</li>
          </ul>
          {micError && (
            <p className={styles.error} role="alert">
              {t(`exam.mic.${micError}`)} {t('exam.mic.notSpent')}
            </p>
          )}
          {startError && (
            <p className={styles.error} role="alert">
              {t('exam.gate.error')}
            </p>
          )}
          <button
            type="button"
            className={styles.primary}
            disabled={starting}
            onClick={() => void start(speaks)}
          >
            {t('exam.start')}
          </button>
          <button type="button" className={styles.ghost} onClick={closeRules}>
            {t('exam.close')}
          </button>
        </Modal>
      )}
    </section>
  );
}
