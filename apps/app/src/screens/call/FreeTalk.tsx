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
import styles from './CallScreen.module.css';

/** Mensajes que viajan como historial en cada turno (el tope de la función `nova`). */
export const FREE_TALK_HISTORY = 10;
/** Tope del texto de la persona en un turno (el de la función `nova`). */
export const FREE_TALK_MAX_TEXT = 300;

/** Un mensaje en pantalla; la explicación (`note`) no viaja en el historial. */
type Shown = DialogueMessage & { note?: string; noteLanguage?: 'es' | 'en' };

/**
 * Conversación libre en texto con Nova, después del guion de un tema. Pasa por la función `nova` (con sesión y
 * con límite de turnos); no da XP ni registra eventos de progreso, y no se guarda. Ante cualquier fallo muestra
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
  const logEnd = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const alive = useRef(true);

  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  useEffect(() => {
    logEnd.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length, busy]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const userText = draft.trim();
    if (!userText || busy || failure) return;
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
        setAwaiting(step === 'ask');
        setMessages((m) => [
          ...m,
          { role: 'nova', text, ...(note ? { note, noteLanguage: language } : {}) },
        ]);
      }
    } catch (err) {
      if (alive.current) setFailure(err instanceof DialogueAgentError ? err.reason : 'unavailable');
    } finally {
      if (alive.current) setBusy(false);
    }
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
        {!failure && (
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
            <button type="submit" disabled={busy || !draft.trim()}>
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
