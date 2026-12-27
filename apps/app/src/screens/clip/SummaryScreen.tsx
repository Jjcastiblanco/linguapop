import type { Clip, Level } from '@linguapop/content';
import {
  MAX_SUMMARY_CHARS,
  MIN_SUMMARY_WORDS,
  SUMMARY_SENTENCES,
  SummaryReviewError,
  fixesMistake,
  summaryExerciseId,
  summaryWordCount,
  type SummaryFailure,
  type SummaryMistake,
} from '@linguapop/domain';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAccount, useOnline, useServices } from '../../composition/context';
import { interfaceLanguage, localized, t } from '../../i18n';
import { readSummaryDraft, saveSummaryDraft } from '../../stores';
import { NovaConsentNotice } from '../call/NovaConsentNotice';
import { SUMMARY_CONSENT_VERSION, summaryNotice } from '../legal/legal-content';
import shared from '../practice/ReadingScreen.module.css';
import styles from './SummaryScreen.module.css';

/** Cómo quedó cada error: bien escrito, mal escrito o dejado como estaba. */
type Outcome = 'right' | 'wrong' | 'kept';

/**
 * El resumen de un clip (opcional): la persona lo escribe, la IA marca hasta tres errores con pista y ella corrige cada
 * uno una vez; solo entonces ve la forma correcta. No da nota ni XP. El borrador queda en el dispositivo hasta terminar.
 */
export function SummaryScreen({
  clip,
  level,
  onLeave,
  onDone,
}: {
  clip: Clip;
  level: Level;
  /** Vuelve al clip; el borrador sigue guardado. */
  onLeave: () => void;
  /** Al terminar: vuelve al camino. */
  onDone: () => void;
}) {
  const { composition, progress } = useServices();
  const { store, summaryReviewer, summaryConsent } = composition;
  const account = useAccount();
  const online = useOnline();
  /** `null` mientras se lee el borrador. */
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SummaryFailure | null>(null);
  const [asking, setAsking] = useState(false);
  /** Acaba de aceptar aquí: si el servidor lo pide otra vez, exige un aviso que esta app no tiene. */
  const accepted = useRef(false);
  const [review, setReview] = useState<{
    text: string;
    danger: boolean;
    mistakes: SummaryMistake[];
  } | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void readSummaryDraft(store, clip.id).then((saved) => {
      if (alive.current) setDraft((now) => now ?? saved);
    });
    return () => {
      alive.current = false;
    };
  }, [store, clip.id]);

  const text = (draft ?? '').trim();
  const words = summaryWordCount(text);
  const tooLong = text.length > MAX_SUMMARY_CHARS;
  const [min, max] = SUMMARY_SENTENCES[level];

  async function send() {
    if (busy || !text || tooLong || words < MIN_SUMMARY_WORDS) return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await summaryReviewer.review({ text, language: interfaceLanguage() });
      if (!alive.current) return;
      accepted.current = false;
      setReview({ text, ...result });
    } catch (error) {
      if (!alive.current) return;
      const reason = error instanceof SummaryReviewError ? error.reason : 'unavailable';
      if (reason === 'consent' && !accepted.current) setAsking(true);
      else setFailure(reason);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  function finish() {
    void saveSummaryDraft(store, clip.id, '');
    onDone();
  }

  if (asking) {
    return (
      <NovaConsentNotice
        notice={summaryNotice}
        version={SUMMARY_CONSENT_VERSION}
        consent={summaryConsent}
        onAccepted={() => {
          accepted.current = true;
          setAsking(false);
          void send();
        }}
        onDecline={() => setAsking(false)}
      />
    );
  }

  return (
    <div className={shared.screen} data-testid="clip-summary">
      <div className={shared.header}>
        <button
          type="button"
          className={shared.close}
          aria-label={t('summary.leave')}
          onClick={onLeave}
        >
          ✕
        </button>
        <span className={shared.count}>
          <span aria-hidden="true">✍️</span> {t('summary.kicker')}
        </span>
      </div>
      <div className={shared.body}>
        <h1>{localized(clip.title, clip.en.title)}</h1>
        {!account ? (
          <>
            <p className={shared.notice}>{t('summary.signIn')}</p>
            <Link to="/perfil" className={shared.action}>
              {t('summary.signIn.open')}
            </Link>
          </>
        ) : review?.danger ? (
          <>
            <p className={styles.help} role="status">
              {t('summary.danger')}
            </p>
            <button type="button" className={shared.action} onClick={finish}>
              {t('summary.finish')}
            </button>
          </>
        ) : review ? (
          <Corrections
            text={review.text}
            mistakes={review.mistakes}
            onMissed={({ wrong, correct }) =>
              void progress.getState().record([
                {
                  type: 'summary_mistake@1',
                  payload: {
                    exerciseId: summaryExerciseId(clip.id, wrong, correct),
                    clipId: clip.id,
                    wrong,
                    correct,
                  },
                },
              ])
            }
            onFinish={finish}
          />
        ) : (
          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <p className={shared.notice}>{t('summary.ask', { min, max })}</p>
            <textarea
              className={styles.field}
              lang="en"
              rows={7}
              value={draft ?? ''}
              readOnly={busy || draft === null}
              aria-label={t('summary.field')}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                setDraft(e.target.value);
                setFailure(null);
                void saveSummaryDraft(store, clip.id, e.target.value);
              }}
            />
            <p className={styles.count}>
              {tooLong
                ? t('summary.chars', { max: MAX_SUMMARY_CHARS, n: text.length })
                : t('summary.words', { n: words, min: MIN_SUMMARY_WORDS })}
            </p>
            {failure && online && (
              <p className={shared.notice} role="alert">
                {t(`summary.failed.${failure}`)}
              </p>
            )}
            {!online && (
              <p className={shared.notice} role="status">
                {t('summary.offline')}
              </p>
            )}
            <button
              type="submit"
              className={shared.action}
              disabled={busy || !online || tooLong || words < MIN_SUMMARY_WORDS}
            >
              {t(busy ? 'summary.reviewing' : 'summary.review')}
            </button>
            <p className={styles.count}>{t('summary.fallible')}</p>
          </form>
        )}
      </div>
    </div>
  );
}

