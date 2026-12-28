import {
  clipExercises,
  clipGlosses,
  clipSpokenLines,
  clipTokens,
  type Clip,
  type Level,
  type LevelPack,
} from '@linguapop/content';
import { freeReview, learningPath } from '@linguapop/domain';
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { useOnline, useProgress, useServices } from '../../composition/context';
import { interfaceLanguage, localized, t } from '../../i18n';
import { MeaningChip } from '../../ui/Meaning';
import { useWorldPack } from '../learn/useWorldPack';
import { ListeningQuestions } from './ListeningQuestions';
import { SummaryScreen } from './SummaryScreen';
import styles from './ClipScreen.module.css';

/**
 * Un clip del mundo de un nivel (`/mundo/:level/clip/:unitId/:clipId`). Un clip cerrado o que no está
 * en el paquete vuelve al mundo. Oírlo no da XP ni registra nada; al terminarlo se abren sus preguntas.
 */
export function ClipScreen() {
  const world = useWorldPack(useParams().level);
  if (world.kind === 'wait') return null;
  if (world.kind === 'leave') return <Navigate to="/aprender" replace />;
  return <OpenClip level={world.level} pack={world.pack} />;
}

function OpenClip({ level, pack }: { level: Level; pack: LevelPack }) {
  const { unitId, clipId } = useParams();
  const progress = useProgress((s) => s.progress);
  // Fija el clip del momento de abrir: si llega una versión nueva del paquete, lo que suena sigue.
  const pinned = useRef<Clip | null>(null);
  if (pinned.current?.id !== clipId) {
    const found = learningPath(pack.units, progress, { open: freeReview(progress) })
      .find((u) => u.unit.id === unitId)
      ?.clips.find((c) => c.clip.id === clipId);
    pinned.current = found && found.status !== 'locked' ? found.clip : null;
  }
  const world = `/mundo/${level}`;
  if (!pinned.current) return <Navigate to={world} replace />;
  return (
    <Player
      key={pinned.current.id}
      clip={pinned.current}
      level={level}
      hasBritish={!!pack.audioGb}
      exitTo={world}
    />
  );
}

/** `null` mientras se mira si el audio está en el dispositivo; una vez completo, ya no vuelve atrás. */
type Saved = boolean | null;

