import {
  APPEAL_REASON_MAX,
  APPEAL_REASON_MIN,
  ExamError,
  type ExamAiSkill,
  type ExamStatus,
} from '@linguapop/domain';
import { useState } from 'react';
import { useOnline, useServices } from '../../composition/context';
import { t, type TextKey } from '../../i18n';
import { Modal } from '../../ui/Modal';
import styles from './Exam.module.css';
import { skillName } from './modo';

/**
 * Hoja para apelar la nota de un examen (AD-48): qué habilidad revisar (con una sola ya viene elegida) y por qué. El
 * servidor decide si se puede; el texto se queda en la hoja si el envío falla.
 */
export function AppealSheet({
  attemptId,
  skills,
  onClose,
  onSent,
}: {
  attemptId: string;
  /** Las calificadas por la IA en este intento. */
  skills: readonly ExamAiSkill[];
  onClose: () => void;
  onSent: (status: ExamStatus) => void;
}) {
  const { composition } = useServices();
  const online = useOnline();
  const [chosen, setChosen] = useState<readonly ExamAiSkill[]>(skills.length === 1 ? skills : []);
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<TextKey | null>(null);
  // Como lo cuenta el servidor: caracteres, sin los espacios de los extremos.
  const length = [...reason.trim()].length;
  const valid =
    chosen.length > 0 && length >= APPEAL_REASON_MIN && length <= APPEAL_REASON_MAX && online;

  const send = async () => {
    setSending(true);
    setError(null);
    try {
      onSent(await composition.exam.appeal(attemptId, [...chosen], reason.trim()));
    } catch (e) {
      const { reason: why, detail } = e instanceof ExamError ? e : new ExamError('unavailable');
      setError(
        why === 'network'
          ? 'exam.offline'
          : detail === 'no_apelable'
            ? 'appeal.notAllowed'
            : 'appeal.error',
      );
      setSending(false);
    }
  };

  return (
    <Modal title={t('appeal.title')} onClose={onClose}>
      <p className={styles.modalText}>{t('appeal.text')}</p>
      <fieldset className={styles.appealSkills}>
        <legend>{t('appeal.skills')}</legend>
        {skills.map((skill) => (
          <label key={skill}>
            <input
              type="checkbox"
              checked={chosen.includes(skill)}
              onChange={(e) =>
                setChosen(
                  skills.filter((k) => (k === skill ? e.target.checked : chosen.includes(k))),
                )
              }
            />
            {skillName(skill)}
          </label>
        ))}
      </fieldset>
      <label className={styles.writing}>
        <span>{t('appeal.why')}</span>
        <textarea
          className={styles.reason}
          rows={4}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <p className={styles.counter}>
        {t('appeal.count', { n: length, max: APPEAL_REASON_MAX, min: APPEAL_REASON_MIN })}
      </p>
      {(error || !online) && (
        <p className={styles.error} role="alert">
          {t(error && online ? error : 'exam.offline')}
        </p>
      )}
      <button
        type="button"
        className={styles.primary}
        disabled={!valid || sending}
        onClick={() => void send()}
      >
        {t(sending ? 'appeal.sending' : 'appeal.send')}
      </button>
      <button type="button" className={styles.ghost} onClick={onClose}>
        {t('exam.close')}
      </button>
    </Modal>
  );
}
