import type { NovaConsent } from '@linguapop/domain';
import { useEffect, useState } from 'react';
import { useServices } from '../../composition/context';
import { t } from '../../i18n';
import { Modal } from '../../ui/Modal';
import styles from './ProfileScreen.module.css';

/**
 * Retirar un permiso de IA de la cuenta (Nova o los resúmenes). Se ofrece si está dado, aunque lo que permite se haya
 * apagado. Si no se pudo comprobar, también se ofrece donde aquello funciona (`assume`): retirar de más no hace daño.
 */
export function ConsentRow({
  consent,
  text,
  assume,
}: {
  consent: NovaConsent;
  text: 'account.nova' | 'account.summary';
  assume: boolean;
}) {
  const { toast } = useServices();
  const [allowed, setAllowed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    setAllowed(false);
    consent.accepted().then(
      (version) => current && setAllowed(version !== null),
      () => current && setAllowed(assume),
    );
    return () => {
      current = false;
    };
  }, [consent, assume]);

  const close = () => {
    setConfirming(false);
    setFailed(false);
  };

  async function withdraw() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await consent.withdraw();
      setAllowed(false);
      close();
      toast.getState().show(t(`${text}.done`));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {allowed && (
        <div className={styles.row}>
          <button type="button" className={styles.btn} onClick={() => setConfirming(true)}>
            {t(text)}
          </button>
        </div>
      )}
      {confirming && (
        <Modal title={t(`${text}.title`)} onClose={close}>
          <p className={styles.muted}>{t(`${text}.text`)}</p>
          {failed && (
            <p className={styles.muted} role="alert">
              {t(`${text}.error`)}
            </p>
          )}
          <div className={styles.sheet}>
            <button
              type="button"
              className={styles.danger}
              disabled={busy}
              onClick={() => void withdraw()}
            >
              {busy ? t('account.sending') : t(`${text}.confirm`)}
            </button>
            <button type="button" className={styles.btn} onClick={close}>
              {t('practice.cancel')}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
