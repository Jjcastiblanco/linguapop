import type { Accent } from '@linguapop/content';
import { useAccentStatus, useOnline, useServices, useUi } from '../../composition/context';
import { t } from '../../i18n';
import styles from './ProfileScreen.module.css';

const ACCENTS: readonly Accent[] = ['us', 'gb'];

/** «Acento del inglés»: americano o británico, cuánto pesa el británico y cómo va su descarga. */
export function AccentSetting() {
  const { composition, ui } = useServices();
  const accent = useUi((s) => s.accent);
  const online = useOnline();
  const status = useAccentStatus();
  const complete = status.available && status.saved === status.total;

  const note = () => {
    if (accent === 'us') {
      return status.available && !complete ? t('profile.accent.size', { mb: status.sizeMb }) : null;
    }
    if (!status.available) return t('profile.accent.unavailable');
    if (complete) {
      return t(status.courseMissing ? 'profile.accent.reopen' : 'profile.accent.ready');
    }
    if (!online) return t('profile.accent.offline');
    if (status.downloading) {
      return t('profile.accent.downloading', { n: status.saved, total: status.total });
    }
    return t('profile.accent.missing', { mb: status.sizeMb });
  };
  const text = note();
  const canDownload =
    accent === 'gb' && status.available && !complete && online && !status.downloading;

  return (
    <>
      <div className={styles.setrow} role="group" aria-label={t('profile.accent')}>
        {t('profile.accent')}
        <span className={styles.pills}>
          {ACCENTS.map((a) => (
            <button
              key={a}
              type="button"
              aria-pressed={accent === a}
              className={`${styles.pill} ${accent === a ? styles.pillOn : ''}`}
              onClick={() => void ui.getState().setAccent(a)}
            >
              {t(a === 'us' ? 'profile.accent.us' : 'profile.accent.gb')}
            </button>
          ))}
        </span>
      </div>
      {text && (
        <p className={styles.muted} data-testid="accent-note">
          {text}
        </p>
      )}
      {canDownload && (
        <div className={styles.row}>
          <button
            type="button"
            className={styles.btn}
            onClick={() => composition.accentAudio.download()}
          >
            {t('profile.accent.download')}
          </button>
        </div>
      )}
    </>
  );
}
