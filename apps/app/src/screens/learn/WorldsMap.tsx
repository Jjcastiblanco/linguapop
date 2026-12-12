import type { CSSProperties } from 'react';
import { LEVELS, type Level } from '@linguapop/content';
import { Link } from 'react-router';
import { learningPath } from '@linguapop/domain';
import { useLevelPacks, useProgress, useServices } from '../../composition/context';
import { t } from '../../i18n';
import type { PackStatus } from '../../stores';
import { currentUnit } from './current-unit';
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
            {state === 'ready' ? (
              <ReadyWorld level={level} index={i} update={update} />
            ) : (
              <>
                <WorldHead level={level} index={i} title={t('worlds.soon', { level })} />
                <WorldStatus level={level} index={i} state={state} />
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}

function WorldHead({ level, index, title }: { level: Level; index: number; title: string }) {
  return (
    <div className={styles.head}>
      <div className={styles.code}>{level}</div>
      <div className={styles.text}>
        <b>{t('worlds.world', { n: index + 1 })}</b>
        <h2>{title}</h2>
      </div>
    </div>
  );
}

/** Botón que baja ya el paquete del nivel («Descargar» o «Actualizar»). */
function DownloadButton({ level, label }: { level: Level; label: string }) {
  const { levelPacks } = useServices();
  return (
    <button
      type="button"
      className={styles.download}
      onClick={() => void levelPacks.getState().download(level)}
    >
      {label}
    </button>
  );
}

/**
 * Mundo listo: toda la tarjeta entra a su camino (`/mundo/:level`) y dice en qué unidad va. El botón
 * «Actualizar» queda fuera del enlace para no anidar controles.
 */
function ReadyWorld({ level, index, update }: { level: Level; index: number; update: boolean }) {
  const pack = useLevelPacks((s) => s.packs[level]);
  const progress = useProgress((s) => s.progress);
  const path = pack
    ? learningPath(pack.units, {
        lessonsDone: progress.lessonsDone,
        chestsOpened: progress.chestsOpened,
      })
    : [];
  const now = currentUnit(path);
  return (
    <>
      <Link className={styles.card} to={`/mundo/${level}`}>
        <WorldHead level={level} index={index} title={t('worlds.path', { level })} />
        <span className={styles.continue}>
          <span>
            {now
              ? t('worlds.continue', { x: now.index + 1, y: path.length })
              : t('worlds.continue.plain')}
          </span>
          <span className={styles.chevron} aria-hidden="true">
            ›
          </span>
        </span>
        <span className={styles.offline}>
          <span aria-hidden="true">✓</span> {t('worlds.ready')}
        </span>
      </Link>
      {update && <DownloadButton level={level} label={t('worlds.update', { level })} />}
    </>
  );
}

function WorldStatus({
  level,
  index,
  state,
}: {
  level: Level;
  index: number;
  state: Exclude<PackStatus, 'ready'>;
}) {
  const download = <DownloadButton level={level} label={t('worlds.download', { level })} />;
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
