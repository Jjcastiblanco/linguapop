import { ExamError, type ExamAppeal } from '@linguapop/domain';
import { useEffect, useState } from 'react';
import { useOnline, useProgress, useServices } from '../../composition/context';
import { t } from '../../i18n';
import { appealTitle, serverAhead, skillName } from '../exam/modo';
import styles from './ProfileScreen.module.css';

/**
 * «Revisión de tu nota» en Perfil (AD-48): las apelaciones que esperan y la última revisada, con la nota de antes, la de
 * ahora y la respuesta. Pregunta `estado` (que además aplica las resueltas) solo si hay algún examen en el progreso, y
 * pide sincronizar si el servidor va por delante. Quien la dibuja mira antes el interruptor. Sin apelaciones no se ve.
 */
export function AppealCard() {
  const { composition, progress, requestSync } = useServices();
  const { exam } = composition;
  const online = useOnline();
  const hasExam = useProgress((s) =>
    Object.values(s.progress.examAttempts).some((a) => a.modo === 'examen'),
  );
  const [appeals, setAppeals] = useState<ExamAppeal[]>([]);
  const [noNetwork, setNoNetwork] = useState(false);
  const [tries, setTries] = useState(0);
  const ask = hasExam && exam.available();

  useEffect(() => {
    if (!ask || !online) return;
    let live = true;
    exam.status().then(
      (status) => {
        if (!live) return;
        setNoNetwork(false);
        setAppeals(status.appeals ?? []);
        if (serverAhead(status, progress.getState().progress)) requestSync();
      },
      (e: unknown) => {
        if (live) setNoNetwork(e instanceof ExamError && e.reason === 'network');
      },
    );
    return () => {
      live = false;
    };
  }, [ask, online, exam, progress, requestSync, tries]);

  if (!ask) return null;
  const offline = !online || noNetwork;
  const waiting = appeals.filter((a) => a.outcome === null);
  // Vienen de la más nueva a la más vieja.
  const last = appeals.find((a) => a.outcome !== null);
  if (!offline && waiting.length === 0 && !last) return null;

  return (
    <section className={styles.card} aria-label={t('appeal.card')} data-testid="appeal-card">
      <b>{t('appeal.card')}</b>
      {offline ? (
        <>
          <p className={styles.muted} role="status">
            {t('exam.offline')}
          </p>
          {online && (
            <button type="button" className={styles.btn} onClick={() => setTries((n) => n + 1)}>
              {t('exam.retry')}
            </button>
          )}
        </>
      ) : (
        <>
          {waiting.map((a) => (
            <div key={a.attemptId} className={styles.setrow}>
              <ExamName appeal={a} />
              <b>{t('appeal.waiting')}</b>
            </div>
          ))}
          {last?.outcome && <Reviewed appeal={last} outcome={last.outcome} />}
        </>
      )}
    </section>
  );
}

/** «Examen de A1: Escritura, Habla». */
function ExamName({ appeal }: { appeal: ExamAppeal }) {
  const skills = appeal.skills.map(skillName).join(', ');
  return <span>{t('appeal.exam', { level: appeal.level, skills })}</span>;
}

function Reviewed({
  appeal,
  outcome,
}: {
  appeal: ExamAppeal;
  outcome: NonNullable<ExamAppeal['outcome']>;
}) {
  const { previous, scores, passed, reason } = outcome;
  return (
    <div data-testid="appeal-reviewed">
      <div className={styles.setrow}>
        <ExamName appeal={appeal} />
        <b>{passed ? t('appeal.passed', { level: appeal.level }) : t(appealTitle(outcome))}</b>
      </div>
      <p>
        {[...appeal.skills, 'total' as const].map((k) => (
          <span key={k} className={styles.appealScore}>
            {t('appeal.score', {
              name: k === 'total' ? t('appeal.total') : skillName(k),
              before: previous[k] ?? 0,
              after: scores[k] ?? 0,
            })}
          </span>
        ))}
      </p>
      <p className={styles.muted}>{t('appeal.reason', { reason })}</p>
    </div>
  );
}
