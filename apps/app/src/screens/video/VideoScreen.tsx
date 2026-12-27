import {
  videoExercises,
  videoVoice,
  type Level,
  type LevelPack,
  type Video,
} from '@linguapop/content';
import { learningPath } from '@linguapop/domain';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import type { OpenVideo, VideoFailure } from '../../composition/adapters/youtube-player';
import { useOnline, useProgress, useServices } from '../../composition/context';
import { localized, t } from '../../i18n';
import { ListeningQuestions } from '../clip/ListeningQuestions';
import { useWorldPack } from '../learn/useWorldPack';
import { hideVideo } from './hidden-videos';
import styles from './VideoScreen.module.css';

/**
 * Un video del mundo de un nivel (`/mundo/:level/video/:unitId/:videoId`), siempre abierto dentro de él.
 * Verlo no da nada ni se registra: es una regla de YouTube. Sus preguntas se pueden responder sin verlo.
 */
export function VideoScreen() {
  const world = useWorldPack(useParams().level);
  if (world.kind === 'wait') return null;
  if (world.kind === 'leave') return <Navigate to="/aprender" replace />;
  return <FindVideo level={world.level} pack={world.pack} />;
}

function FindVideo({ level, pack }: { level: Level; pack: LevelPack }) {
  const { unitId, videoId } = useParams();
  const progress = useProgress((s) => s.progress);
  // Fija el video del momento de abrir: si llega una versión nueva del paquete, el que se ve sigue.
  const pinned = useRef<{ video: Video; after: string | null } | null>(null);
  if (pinned.current?.video.id !== videoId) {
    const entry = learningPath(pack.units, progress).find((u) => u.unit.id === unitId);
    const found = entry?.videos.find((v) => v.video.id === videoId);
    const lesson = entry?.unit.lessons.findIndex((l) => l.id === found?.video.afterLessonId) ?? -1;
    pinned.current =
      (entry &&
        found && {
          video: found.video,
          after: found.prepared
            ? null
            : t('video.after', {
                n: lesson + 1,
                unit: localized(entry.unit.name, entry.unit.en?.name),
              }),
        }) ||
      null;
  }
  const world = `/mundo/${level}`;
  if (!pinned.current) return <Navigate to={world} replace />;
  return <Watch key={pinned.current.video.id} {...pinned.current} exitTo={world} />;
}

type Phase = 'watch' | 'ended' | VideoFailure;

