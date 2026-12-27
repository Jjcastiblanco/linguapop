/** Lo que se mira de un video: su id de YouTube y el tramo, en segundos. */
export type VideoCut = { youtubeId: string; start: number; end: number };

/**
 * Por qué no se puede ver: `gone`, ya no existe o su dueño no deja mostrarlo aquí; `failed`, un fallo que
 * puede pasar al reintentar (red, reproductor o la app sin identificar).
 */
export type VideoFailure = 'gone' | 'failed';

export type VideoEvents = {
  ready: () => void;
  playing: () => void;
  /** Llegó al final del tramo. */
  ended: () => void;
  error: (why: VideoFailure) => void;
};

export type OpenVideo = {
  /** Lleva el video a un segundo y lo pone a sonar: solo tras un toque de la persona. */
  playAt: (second: number) => void;
  pause: () => void;
  /** Lo quita de la pantalla; después no llega ningún aviso. */
  close: () => void;
};

/** Reproductor oficial de YouTube. Mientras no se llame a `open`, la app no se conecta a YouTube. */
export type VideoPlayer = {
  open: (host: HTMLElement, cut: VideoCut & { from?: number }, on: VideoEvents) => OpenVideo;
};

type YtPlayer = {
  destroy(): void;
  pauseVideo(): void;
  playVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
};
type YtEvent = { data: number };
export type YouTubeApi = {
  Player: new (
    element: HTMLElement,
    options: {
      host: string;
      width: string;
      height: string;
      videoId: string;
      playerVars: Record<string, string | number>;
      events: Record<'onReady' | 'onStateChange' | 'onError', (event: YtEvent) => void>;
    },
  ) => YtPlayer;
};

declare global {
  interface Window {
    YT?: YouTubeApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

/** Tiempo que se espera al reproductor antes de ofrecer reintentar. */
export const VIDEO_TIMEOUT_MS = 15_000;
const WATCH_END_MS = 250;
const ENDED = 0;
const PLAYING = 1;
/** Id no válido, video retirado o privado, y no incrustable (dos códigos). */
const GONE: ReadonlySet<number> = new Set([2, 100, 101, 150]);

let api: Promise<YouTubeApi> | null = null;

/** Carga el programa del reproductor una sola vez; si falla, la próxima llamada lo intenta de nuevo. */
export function loadYouTubeApi(): Promise<YouTubeApi> {
  api ??= new Promise<YouTubeApi>((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => resolve(window.YT!);
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => {
      api = null;
      script.remove();
      reject(new Error('no cargó el reproductor de YouTube'));
    };
    document.head.append(script);
  });
  return api;
}

export function createYouTubePlayer({
  referrer = () => window.location.origin,
  load = loadYouTubeApi,
  log = (m) => console.warn(m),
}: {
  /** Con qué dirección se identifica la app ante YouTube; sin ella, el APK recibe el error 153. */
  referrer?: () => string;
  load?: () => Promise<YouTubeApi>;
  log?: (message: string) => void;
} = {}): VideoPlayer {
  return {
    open(host, { youtubeId, start, end, from = start }, on) {
      let player: YtPlayer | null = null;
      let done = false;
      let isReady = false;
      /** Segundo pedido antes de que el reproductor estuviera listo. */
      let wanted: number | null = null;
      let watch: ReturnType<typeof setInterval> | undefined;

      const close = () => {
        done = true;
        clearTimeout(late);
        clearInterval(watch);
        player?.destroy();
        player = null;
        host.replaceChildren();
      };
      const fail = (why: VideoFailure, detail: string) => {
        if (done) return;
        log(`Video ${youtubeId}: ${detail}`);
        close();
        on.error(why);
      };
      const finish = () => {
        if (done) return;
        close();
        on.ended();
      };
      const late = setTimeout(() => fail('failed', 'no cargó a tiempo'), VIDEO_TIMEOUT_MS);

      load().then(
        (yt) => {
          if (done) return;
          // YouTube reemplaza este elemento por su marco: no puede ser uno que dibuje React.
          const slot = document.createElement('div');
          host.replaceChildren(slot);
          player = new yt.Player(slot, {
            host: 'https://www.youtube-nocookie.com',
            width: '100%',
            height: '100%',
            videoId: youtubeId,
            playerVars: {
              start: from,
              end,
              playsinline: 1,
              rel: 0,
              origin: window.location.origin,
              widget_referrer: referrer(),
            },
            events: {
              onReady: () => {
                if (done) return;
                isReady = true;
                clearTimeout(late);
                on.ready();
                if (wanted !== null) playAt(wanted);
              },
              onStateChange: ({ data }) => {
                if (done) return;
                clearInterval(watch);
                if (data === ENDED) return finish();
                if (data !== PLAYING) return;
                on.playing();
                // Tras saltar a un segundo, YouTube deja de respetar `end`: se vigila aquí.
                watch = setInterval(() => {
                  if ((player?.getCurrentTime() ?? 0) >= end) finish();
                }, WATCH_END_MS);
              },
              onError: ({ data }) => fail(GONE.has(data) ? 'gone' : 'failed', `error ${data}`),
            },
          });
        },
        (e: unknown) => fail('failed', e instanceof Error ? e.message : String(e)),
      );

      const playAt = (second: number) => {
        if (!isReady) return void (wanted = second);
        player?.seekTo(second, true);
        player?.playVideo();
      };

      return {
        playAt,
        pause() {
          wanted = null;
          if (isReady) player?.pauseVideo();
        },
        close,
      };
    },
  };
}

/** Sin reproductor (pruebas): nunca se conecta y siempre falla. */
export const unavailableVideoPlayer: VideoPlayer = {
  open(_host, _cut, on) {
    let closed = false;
    queueMicrotask(() => !closed && on.error('failed'));
    return { playAt: () => undefined, pause: () => undefined, close: () => void (closed = true) };
  },
};
