import type { CSSProperties } from 'react';
import { LEVELS, type Level } from '@linguapop/content';
import { Link } from 'react-router';
import { useLevelPacks, useServices } from '../../composition/context';
import { t } from '../../i18n';
import type { PackStatus } from '../../stores';
import styles from './WorldsMap.module.css';

/** Niveles con fondo claro: el texto va en tinta para llegar a 4,5:1; en B2 y C1, blanco. */
export const INK_TEXT = new Set<string>(['A1', 'A2', 'B1', 'C2']);

/**
 * Mapa de seis mundos del currículo nuevo, detrás del interruptor «curriculo_nuevo» (AD-23). Cada
 * mundo muestra si está cerrado, descargando, sin descargar o listo; uno listo entra a su camino
 * (`/mundo/:level`).
 */
export function WorldsMap() {
  const status = useLevelPacks((s) => s.status);
  const updates = useLevelPacks((s) => s.updates);
  return (
    <div
      className={styles.map}
      data-testid="worlds-map"
      role="group"
      aria-label={t('worlds.title')}
    >
      <h1 className={styles.srOnly}>{t('screen.learn.title')}</h1>
      {LEVELS.map((level, i) => {
        const state = status[level];
        const update = updates[level] === true;
        const locked = state === 'locked';
        return (
          <section
            key={level}
            className={`${styles.world} ${locked ? styles.locked : INK_TEXT.has(level) ? styles.ink : ''}`}
            style={
              { ['--level' as string]: `var(--level-${level.toLowerCase()})` } as CSSProperties
            }
            aria-label={`${t('worlds.world', { n: i + 1 })} · ${level}`}
            data-testid={`world-${level}`}
            data-state={state}
          >
            <div className={styles.head}>
              <div className={styles.code}>{level}</div>
              <div className={styles.text}>
                <b>{t('worlds.world', { n: i + 1 })}</b>
                <h2>{t(state === 'ready' ? 'worlds.path' : 'worlds.soon', { level })}</h2>
              </div>
            </div>
            <WorldStatus level={level} index={i} state={state} update={update} />
          </section>
        );
      })}
    </div>
  );
}

function WorldStatus({
  level,
  index,
  state,
  update,
}: {
  level: Level;
  index: number;
  state: PackStatus;
  update: boolean;
}) {
  const { levelPacks } = useServices();
  const button = (label: string) => (
    <button
      type="button"
      className={styles.download}
      onClick={() => void levelPacks.getState().download(level)}
    >
      {label}
    </button>
  );
  const download = button(t('worlds.download', { level }));
  switch (state) {
    case 'locked':
      return (
        <p className={styles.status}>
          <span aria-hidden="true">🔒</span> {t('worlds.locked', { prev: LEVELS[index - 1]! })}
        </p>
      );
    case 'downloading':
      return (
        <div className={styles.status} role="status">
          <span>{t('worlds.downloading', { level })}</span>
          <span className={styles.progress} aria-hidden="true">
            <span />
          </span>
        </div>
      );
    case 'ready':
      return (
        <div className={styles.status}>
          <span>
            <span aria-hidden="true">✓</span> {t('worlds.ready')}
          </span>
          <Link className={styles.download} to={`/mundo/${level}`}>
            {t('worlds.open', { level })}
          </Link>
          {update && button(t('worlds.update', { level }))}
        </div>
      );
    case 'error':
      return (
        <div className={styles.status}>
          <span role="status">{t('worlds.error', { level })}</span>
          {download}
        </div>
      );
    case 'missing':
      return <div className={styles.status}>{download}</div>;
  }
}
