import type { Level } from '@linguapop/content';
import { ExamError, type ExamSkill, type ExamStatus } from '@linguapop/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { MicProblem } from '../../composition/adapters/mic-recorder';
import { useOnline, useServices } from '../../composition/context';
import { t, type TextKey } from '../../i18n';
import { Modal } from '../../ui/Modal';
import styles from './Exam.module.css';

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
 * no se muestra, salvo que haya un intento. Tocarla abre las reglas (solo lectura) y «Empezar»; con un intento
 * abierto (o pendiente de calificar) entra directo a él. Si el examen tiene habla, «Empezar» comprueba antes el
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
  const open = status.attempt !== null;
  // Con un intento (abierto o pendiente de calificar) la puerta se ve en el mundo de su nivel, aunque el nivel ya no
  // se pueda empezar. Sin intento manda el servidor: si su TU NIVEL es otro (por ejemplo, el aprobado aún no llegó
  // a la app), o no puede presentar (C2, sin banco, sin calibrar), no hay puerta aquí.
  if (
    open
      ? status.attempt!.level !== level
      : status.level !== level || status.blocked === 'not_eligible'
  )
    return null;
  const grading = status.attempt?.status === 'pendiente_ia';
  const speaks = status.sections.some((s) => s.skill === 'speak' && s.count > 0);

  return (
    <section className={styles.gateBox} data-testid="exam-gate" aria-label={title}>
      <button
        type="button"
        className={styles.gate}
        disabled={!open && !status.canStart}
        onClick={() => (open ? navigate(examHref) : setRules(true))}
      >
        {title}
      </button>
      <p className={styles.gateNote}>
        {grading
          ? t('exam.gate.grading')
          : status.blocked === 'attempt_used'
            ? t('exam.gate.used')
            : t('exam.gate.hint')}
      </p>
      {!open && status.canStart && status.annulled?.level === level && (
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
                })}
              </li>
            ))}
            {speaks && <li>{t('exam.rules.mic')}</li>}
            <li>{t('exam.rules.pass')}</li>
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
