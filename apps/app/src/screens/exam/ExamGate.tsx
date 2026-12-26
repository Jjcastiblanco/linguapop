import type { Level } from '@linguapop/content';
import { ExamError, type ExamStatus } from '@linguapop/domain';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useOnline, useProgress, useServices } from '../../composition/context';
import { t } from '../../i18n';
import styles from './Exam.module.css';
import { ExamRules } from './ExamRules';
import { formatTime } from './formato';
import { examPath, prepPath, serverAhead } from './modo';

type GateState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'hidden' }
  | { kind: 'ready'; status: ExamStatus };

/**
 * Puerta dorada del examen (EXPERIENCE, «Puerta del examen») al final del camino del mundo de TU NIVEL. Se arma
 * solo con `estado` del servidor (AD-38): sin interruptor, sin sesión, con C2 aprobado, sin banco o sin calibrar
 * no se muestra, salvo que haya un intento o un resultado de hoy. Sin un simulacro aprobado dice «Prepárate para el
 * examen de …» y lleva a la preparación. Con él, tocarla abre las reglas (solo lectura) y «Empezar» (`ExamRules`);
 * con un intento abierto dice «Tienes un examen en curso» y «Continuar» entra a él; calificándose, también entra. Con
 * el día gastado queda cerrada con la hora del servidor en que reabre. Con un resultado de hoy y ningún intento,
 * «Ver mi resultado» lo abre; tras aprobar sale en la
 * puerta del nivel nuevo, aunque ese examen esté cerrado. Si el servidor va por delante (se aplicó una apelación), pide
 * sincronizar.
 */
export function ExamGate({ level }: { level: Level }) {
  const { composition, progress, requestSync } = useServices();
  const online = useOnline();
  const navigate = useNavigate();
  const [state, setState] = useState<GateState>({ kind: 'loading' });
  const [rules, setRules] = useState(false);
  const timeZone = useProgress((s) => s.progress.settings.timeZone);
  const available = composition.exam.available();

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const status = await composition.exam.status();
      setState({ kind: 'ready', status });
      if (serverAhead(status, progress.getState().progress)) requestSync();
    } catch (e) {
      const reason = e instanceof ExamError ? e.reason : 'unavailable';
      setState(
        reason === 'flag-off' || reason === 'signed-out' ? { kind: 'hidden' } : { kind: 'error' },
      );
    }
  }, [composition, progress, requestSync]);

  useEffect(() => {
    if (available && online) void load();
  }, [available, online, load]);

  const examHref = examPath('examen', level);
  const toPrep = () => navigate(prepPath(level));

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
  const needsMock =
    !attempt &&
    status.level === level &&
    status.blocked === 'not_eligible' &&
    status.detail === 'sin_simulacro';
  const offered =
    attempt !== null || needsMock || (status.level === level && status.blocked !== 'not_eligible');
  // El resultado de hoy se puede volver a ver en la puerta de TU NIVEL y en la del nivel presentado.
  const result =
    !attempt && (status.level === level || status.result?.level === level) ? status.result : null;
  if (!offered && !result) return null;
  const reopens = status.reopensAt ? formatTime(status.reopensAt, timeZone) : null;
  const note = open
    ? t('exam.gate.open')
    : attempt
      ? t('exam.gate.grading')
      : status.blocked === 'attempt_used'
        ? reopens
          ? t('exam.tomorrow', { time: reopens })
          : t('exam.gate.used')
        : needsMock
          ? t('exam.gate.prepare.hint')
          : t('exam.gate.hint');

  return (
    <section className={styles.gateBox} data-testid="exam-gate" aria-label={title}>
      {offered && (
        <>
          <button
            type="button"
            className={styles.gate}
            disabled={!attempt && !needsMock && !status.canStart}
            onClick={() => {
              if (attempt) navigate(examHref);
              else if (needsMock) toPrep();
              else setRules(true);
            }}
          >
            {open ? t('exam.gate.continue') : needsMock ? t('exam.gate.prepare', { level }) : title}
          </button>
          <p className={styles.gateNote}>{note}</p>
          {!attempt && status.canStart && (
            <Link className={styles.prepLink} to={prepPath(level)}>
              {t('exam.gate.toPrep')}
            </Link>
          )}
        </>
      )}
      {result && (
        <button
          type="button"
          className={styles.ghost}
          onClick={() => navigate(examPath('examen', result.level))}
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
        <ExamRules
          mode="examen"
          level={level}
          status={status}
          onClose={() => setRules(false)}
          onStale={() => {
            setRules(false);
            void load();
          }}
        />
      )}
    </section>
  );
}
