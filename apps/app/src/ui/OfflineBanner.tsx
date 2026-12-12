import { useCurriculumFlag, useOnline } from '../composition/context';
import { t } from '../i18n';
import styles from './OfflineBanner.module.css';

/**
 * Franja oscura bajo la barra superior cuando no hay conexión: lo descargado sigue disponible. Solo
 * existe en el currículo nuevo; con el interruptor apagado la app se ve como hoy.
 */
export function OfflineBanner() {
  const enabled = useCurriculumFlag();
  const online = useOnline();
  if (!enabled || online) return null;
  return (
    <div className={styles.banner} role="status" data-testid="offline-banner">
      {t('offline.banner')}
    </div>
  );
}
