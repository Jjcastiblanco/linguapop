import {
  DialogueAgentError,
  type DialogueFailure,
  type DialogueMessage,
  type EstimatedLevel,
} from '@linguapop/domain';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useServices } from '../../composition/context';
import { interfaceLanguage, t } from '../../i18n';
import { Nova } from '../../mascots';
import { NOVA_CONSENT_VERSION } from '../legal/legal-content';
import { NovaConsentNotice } from './NovaConsentNotice';
import styles from './CallScreen.module.css';

/** Mensajes que viajan como historial en cada turno (el tope de la función `nova`). */
export const FREE_TALK_HISTORY = 10;
/** Tope del texto de la persona en un turno (el de la función `nova`). */
export const FREE_TALK_MAX_TEXT = 300;

/** Un mensaje en pantalla; la explicación (`note`) no viaja en el historial. */
type Shown = DialogueMessage & { note?: string; noteLanguage?: 'es' | 'en' };

/**
 * Conversación libre en texto con Nova, después del guion de un tema. Pasa por la función `nova` (con sesión y
 * con límite de turnos) y exige aceptar antes el aviso (historia 14.4); no da XP ni registra eventos de progreso, y no se guarda. Ante cualquier fallo muestra
 * un aviso y la conversación termina.
 */
export function FreeTalk({
  topicId,
  topicTitle,
  level,
  onClose,
}: {
  topicId: string;
  topicTitle: string;
  level: EstimatedLevel;
  onClose: () => void;
}) {
  const { composition } = useServices();
  const [messages, setMessages] = useState<Shown[]>([]);
  /** Nova pidió corregir algo: el próximo mensaje es el único intento. */
  const [awaiting, setAwaiting] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<DialogueFailure | null>(null);
  /** El permiso de la cuenta: se pregunta al servidor, así vale el que se dio en otro dispositivo. */
  const [consent, setConsent] = useState<'checking' | 'needed' | 'given'>('checking');
  /** Acaba de aceptar aquí: si el servidor lo pide otra vez sin haber respondido, exige un aviso que esta app no tiene. */
  const accepted = useRef(false);
  const logEnd = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    composition.novaConsent.accepted().then(
      (version) => {
        if (!alive.current) return;
        setConsent(version !== null && version >= NOVA_CONSENT_VERSION ? 'given' : 'needed');
      },
      () => {
        if (!alive.current) return;
        setConsent('given');
        setFailure('unavailable');
      },
    );
    return () => {
      alive.current = false;
    };
  }, [composition]);
  useEffect(() => {
    logEnd.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length, busy]);

  // Al aceptar el aviso se va el botón que tenía el foco: pasa al campo.
  useEffect(() => {
    if (consent === 'given' && accepted.current) field.current?.focus();
  }, [consent]);

  const tooLong = draft.trim().length > FREE_TALK_MAX_TEXT;

  async function send(e: FormEvent) {
    e.preventDefault();
    const userText = draft.trim();
    if (!userText || tooLong || busy || failure) return;
    const history = messages.slice(-FREE_TALK_HISTORY).map(({ role, text }) => ({ role, text }));
    const language = interfaceLanguage();
    setMessages((m) => [...m, { role: 'user', text: userText }]);
    setDraft('');
    setBusy(true);
    // El campo sigue activo y con el foco: se puede ir escribiendo lo siguiente
    // mientras Nova piensa, y el teclado del celular no se cierra.
    field.current?.focus();
    try {
      const { text, step, note } = await composition.dialogueAgent.reply({
        topicId,
        level,
        history,
        userText,
        awaiting,
        language,
      });
      if (alive.current) {
        accepted.current = false;
        setAwaiting(step === 'ask');
        setMessages((m) => [
          ...m,
          { role: 'nova', text, ...(note ? { note, noteLanguage: language } : {}) },
        ]);
      }
    } catch (err) {
      if (!alive.current) return;
      const reason = err instanceof DialogueAgentError ? err.reason : 'unavailable';
      if (reason === 'consent' && !accepted.current) {
        // El permiso se retiró o el aviso cambió: se pide de nuevo y lo escrito vuelve al campo.
        setMessages((m) => m.slice(0, -1));
        setDraft((next) => (next.trim() ? `${userText} ${next}` : userText));
        setConsent('needed');
      } else {
        setFailure(reason);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  if (consent === 'needed') {
    return (
      <NovaConsentNotice
        onAccepted={() => {
          accepted.current = true;
          setConsent('given');
        }}
        onDecline={onClose}
      />
    );
  }

  return (
    <div className={styles.screen}>
      <div className={styles.freeTalk}>
        <Nova expression={failure ? 'smirk' : 'happy'} className={styles.novaSmall} decorative />
        <h1>{t('call.freeTalk.title')}</h1>
        <p className={styles.muted}>{t('call.freeTalk.intro', { topic: topicTitle })}</p>
        <div
          className={styles.freeLog}
          role="log"
          aria-label={t('call.freeTalk.log')}
          data-testid="free-talk-log"
        >
          {messages.map((m, i) => (
            <div
              key={i}
              lang={m.role === 'nova' ? 'en' : undefined}
              className={`${styles.msg} ${m.role === 'user' ? styles.msgMe : ''}`}
            >
              {m.text}
              {m.note && (
                <p className={styles.why} lang={m.noteLanguage} data-testid="free-talk-note">
                  <b>{t('call.freeTalk.why')}</b> {m.note}
                </p>
              )}
            </div>
          ))}
          {consent === 'checking' && (
            <p className={styles.muted} role="status">
              {t('call.freeTalk.checking')}
            </p>
          )}
          {busy && (
            <p className={styles.muted} role="status">
              {t('call.freeTalk.thinking')}
            </p>
          )}
          <div ref={logEnd} />
        </div>
        {failure && (
          <p className={styles.notice} role="alert" data-testid="free-talk-failure">
            {t(`call.freeTalk.failed.${failure}`)}
          </p>
        )}
        {tooLong && !failure && (
          <p className={styles.notice} role="alert">
            {t('call.freeTalk.tooLong', { max: FREE_TALK_MAX_TEXT })}
          </p>
        )}
        {consent === 'given' && !failure && (
          <form className={styles.form} onSubmit={(e) => void send(e)}>
            <input
              ref={field}
              value={draft}
              maxLength={FREE_TALK_MAX_TEXT}
              autoComplete="off"
              autoCapitalize="off"
              lang="en"
              placeholder={t('call.type.placeholder')}
              aria-label={t('call.type.placeholder')}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="submit" disabled={busy || !draft.trim() || tooLong}>
              {t('call.type.send')}
            </button>
          </form>
        )}
        <div className={styles.actions}>
          <button
            type="button"
            className={failure ? styles.primary : styles.ghost}
            onClick={onClose}
          >
            {t('call.freeTalk.end')}
          </button>
        </div>
      </div>
    </div>
  );
}
