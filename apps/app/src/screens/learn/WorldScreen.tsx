import { LEVELS, type Level, type LevelPack } from '@linguapop/content';
import {
  currentLevel,
  freeReview,
  learningPath,
  lessonPercent,
  previousLevel,
} from '@linguapop/domain';
import type { CSSProperties } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { useProgress } from '../../composition/context';
import { localized, t } from '../../i18n';
import { ExamGate } from '../exam/ExamGate';
import { prepPath } from '../exam/modo';
import { useHiddenVideos } from '../video/hidden-videos';
import { currentUnit } from './current-unit';
import { SkillBars } from './SkillBars';
import { UnitPath } from './UnitPath';
import { useWorldPack } from './useWorldPack';
import { INK_TEXT } from './WorldsMap';
import styles from './WorldScreen.module.css';

/**
 * Mundo de un nivel del currículo nuevo (`/mundo/:level`): cabecera del nivel y el camino de
 * unidades y lecciones de su paquete guardado, con la misma regla de apertura que el camino de
 * siempre. Funciona sin red. Si el nivel no está listo o el interruptor está apagado, vuelve al mapa.
 * Con un nivel aprobado inferior, «Ir a un nivel anterior» abre su mundo sin cambiar TU NIVEL ni
 * guardar nada; allí se juega con las mismas reglas. Bajo la cabecera, las barras por habilidad
 * del nivel con qué reforzar. En el mundo de TU NIVEL, «Preparación» (siempre, también sin conexión) y, al final del
 * camino, la puerta del examen.
 */
export function WorldScreen() {
  const world = useWorldPack(useParams().level);
  if (world.kind === 'wait') return null;
  if (world.kind === 'leave') return <Navigate to="/aprender" replace />;
  return <World level={world.level} pack={world.pack} />;
}

function World({ level, pack }: { level: Level; pack: LevelPack }) {
  const progress = useProgress((s) => s.progress);
  const path = learningPath(
    pack.units,
    {
      lessonsDone: progress.lessonsDone,
      chestsOpened: progress.chestsOpened,
      reviews: progress.reviews,
    },
    { open: freeReview(progress) },
  );
  const hidden = useHiddenVideos();
  const n = LEVELS.indexOf(level) + 1;
  const now = currentUnit(path);
  const currentIndex = now?.index ?? 0;
  const current = now?.entry.unit;
  const previous = previousLevel(progress, level);
  const mine = level === currentLevel(progress);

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
        {previous && (
          <Link className={styles.previous} to={`/mundo/${previous}`}>
            {t('world.back')}
          </Link>
        )}
        <SkillBars level={level} units={pack.units} />
      </section>
      {mine && (
        <Link className={styles.prep} to={prepPath(level)}>
          {t('prep.link')} <span aria-hidden="true">→</span>
        </Link>
      )}
      <UnitPath
        path={path}
        lessonHref={(unitId, lessonId) => `/mundo/${level}/leccion/${unitId}/${lessonId}`}
        clipHref={(unitId, clipId) => `/mundo/${level}/clip/${unitId}/${clipId}`}
        videoHref={
          hidden
            ? (unitId, video) =>
                hidden.has(video.youtubeId) ? null : `/mundo/${level}/video/${unitId}/${video.id}`
            : undefined
        }
        lessonPercent={(unit, lesson) => lessonPercent(unit, lesson, progress)}
      />
      {mine && <ExamGate level={level} />}
    </div>
  );
}