function Player({
  clip,
  level,
  hasBritish,
  exitTo,
}: {
  clip: Clip;
  level: Level;
  /** ¿Publica el paquete las grabaciones británicas? */
  hasBritish: boolean;
  exitTo: string;
}) {
  const { clipAudio, accentAudio } = useServices().composition;
  const online = useOnline();
  const navigate = useNavigate();
  /** El clip entero suena con el acento que había al abrirlo. */
  const [accent] = useState(() => (hasBritish ? accentAudio.current() : 'us'));
  const lines = useMemo(() => clipSpokenLines(clip, accent), [clip, accent]);
  const [saved, setSaved] = useState<Saved>(null);
  const [download, setDownload] = useState<'idle' | 'running' | 'failed'>('idle');
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [failed, setFailed] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [asking, setAsking] = useState(false);
  const [summing, setSumming] = useState(false);
  /** Oído hasta el final: ahora, o antes si ya se respondió algo. */
  const [heardAll, setHeardAll] = useState(false);
  const exercises = useMemo(() => clipExercises(clip), [clip]);
  const answered = useProgress((s) =>
    exercises.some((e) => s.progress.reviews[e.id] !== undefined),
  );
  /** Con todas las preguntas respondidas se puede escribir el resumen sin repetirlas. */
  const allAnswered = useProgress((s) =>
    exercises.every((e) => s.progress.reviews[e.id] !== undefined),
  );
  const canSum = !!clip.questions?.length && allAnswered;
  const canAsk = !!clip.questions?.length && (heardAll || answered);
  /** Cambia con cada reproducción, pausa o salida: una vuelta anterior ya no sigue. */
  const run = useRef(0);

  useEffect(() => {
    let alive = true;
    const check = () =>
      void clipAudio
        .saved(lines)
        .catch(() => false)
        .then((all) => alive && setSaved((before) => before === true || all));
    check();
    const stop = clipAudio.subscribe(check);
    return () => {
      alive = false;
      stop();
    };
  }, [clipAudio, lines]);

  useEffect(
    () => () => {
      run.current++;
      clipAudio.stop();
    },
    [clipAudio],
  );

  const pause = useCallback(() => {
    run.current++;
    setPlaying(false);
    clipAudio.stop();
  }, [clipAudio]);

  /** Suena desde una línea hasta el final; al pausar, sigue desde el inicio de la línea cortada. */
  async function playFrom(start: number) {
    const mine = ++run.current;
    setPlaying(true);
    setFailed(false);
    try {
      for (let i = start; i < lines.length; i++) {
        setCurrent(i);
        const result = await clipAudio.play(lines[i]!);
        if (mine !== run.current) return;
        if (result === 'stopped') return setPlaying(false);
      }
      setCurrent(0);
      setHeardAll(true);
    } catch {
      if (mine !== run.current) return;
      setFailed(true);
    }
    setPlaying(false);
  }

  async function save() {
    setDownload('running');
    const complete = await clipAudio.download(lines).catch(() => false);
    setDownload(complete ? 'idle' : 'failed');
    if (complete) setSaved(true);
  }

  if (summing) {
    return (
      <SummaryScreen
        clip={clip}
        level={level}
        onLeave={() => setSumming(false)}
        onDone={() => navigate(exitTo, { replace: true })}
      />
    );
  }

  if (asking) {
    return (
      <ListeningQuestions
        title={localized(clip.title, clip.en.title)}
        questions={clip.questions ?? []}
        exercises={exercises}
        onLeave={() => setAsking(false)}
        onSummary={() => {
          setAsking(false);
          setSumming(true);
        }}
        onDone={() => navigate(exitTo, { replace: true })}
      />
    );
  }

  return (
    <div className={styles.screen} data-testid="clip-screen">
      <div className={styles.header}>
        <button
          type="button"
          className={styles.close}
          aria-label={t('clip.close')}
          onClick={() => navigate(exitTo, { replace: true })}
        >
          ✕
        </button>
        <span className={styles.kicker}>
          <span aria-hidden="true">🎧</span> {t('clip.kicker')}
        </span>
        <button
          type="button"
          className={styles.cc}
          aria-pressed={captions}
          aria-label={t('clip.cc')}
          onClick={() => setCaptions((v) => !v)}
        >
          <span aria-hidden="true">CC</span>
        </button>
      </div>

      <div className={styles.body}>
        <h1>{localized(clip.title, clip.en.title)}</h1>
        {captions ? (
          <Captions clip={clip} current={playing || current > 0 ? current : null} />
        ) : (
          <p className={styles.notice}>{t('clip.cc.off')}</p>
        )}
      </div>

      <div className={styles.controls}>
        {canAsk && (
          <button
            type="button"
            className={`${styles.action} ${styles.ask}`}
            onClick={() => {
              pause();
              setAsking(true);
            }}
          >
            {t('clip.questions')}
          </button>
        )}
        {canSum && (
          <button
            type="button"
            className={`${styles.action} ${styles.ask}`}
            onClick={() => {
              pause();
              setSumming(true);
            }}
          >
            {t('summary.open')}
          </button>
        )}
        {saved === true ? (
          <>
            {failed && (
              <p className={styles.notice} role="alert">
                {t('clip.error')}
              </p>
            )}
            <p className={styles.position}>
              {t('clip.line', { n: current + 1, total: lines.length })}
            </p>
            <div className={styles.buttons}>
              <button
                type="button"
                className={styles.repeat}
                aria-label={t('clip.repeat')}
                onClick={() => void playFrom(current)}
              >
                <span aria-hidden="true">↺</span>
              </button>
              <button
                type="button"
                className={styles.action}
                onClick={() => (playing ? pause() : void playFrom(current))}
              >
                {t(playing ? 'clip.pause' : 'clip.play')}
              </button>
            </div>
          </>
        ) : saved === null ? (
          <p className={styles.notice}>{t('clip.checking')}</p>
        ) : (
          <div data-testid="clip-missing">
            <p className={styles.notice} role="status">
              {t('clip.missing')}
              {!online && <> {t('clip.missing.offline')}</>}
            </p>
            {online && download === 'failed' && (
              <p className={styles.notice} role="alert">
                {t('clip.download.failed')}
              </p>
            )}
            {online && (
              <button
                type="button"
                className={styles.action}
                disabled={download === 'running'}
                onClick={() => void save()}
              >
                {t(download === 'running' ? 'clip.downloading' : 'clip.download')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Los subtítulos: cada palabra abre su glosa y el chip muestra el español de todas las líneas. */
function Captions({ clip, current }: { clip: Clip; current: number | null }) {
  const [spanish, setSpanish] = useState(false);
  /** La palabra con la burbuja abierta: `línea:posición`. */
  const [open, setOpen] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const glosses = useMemo(() => clipGlosses(clip), [clip]);
  const names = useMemo(() => new Map(clip.speakers.map((s) => [s.id, s.name])), [clip]);

  useEffect(() => {
    if (current === null) return;
    root.current
      ?.querySelector(`[data-line="${current}"]`)
      ?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [current]);

  return (
    <div ref={root} data-testid="clip-captions">
      <p className={styles.hint}>{t('clip.gloss.hint')}</p>
      {spanish && interfaceLanguage() === 'en' && (
        <p className={styles.lineEs} lang="es">
          {clip.title}
        </p>
      )}
      <div className={styles.lines} id={id}>
        {clip.lines.map((line, i) => (
          <div
            key={i}
            className={`${styles.line} ${current === i ? styles.focus : ''}`}
            data-line={i}
            aria-current={current === i ? 'true' : undefined}
          >
            <b className={styles.speaker}>{names.get(line.speaker)}</b>
            <p lang="en">
              {clipTokens(line.en).map((token, j, tokens) => {
                const glossOf = (word?: string | null) => (word ? glosses.get(word) : undefined);
                const gloss = glossOf(token.word);
                // La puntuación pegada a una palabra va con ella, para que no salte sola de renglón.
                const attached = (text = '') => /^\S*/.exec(text)![0];
                if (!gloss) {
                  const own = glossOf(tokens[j - 1]?.word) ? attached(token.text).length : 0;
                  return token.text.slice(own);
                }
                const next = tokens[j + 1];
                const tail = next && !glossOf(next.word) ? attached(next.text) : '';
                const key = `${i}:${j}`;
                return (
                  <Fragment key={j}>
                    <span className={styles.wordBox}>
                      <button
                        type="button"
                        className={styles.word}
                        aria-expanded={open === key}
                        aria-describedby={open === key ? `${id}-gloss` : undefined}
                        onClick={() => setOpen(open === key ? null : key)}
                      >
                        {token.text}
                      </button>
                      {tail}
                    </span>
                    {open === key && (
                      <span
                        id={`${id}-gloss`}
                        className={styles.gloss}
                        lang="es"
                        role="status"
                        data-testid="clip-gloss"
                      >
                        {gloss}
                      </span>
                    )}
                  </Fragment>
                );
              })}
            </p>
            {spanish && (
              <p className={styles.lineEs} lang="es" data-testid={`clip-line-es-${i}`}>
                {line.es}
              </p>
            )}
          </div>
        ))}
      </div>
      <MeaningChip open={spanish} onToggle={() => setSpanish((v) => !v)} controls={id} />
    </div>
  );
}
