import type { CSSProperties } from 'react';
import { t } from '../../i18n';
import styles from './WorldsMap.module.css';

/** Los seis niveles del currículo A1–C2, en orden (códigos en mayúscula, como en todo el sistema). */
const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;

/** Niveles con fondo claro: el texto va en tinta para llegar a 4,5:1; en B2 y C1, blanco. */
const INK_TEXT = new Set<string>(['A1', 'A2', 'B1', 'C2']);

/**
 * Mapa de seis mundos del currículo nuevo, detrás del interruptor «curriculo_nuevo» (AD-23). Por
 * ahora solo las cabeceras: el contenido, la apertura y el avance de cada nivel llegan después.
 */
export function WorldsMap() {
  return (
    <div
      className={styles.map}
      data-testid="worlds-map"
      role="group"
      aria-label={t('worlds.title')}
    >
      <h1 className={styles.srOnly}>{t('screen.learn.title')}</h1>
      {LEVELS.map((level, i) => (
        <section
          key={level}
          className={`${styles.world} ${INK_TEXT.has(level) ? styles.ink : ''}`}
          style={{ ['--level' as string]: `var(--level-${level.toLowerCase()})` } as CSSProperties}
          aria-label={`${t('worlds.world', { n: i + 1 })} · ${level}`}
          data-testid={`world-${level}`}
        >
          <div className={styles.code}>{level}</div>
          <div className={styles.text}>
            <b>{t('worlds.world', { n: i + 1 })}</b>
            <h2>{t('worlds.soon', { level })}</h2>
          </div>
        </section>
      ))}
    </div>
  );
}