function Watch({
  video,
  after,
  exitTo,
}: {
  video: Video;
  /** Aviso de la lección que conviene hacer antes, si falta. */
  after: string | null;
  exitTo: string;
}) {
  const { composition } = useServices();
  const { clipAudio, accentAudio } = composition;
  const online = useOnline();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>('watch');
  const [ready, setReady] = useState(false);
  const [asking, setAsking] = useState(false);
  /** Desde qué segundo se abre la próxima vez. */
  const [from, setFrom] = useState(video.start);
  /** La frase de «Así suena» que no pudo sonar. */
  const [mute, setMute] = useState<number | null>(null);
  const player = useRef<OpenVideo | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const exercises = useMemo(() => videoExercises(video), [video]);

  /** La voz de la app se calla cuando suena el video, y al salir. */
  const run = useRef(0);
  const hush = useCallback(() => {
    run.current++;
    clipAudio.stop();
  }, [clipAudio]);
  useEffect(() => hush, [hush]);

  const failed = useCallback(
    (why: VideoFailure) => {
      setPhase(why);
      if (why === 'gone') void hideVideo(composition, video.youtubeId);
    },
    [composition, video.youtubeId],
  );
  const ended = useCallback(() => setPhase('ended'), []);

  /** «Oír en el video»: salta si ya está abierto; si no, lo abre en ese segundo. */
  function goTo(second: number) {
    hush();
    frame.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    if (player.current) return player.current.playAt(second);
    setFrom(second);
    setPhase('watch');
  }

  async function saySlowly(i: number) {
    player.current?.pause();
    const mine = ++run.current;
    setMute(null);
    const accents = accentAudio.current() === 'gb' ? (['gb', 'us'] as const) : (['us'] as const);
    for (const accent of accents) {
      try {
        await clipAudio.play({
          text: video.sounds[i]!.en,
          voice: videoVoice(accent),
          speed: 'slow',
        });
        return;
      } catch {
        if (mine !== run.current) return;
      }
    }
    setMute(i);
  }

  if (asking) {
    return (
      <ListeningQuestions
        title={localized(video.title, video.en.title)}
        questions={video.questions}
        exercises={exercises}
        onLeave={() => setAsking(false)}
        onDone={() => navigate(exitTo, { replace: true })}
      />
    );
  }

  // Un corte de red no quita un video ya abierto: puede tener lo que falta por ver.
  const showPlayer = phase === 'watch' && (online || ready);
  const again = (second: number) => {
    setFrom(second);
    setPhase('watch');
  };

  return (
    <div className={styles.screen} data-testid="video-screen">
      <div className={styles.header}>
        <button
          type="button"
          className={styles.close}
          aria-label={t('video.close')}
          onClick={() => navigate(exitTo, { replace: true })}
        >
          ✕
        </button>
        <span className={styles.kicker}>
          <span aria-hidden="true">🎬</span> {t('video.kicker')}
        </span>
      </div>

      <div className={styles.body}>
        <h1>{localized(video.title, video.en.title)}</h1>
        {after && <p className={styles.notice}>{after}</p>}

        <div ref={frame} className={styles.frame}>
          {showPlayer ? (
            <Frame
              video={video}
              from={from}
              title={localized(video.title, video.en.title)}
              handle={player}
              onReady={setReady}
              onPlaying={hush}
              onEnded={ended}
              onError={failed}
            />
          ) : (
            <div className={styles.panel} role="status">
              {phase === 'gone' ? (
                <p>{t('video.gone')}</p>
              ) : !online ? (
                <p>{t('video.offline')}</p>
              ) : phase === 'failed' ? (
                <>
                  <p>{t('video.failed')}</p>
                  <button type="button" className={styles.small} onClick={() => again(from)}>
                    {t('video.retry')}
                  </button>
                </>
              ) : (
                <>
                  <p>{t('video.ended')}</p>
                  <button type="button" className={styles.small} onClick={() => again(video.start)}>
                    {t('video.again')}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <p className={styles.notice}>{t('video.tip')}</p>

        {video.words.length > 0 && (
          <section className={styles.card} aria-label={t('video.words')}>
            <h2>{t('video.words')}</h2>
            <dl className={styles.words}>
              {video.words.map((w) => (
                <div key={w.en}>
                  <dt lang="en">{w.en}</dt>
                  <dd lang="es">{w.es}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}

        {video.sounds.length > 0 && (
          <section className={styles.card} aria-label={t('video.sounds')}>
            <h2>{t('video.sounds')}</h2>
            <p className={styles.notice}>{t('video.sounds.hint')}</p>
            <ul className={styles.sounds}>
              {video.sounds.map((s, i) => (
                <li key={i} data-testid={`video-sound-${i}`}>
                  <p className={styles.apart} lang="en">
                    {s.en.split(/\s+/).map((word, j) => (
                      <span key={j}>{word} </span>
                    ))}
                  </p>
                  <p className={styles.linked}>
                    <span aria-hidden="true">👂</span>{' '}
                    {t('video.sounds.linked', { text: s.linked })}
                  </p>
                  <p className={styles.es} lang="es">
                    {s.es}
                  </p>
                  <div className={styles.buttons}>
                    <button
                      type="button"
                      className={styles.small}
                      aria-label={t('video.sounds.slow.of', { text: s.en })}
                      onClick={() => void saySlowly(i)}
                    >
                      <span aria-hidden="true">🐢</span> {t('video.sounds.slow')}
                    </button>
                    {phase !== 'gone' && (online || ready) && (
                      <button
                        type="button"
                        className={styles.small}
                        aria-label={t('video.sounds.jump.of', { text: s.en })}
                        onClick={() => goTo(s.at)}
                      >
                        <span aria-hidden="true">🎬</span> {t('video.sounds.jump')}
                      </button>
                    )}
                  </div>
                  {mute === i && (
                    <p className={styles.notice} role="alert">
                      {t('clip.error')}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div className={styles.controls}>
        <button type="button" className={styles.action} onClick={() => setAsking(true)}>
          {t('clip.questions')}
        </button>
      </div>
    </div>
  );
}

/** El reproductor oficial: se abre al montarse y se quita al desmontarse. Se detiene al salir de la app. */
function Frame({
  video,
  from,
  title,
  handle,
  onReady,
  onPlaying,
  onEnded,
  onError,
}: {
  video: Video;
  from: number;
  title: string;
  /** Deja aquí el video abierto mientras se pueda manejar. */
  handle: { current: OpenVideo | null };
  onReady: (ready: boolean) => void;
  onPlaying: () => void;
  onEnded: () => void;
  onError: (why: VideoFailure) => void;
}) {
  const { videoPlayer } = useServices().composition;
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opened = videoPlayer.open(
      host.current!,
      { youtubeId: video.youtubeId, start: video.start, end: video.end, from },
      { ready: () => onReady(true), playing: onPlaying, ended: onEnded, error: onError },
    );
    handle.current = opened;
    const hide = () => document.visibilityState === 'hidden' && opened.pause();
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      handle.current = null;
      onReady(false);
      opened.close();
    };
  }, [videoPlayer, video, from, handle, onReady, onPlaying, onEnded, onError]);

  return <div ref={host} className={styles.player} role="group" aria-label={title} />;
}