/** Los errores uno por uno, con un solo intento cada uno, y al final el resumen como quedó. */
function Corrections({
  text,
  mistakes,
  onMissed,
  onFinish,
}: {
  text: string;
  mistakes: readonly SummaryMistake[];
  onMissed: (mistake: SummaryMistake) => void;
  onFinish: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [attempt, setAttempt] = useState(mistakes[0]?.wrong ?? '');
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const field = useRef<HTMLInputElement>(null);
  const mistake = mistakes[index];
  const outcome = outcomes[index];

  useEffect(() => {
    if (outcome === undefined) field.current?.focus();
  }, [index, outcome]);

  function advance(kept: Outcome[] = outcomes) {
    setOutcomes(kept);
    setAttempt(mistakes[index + 1]?.wrong ?? '');
    setIndex(index + 1);
  }

  function check(e: FormEvent) {
    e.preventDefault();
    if (!mistake || outcome || !attempt.trim()) return;
    const right = fixesMistake(attempt, mistake.correct);
    if (!right) onMissed(mistake);
    setOutcomes([...outcomes, right ? 'right' : 'wrong']);
  }

  // Lo ya intentado sale corregido; lo que falta, como se escribió.
  const parts: React.ReactNode[] = [];
  let at = 0;
  mistakes.forEach((m, i) => {
    const result = outcomes[i];
    const fixed = result === 'right' || result === 'wrong';
    parts.push(text.slice(at, m.start));
    parts.push(
      <mark key={i} className={fixed ? styles.fixed : styles.wrong} data-current={i === index}>
        {fixed ? m.correct : m.wrong}
      </mark>,
    );
    at = m.start + m.wrong.length;
  });
  parts.push(text.slice(at));

  if (!mistake) {
    return (
      <>
        <p className={shared.notice} role="status">
          {mistakes.length === 0
            ? t('summary.clean')
            : t('summary.score', {
                n: outcomes.filter((o) => o === 'right').length,
                total: mistakes.length,
              })}
        </p>
        {mistakes.length > 0 && <h2 className={styles.title}>{t('summary.done')}</h2>}
        <p className={shared.text} lang="en" data-testid="summary-text">
          {parts}
        </p>
        <p className={styles.count}>{t('summary.fallible')}</p>
        <button type="button" className={shared.action} onClick={onFinish}>
          {t('summary.finish')}
        </button>
      </>
    );
  }

  return (
    <>
      <p className={shared.text} lang="en" data-testid="summary-text">
        {parts}
      </p>
      <form className={styles.form} onSubmit={check}>
        <p className={styles.count}>
          {t('summary.mistake', { n: index + 1, total: mistakes.length })}
        </p>
        <p className={styles.hint}>
          <span aria-hidden="true">💡</span> {mistake.hint ?? t('summary.hint.none')}
        </p>
        <input
          ref={field}
          className={styles.field}
          lang="en"
          value={attempt}
          readOnly={outcome !== undefined}
          aria-label={t('summary.try')}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => setAttempt(e.target.value)}
        />
        {outcome === undefined ? (
          <>
            <button type="submit" className={shared.action} disabled={!attempt.trim()}>
              {t('summary.check')}
            </button>
            <button
              type="button"
              className={styles.keep}
              onClick={() => advance([...outcomes, 'kept'])}
            >
              {t('summary.keep')}
            </button>
          </>
        ) : (
          <>
            <p className={shared.notice} role="status">
              {outcome === 'right'
                ? t('summary.right')
                : t('summary.wrong', { answer: mistake.correct })}
            </p>
            <button type="button" className={shared.action} autoFocus onClick={() => advance()}>
              {t('summary.next')}
            </button>
          </>
        )}
      </form>
    </>
  );
}
