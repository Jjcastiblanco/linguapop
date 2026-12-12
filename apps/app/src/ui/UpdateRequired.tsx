import { useServices } from '../composition/context';
import { t } from '../i18n';
import styles from './UpdateRequired.module.css';

/**
 * Pantalla bloqueante cuando la app está por debajo de la versión mínima (AD-36). Ocupa el lugar de
 * todas las rutas, así que mientras se ve nada escribe al servidor; los datos del dispositivo quedan.
 */
export function UpdateRequired() {
  const { composition } = useServices();
  return (
    <main className={styles.screen} data-testid="update-required">
      <div className={styles.card}>
        <h1 className={styles.title}>{t('updateRequired.title')}</h1>
        <p className={styles.body}>{t('updateRequired.body')}</p>
        <button type="button" className={styles.action} onClick={() => composition.openUpdate()}>
          {t('updateRequired.action')}
        </button>
      </div>
    </main>
  );
}
