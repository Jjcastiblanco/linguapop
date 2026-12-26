import type { Level } from '@linguapop/content';
import { ExamError, type ExamMode, type ExamStatus } from '@linguapop/domain';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { MicProblem } from '../../composition/adapters/mic-recorder';
import { useServices } from '../../composition/context';
import { t } from '../../i18n';
import { Modal } from '../../ui/Modal';
import styles from './Exam.module.css';
import { examPath, isTaskSkill, skillName, tm } from './modo';

/**
 * Reglas del examen o del simulacro (solo lectura) y «Empezar», para la puerta y la preparación. Si hay habla,
 * comprueba antes el micrófono: sin él no empieza, así no se gasta el intento. Sin cupo de IA lo dice y tampoco se gasta.
 */
export function ExamRules({
  mode,
  level,
  status,
  onClose,
  onStale,
}: {
  mode: ExamMode;
  level: Level;
  status: ExamStatus;
  onClose: () => void;
  /** El servidor ya no deja empezar (otro dispositivo gastó el intento, cambió el nivel): hay que releer `estado`. */
  onStale: () => void;
}) {
  const { composition } = useServices();
  const { sections, mocks } = status;
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<'quota' | 'error' | null>(null);
  const [micError, setMicError] = useState<MicProblem | null>(null);
  // Las reglas siguen abiertas: el permiso del micrófono puede tardar y cerrarlas mientras tanto cancela.
  const asking = useRef(false);
  useEffect(
    () => () => {
      asking.current = false;
    },
    [],
  );
  const speaks = sections.some((s) => s.skill === 'speak' && s.count > 0);
  const href = examPath(mode, level);

  const start = async () => {
    setStarting(true);
    setFailed(null);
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
      await composition.exam.start(mode);
      navigate(href);
    } catch (e) {
      const reason = e instanceof ExamError ? e.reason : 'unavailable';
      if (reason === 'attempt-open') navigate(href);
      else if (reason === 'attempt-used' || reason === 'not-eligible') onStale();
      else setFailed(reason === 'quota' ? 'quota' : 'error');
    } finally {
      setStarting(false);
    }
  };

  return (
    <Modal title={tm(mode, 'exam.rules.title', { level })} onClose={onClose}>
      <ul className={styles.rules} data-testid="exam-rules">
        {sections.map((s) => (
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
        <li>{tm(mode, 'exam.rules.once', { n: mocks?.limit ?? 2 })}</li>
        <li>{tm(mode, 'exam.rules.what', { level })}</li>
      </ul>
      {micError && (
        <p className={styles.error} role="alert">
          {t(`exam.mic.${micError}`)} {tm(mode, 'exam.mic.notSpent')}
        </p>
      )}
      {failed && (
        <p className={styles.error} role="alert">
          {tm(mode, failed === 'quota' ? 'exam.quota' : 'exam.gate.error')}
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
      <button type="button" className={styles.ghost} onClick={onClose}>
        {t('exam.close')}
      </button>
    </Modal>
  );
}
