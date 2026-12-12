import { LEVELS, type Level, type LevelPack } from '@linguapop/content';
import { learningPath } from '@linguapop/domain';
import type { CSSProperties } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { useProgress } from '../../composition/context';
import { localized, t } from '../../i18n';
import { UnitPath } from './UnitPath';
import { useWorldPack } from './useWorldPack';
import { INK_TEXT } from './WorldsMap';
import styles from './WorldScreen.module.css';

/**
 * Mundo de un nivel del currículo nuevo (`/mundo/:level`): cabecera del nivel y el camino de
 * unidades y lecciones de su paquete guardado, con la misma regla de apertura que el camino de
 * siempre. Funciona sin red. Si el nivel no está listo o el interruptor está apagado, vuelve al mapa.
 */
export function WorldScreen() {
  const world = useWorldPack(useParams().level);
  if (world.kind === 'wait') return null;
  if (world.kind === 'leave') return <Navigate to="/aprender" replace />;
  return <World level={world.level} pack={world.pack} />;
}

function World({ level, pack }: { level: Level; pack: LevelPack }) {
  const progress = useProgress((s) => s.progress);
  const path = learningPath(pack.units, {
    lessonsDone: progress.lessonsDone,
    chestsOpened: progress.chestsOpened,
  });
  const n = LEVELS.indexOf(level) + 1;
  // La unidad en curso: la primera sin terminar, o la última si ya terminó todas.
  const firstOpen = path.findIndex((entry) => !entry.complete);
  const currentIndex = firstOpen === -1 ? path.length - 1 : firstOpen;
  const current = path[currentIndex]?.unit;

  return (
    <div className={styles.world} data-testid={`world-screen-${level}`}>
      <Link className={styles.back} to="/aprender">
        <span aria-hidden="true">←</span> {t('worlds.title')}
      </Link>
      <section
        className={`${styles.header} ${INK_TEXT.has(level) ? styles.ink : ''}`}
        style={{ ['--level' as string]: `var(--level-${level.toLowerCase()})` } as CSSProperties}
        aria-label={`${t('worlds.world', { n })} · ${level}`}
      >
        <b className={styles.kicker}>{t('worlds.world', { n })}</b>
        <h1 className={styles.code}>{level}</h1>
        {current && (
          <p className={styles.unitLine}>
            {t('world.unitOf', {
              x: currentIndex + 1,
              y: path.length,
              name: localized(current.name, current.en?.name),
            })}
          </p>
        )}
      </section>
      <UnitPath
        path={path}
        lessonHref={(unitId, lessonId) => `/mundo/${level}/leccion/${unitId}/${lessonId}`}
      />
    </div>
  );
}
