import type { Level } from '@linguapop/content';
import { ExamError, type ExamStatus } from '@linguapop/domain';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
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

/**
 * Puerta dorada del examen (EXPERIENCE, «Puerta del examen») al final del camino del mundo de TU NIVEL. Se arma
 * solo con `estado` del servidor (AD-38): sin interruptor, sin sesión, con C2 aprobado o sin banco no se muestra.
 * Tocarla abre las reglas (solo lectura) y «Empezar»; con un intento abierto entra directo a él.
 */
export function ExamGate({ level }: { level: Level }) {
  const { composition } = useServices();
  const online = useOnline();
  const navigate = useNavigate();
  const [state, setState] = useState<GateState>({ kind: 'loading' });
  const [rules, setRules] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState(false);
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

  const start = async () => {
    setStarting(true);
    setStartError(false);
    try {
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
  // El servidor manda: si su TU NIVEL es otro (por ejemplo, el aprobado aún no llegó a la app), no hay puerta aquí.
  if (status.level !== level || status.blocked === 'not_eligible') return null;
  const open = status.attempt !== null;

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
        {status.blocked === 'attempt_used' ? t('exam.gate.used') : t('exam.gate.hint')}
      </p>
      {rules && (
        <Modal title={t('exam.rules.title', { level })} onClose={() => setRules(false)}>
          <ul className={styles.rules} data-testid="exam-rules">
            {status.sections.map((s) => (
              <li key={s.skill}>
                {t('exam.rules.section', {
                  skill: skillName(s.skill),
                  count: s.count,
                })}
              </li>
            ))}
            <li>{t('exam.rules.pass')}</li>
            <li>{t('exam.rules.once')}</li>
            <li>{t('exam.rules.what', { level })}</li>
          </ul>
          {startError && (
            <p className={styles.error} role="alert">
              {t('exam.gate.error')}
            </p>
          )}
          <button
            type="button"
            className={styles.primary}
            disabled={starting}
            onClick={() => void start()}
          >
            {t('exam.start')}
          </button>
          <button type="button" className={styles.ghost} onClick={() => setRules(false)}>
            {t('exam.close')}
          </button>
        </Modal>
      )}
    </section>
  );
}
