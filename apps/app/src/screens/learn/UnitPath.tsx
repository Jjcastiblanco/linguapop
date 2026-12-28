import type { Video } from '@linguapop/content';
import { rollChestReward, type PathUnit } from '@linguapop/domain';
import { Fragment, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router';
import { useServices } from '../../composition/context';
import { localized, t } from '../../i18n';
import { Confetti } from '../../ui/Confetti';
import { Modal } from '../../ui/Modal';
import styles from './LearnScreen.module.css';

/** Desplazamientos horizontales del zigzag, que se repiten a lo largo de todo el camino. */
const ZIGZAG = [0, 46, 64, 46, 0, -46, -64, -46];

type Reward = { unitName: string; gems: number; xp: number };

type Props = {
  /** Unidades con el estado de cada lección y cofre (`learningPath`). */
  path: PathUnit[];
  /** Ruta que abre una lección. */
  lessonHref: (unitId: string, lessonId: string) => string;
  /** Ruta que abre un clip; sin ella el camino no muestra clips. */
  clipHref?: (unitId: string, clipId: string) => string;
  /** Ruta que abre un video, o `null` si está oculto; sin ella el camino no muestra videos. */
  videoHref?: (unitId: string, video: Video) => string | null;
  /** Muestra «Saltar» (prueba de la unidad) en las unidades sin terminar. */
  skip?: boolean;
  /**
   * Porcentaje de avance de una lección hecha, que se ve debajo de su nodo (mundo del currículo
   * nuevo). Sin esta función, como el camino de siempre, no se muestra.
   */
  lessonPercent?: (unit: PathUnit['unit'], lesson: PathUnit['lessons'][number]['lesson']) => number;
};

/**
 * Camino de unidades: banda de cada unidad, nodos de lección en zigzag y cofre al final. Lo usan el
 * camino de siempre y el mundo de un nivel del currículo nuevo. Al abrir, la lección actual se
 * centra en pantalla; el cofre listo se abre aquí mismo (`chest_opened@1`).
 */
export function UnitPath({
  path,
  lessonHref,
  clipHref,
  videoHref,
  skip = false,
  lessonPercent,
}: Props) {
  const { composition, progress: store } = useServices();
  const navigate = useNavigate();
  const [reward, setReward] = useState<Reward | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    root.current
      ?.querySelector('[data-status="current"]')
      ?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, []);

  async function openChest(unit: PathUnit['unit']) {
    const { gems, xp } = rollChestReward(composition.random);
    await store
      .getState()
      .record([{ type: 'chest_opened@1', payload: { unitId: unit.id, gems, xp } }]);
    composition.sound.play('win');
    setReward({ unitName: localized(unit.name, unit.en?.name), gems, xp });
  }

  let k = 0;
  return (
    <div ref={root}>
      {path.map((entry, unitIndex) => {
        const { unit } = entry;
        return (
          <section
            key={unit.id}
            className={styles.unit}
            aria-label={localized(unit.name, unit.en?.name)}
            data-testid={`unit-${unit.id}`}
          >
            <div
              className={styles.banner}
              style={{ background: unit.color, boxShadow: `0 5px 0 ${unit.colorDark}` }}
            >
              <div className={styles.bannerEmoji} aria-hidden="true">
                {unit.emoji}
              </div>
              <div className={styles.bannerText}>
                <b>{t('learn.unit', { n: unitIndex + 1 })}</b>
                <h3>{localized(unit.name, unit.en?.name)}</h3>
                <small>{localized(unit.description, unit.en?.description)}</small>
              </div>
              {entry.complete ? (
                <span className={styles.unitDone} role="img" aria-label={t('learn.unit.done')}>
                  ✅
                </span>
              ) : (
                skip && (
                  <Link className={styles.skip} to="/practicar" state={{ placement: unit.id }}>
                    🏁 {t('learn.skip')} <span className={styles.pro}>{t('app.pro')}</span>
                  </Link>
                )
              )}
            </div>

            <div className={styles.path}>
              {entry.lessons.map(({ lesson, status }, i) => {
                const x = ZIGZAG[k++ % ZIGZAG.length]!;
                const style = nodeStyle(unit.color, unit.colorDark, x);
                const percent =
                  status === 'done' && lessonPercent ? lessonPercent(unit, lesson) : null;
                const base =
                  status === 'done'
                    ? t('learn.lesson.done', { n: i + 1 })
                    : status === 'locked'
                      ? t('learn.lesson.locked', { n: i + 1 })
                      : t('learn.lesson', { n: i + 1 });
                const title = lesson.title && localized(lesson.title, lesson.en?.title);
                const label = [
                  base,
                  title,
                  percent !== null && t('learn.lesson.percent', { n: percent }),
                ]
                  .filter(Boolean)
                  .join(', ');
                return (
                  <Fragment key={lesson.id}>
                    <button
                      type="button"
                      className={`${styles.node} ${status === 'current' ? styles.current : ''} `}
                      style={style}
                      data-testid={`node-${lesson.id}`}
                      data-status={status}
                      data-label={t('learn.start')}
                      aria-label={label}
                      disabled={status === 'locked'}
                      onClick={() => navigate(lessonHref(unit.id, lesson.id))}
                    >
                      <span aria-hidden="true">{status === 'done' ? '✓' : unit.emoji}</span>
                      {status === 'done' && (
                        <span className={styles.star} aria-hidden="true">
                          ⭐
                        </span>
                      )}
                      {(title || percent !== null) && (
                        <span
                          className={`${styles.side} ${x < 0 ? styles.sideRight : styles.sideLeft}`}
                          aria-hidden="true"
                        >
                          {title && <span className={styles.lessonTitle}>{title}</span>}
                          {percent !== null && (
                            <span className={styles.percent} data-testid={`percent-${lesson.id}`}>
                              {percent} %
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                    {clipHref &&
                      entry.clips
                        .filter(({ clip }) => clip.afterLessonId === lesson.id)
                        .map(({ clip, status: clipStatus }) => {
                          const title = localized(clip.title, clip.en.title);
                          const clipX = ZIGZAG[k++ % ZIGZAG.length]!;
                          // Es lo que sigue si se acaba de abrir: no frena la lección, pero se anuncia.
                          const next =
                            clipStatus === 'open' &&
                            status === 'done' &&
                            entry.lessons[i + 1]?.status !== 'done' &&
                            entry.chest !== 'opened';
                          return (
                            <button
                              key={clip.id}
                              type="button"
                              className={`${styles.node} ${next ? styles.current : ''}`}
                              style={nodeStyle(unit.color, unit.colorDark, clipX)}
                              data-label={t('clip.start')}
                              data-testid={`clip-${clip.id}`}
                              data-status={clipStatus}
                              data-next={next || undefined}
                              aria-label={t(
                                clipStatus === 'open'
                                  ? 'clip.node'
                                  : clipStatus === 'done'
                                    ? 'clip.node.done'
                                    : 'clip.node.locked',
                                {
                                  title,
                                },
                              )}
                              disabled={clipStatus === 'locked'}
                              onClick={() => navigate(clipHref(unit.id, clip.id))}
                            >
                              <span aria-hidden="true">🎧</span>
                              {clipStatus === 'done' && (
                                <span className={styles.star} aria-hidden="true">
                                  ⭐
                                </span>
                              )}
                              <SideTitle x={clipX}>{title}</SideTitle>
                            </button>
                          );
                        })}
                    {videoHref &&
                      entry.videos
                        .filter(({ video }) => video.afterLessonId === lesson.id)
                        .map(({ video, status: videoStatus }) => {
                          const href = videoHref(unit.id, video);
                          if (!href) return null;
                          const title = localized(video.title, video.en.title);
                          const videoX = ZIGZAG[k++ % ZIGZAG.length]!;
                          return (
                            <button
                              key={video.id}
                              type="button"
                              className={styles.node}
                              style={nodeStyle(unit.color, unit.colorDark, videoX)}
                              data-testid={`video-${video.id}`}
                              data-status={videoStatus}
                              aria-label={t(
                                videoStatus === 'done' ? 'video.node.done' : 'video.node',
                                { title },
                              )}
                              onClick={() => navigate(href)}
                            >
                              <span aria-hidden="true">🎬</span>
                              {videoStatus === 'done' && (
                                <span className={styles.star} aria-hidden="true">
                                  ⭐
                                </span>
                              )}
                              <SideTitle x={videoX}>{title}</SideTitle>
                            </button>
                          );
                        })}
                  </Fragment>
                );
              })}
              <button
                type="button"
                className={`${styles.node} ${entry.chest === 'ready' ? styles.current : ''}`}
                style={nodeStyle('#ffc83a', '#d99a00', ZIGZAG[k++ % ZIGZAG.length]!)}
                data-testid={`chest-${unit.id}`}
                data-status={entry.chest}
                data-label={t('learn.start')}
                aria-label={
                  entry.chest === 'ready'
                    ? t('learn.chest', { unit: localized(unit.name, unit.en?.name) })
                    : entry.chest === 'opened'
                      ? t('learn.chest.opened', { unit: localized(unit.name, unit.en?.name) })
                      : t('learn.chest.locked', { unit: localized(unit.name, unit.en?.name) })
                }
                disabled={entry.chest !== 'ready'}
                onClick={() => void openChest(unit)}
              >
                <span aria-hidden="true">{entry.chest === 'opened' ? '🎉' : '🎁'}</span>
              </button>
            </div>
          </section>
        );
      })}

      {reward && (
        <>
          <Confetti count={60} />
          <Modal
            title={t('learn.chest.title', { unit: reward.unitName })}
            onClose={() => setReward(null)}
          >
            <div className={styles.chestBig} aria-hidden="true">
              🎁
            </div>
            <p className={styles.rewardLine}>
              {t('learn.chest.reward', { gems: reward.gems, xp: reward.xp })}
            </p>
            <button type="button" className={styles.ok} onClick={() => setReward(null)}>
              {t('learn.chest.ok')}
            </button>
          </Modal>
        </>
      )}
    </div>
  );
}

/** El nombre de un clip o un video junto a su nodo, como el de una lección. */
function SideTitle({ x, children }: { x: number; children: string }) {
  return (
    <span
      className={`${styles.side} ${x < 0 ? styles.sideRight : styles.sideLeft}`}
      aria-hidden="true"
    >
      <span className={styles.lessonTitle}>{children}</span>
    </span>
  );
}

function nodeStyle(color: string, dark: string, x: number): CSSProperties {
  return {
    background: color,
    boxShadow: `0 7px 0 ${dark}`,
    transform: `translateX(${x}px)`,
    ['--ring' as string]: color,
  };
}
