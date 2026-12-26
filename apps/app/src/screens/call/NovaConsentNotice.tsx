import { useEffect, useId, useRef, useState } from 'react';
import { useServices } from '../../composition/context';
import { t } from '../../i18n';
import { Nova } from '../../mascots';
import { LegalScreen } from '../legal/LegalScreen';
import { NOVA_CONSENT_VERSION, novaNotice } from '../legal/legal-content';
import styles from './CallScreen.module.css';

/**
 * Aviso que se acepta antes de hablar con Nova (historia 14.4). El texto va siempre en español, como los demás
 * documentos legales. La política se abre encima, sin cambiar de ruta: salir de la llamada perdería la charla.
 */
export function NovaConsentNotice({
  onAccepted,
  onDecline,
}: {
  onAccepted: () => void;
  onDecline: () => void;
}) {
  const { composition } = useServices();
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<'unchecked' | 'failed' | null>(null);
  const [saving, setSaving] = useState(false);
  const [reading, setReading] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const checkbox = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const alive = useRef(true);

  // También al volver de la política, que reemplaza el aviso mientras se lee.
  useEffect(() => {
    if (!reading) heading.current?.focus();
  }, [reading]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function accept() {
    if (saving) return;
    if (!checked) {
      setError('unchecked');
      checkbox.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await composition.novaConsent.accept(NOVA_CONSENT_VERSION);
      if (alive.current) onAccepted();
    } catch {
      if (alive.current) {
        setError('failed');
        setSaving(false);
      }
    }
  }

  if (reading) return <LegalScreen doc="privacy" onClose={() => setReading(false)} />;

  return (
    <div className={styles.screen}>
      <div className={styles.consent}>
        <Nova expression="happy" className={styles.novaSmall} decorative />
        <div lang="es">
          <h1 ref={heading} tabIndex={-1}>
            {novaNotice.title}
          </h1>
          <ul>
            {novaNotice.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </div>
        <button type="button" className={styles.link} onClick={() => setReading(true)}>
          {t('legal.privacy')}
        </button>
        <label className={styles.check} lang="es">
          <input
            ref={checkbox}
            type="checkbox"
            checked={checked}
            aria-invalid={error === 'unchecked'}
            aria-describedby={error === 'unchecked' ? errorId : undefined}
            onChange={(e) => {
              setChecked(e.target.checked);
              setError(null);
            }}
          />
          <span>{novaNotice.adult}</span>
        </label>
        {error && (
          <p id={errorId} className={styles.notice} role="alert">
            {t(`call.consent.error.${error}`)}
          </p>
        )}
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            disabled={saving}
            onClick={() => void accept()}
          >
            {t('call.consent.accept')}
          </button>
          <button type="button" className={styles.ghost} onClick={onDecline}>
            {t('call.consent.decline')}
          </button>
        </div>
        <p className={styles.muted}>{novaNotice.model}</p>
      </div>
    </div>
  );
}
