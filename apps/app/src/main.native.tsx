// RAMA DE PRUEBA, NO FUSIONAR: reemplaza la app por una página que comprueba si el reproductor oficial
// de YouTube funciona dentro del APK (historia 8, error 153). Sin cuentas, sin Supabase y sin guardar nada.

type Player = {
  destroy(): void;
  pauseVideo(): void;
  playVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setPlaybackRate(rate: number): void;
  getCurrentTime(): number;
};
type PlayerEvent = { data: number };
type YouTubeApi = {
  Player: new (
    id: string,
    options: {
      host?: string;
      width: string;
      height: string;
      videoId: string;
      playerVars: Record<string, string | number>;
      events: Record<string, (event: PlayerEvent) => void>;
    },
  ) => Player;
};
declare global {
  interface Window {
    YT?: YouTubeApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const HOSTS = {
  A: 'https://www.youtube.com',
  B: 'https://www.youtube-nocookie.com',
} as const;
type Variant = keyof typeof HOSTS;
const STATES: Record<number, string> = {
  [-1]: 'sin empezar',
  0: 'terminó',
  1: 'reproduciendo',
  2: 'en pausa',
  3: 'cargando',
  5: 'listo para play',
};
const ERRORS: Record<number, string> = {
  2: 'el enlace no es válido',
  5: 'fallo del reproductor',
  100: 'el video ya no existe',
  101: 'el dueño no deja mostrarlo fuera de YouTube',
  150: 'el dueño no deja mostrarlo fuera de YouTube',
  153: 'la app no se identificó ante YouTube',
};
const SAMPLE = 'M7lc1UVf-VE';

document.getElementById('root')!.innerHTML = `
<style>
  body{margin:0;background:#fff8f0;color:#2b2118;font:17px/1.45 system-ui,sans-serif}
  main{max-width:640px;margin:auto;padding:40px 12px 32px}
  h1{font-size:22px;margin:0 0 8px} p{margin:8px 0}
  button{font:inherit;font-weight:700;min-height:48px;padding:8px 14px;margin:4px 4px 4px 0;border:0;border-radius:12px;background:#ff7a1a;color:#2b1400}
  button.otro{background:#ffe1c7}
  input{font:inherit;width:100%;box-sizing:border-box;min-height:48px;padding:8px;border:2px solid #d9b48f;border-radius:12px}
  #marco{min-height:200px;margin:12px 0;background:#eee} #marco iframe{display:block;width:100%;aspect-ratio:16/9;min-height:200px;border:0}
  #resultado{font-size:20px;font-weight:700;padding:12px;border-radius:12px;background:#eee}
  #resultado.bien{background:#c9f2cf} #resultado.mal{background:#ffd0cc}
  pre{white-space:pre-wrap;font-size:13px;background:#fff;padding:8px;border-radius:8px}
</style>
<main>
  <h1>Prueba de video de YouTube</h1>
  <p>1. Toca «Prueba A» y luego play en el video. 2. Haz lo mismo con «Prueba B».</p>
  <button data-variant="A">Prueba A</button><button data-variant="B">Prueba B</button>
  <div id="marco"></div>
  <p id="resultado" role="status">Todavía sin probar</p>
  <button class="otro" id="salto">Ir al segundo 30</button>
  <button class="otro" id="lento">Más lento</button>
  <button class="otro" id="normal">Velocidad normal</button>
  <p><label for="enlace">Opcional: pega otro enlace de YouTube y repite la prueba A o B.</label></p>
  <input id="enlace" inputmode="url" autocomplete="off" />
  <p>Detalle, para enviar en una captura:</p>
  <pre id="detalle"></pre>
</main>`;

const byId = (id: string) => document.getElementById(id)!;
const link = byId('enlace') as HTMLInputElement;
let player: Player | null = null;
let api: Promise<YouTubeApi> | null = null;
/** Sube con cada prueba: lo que llegue tarde de una anterior no se muestra como de la actual. */
let run = 0;

function log(text: string) {
  byId('detalle').textContent += `${new Date().toLocaleTimeString('es')} ${text}\n`;
}
function result(text: string, kind: '' | 'bien' | 'mal') {
  byId('resultado').textContent = text;
  byId('resultado').className = kind;
}
/** El id de 11 letras de un enlace de YouTube; vacío usa el video de ejemplo de Google. */
function videoId(text: string): string | null {
  if (!text.trim()) return SAMPLE;
  return (
    /(?:v=|youtu\.be\/|embed\/|shorts\/|live\/|^)([\w-]{11})(?:[?&/#]|$)/.exec(text.trim())?.[1] ??
    null
  );
}
function loadApi(): Promise<YouTubeApi> {
  api ??= new Promise<YouTubeApi>((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => resolve(window.YT!);
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => {
      api = null;
      script.remove();
      reject(new Error('no cargó el reproductor'));
    };
    document.head.append(script);
  });
  return api;
}

async function test(variant: Variant) {
  const mine = ++run;
  const id = videoId(link.value);
  player?.destroy();
  player = null;
  if (!id) return result('Ese enlace no parece de YouTube', 'mal');
  result(`Prueba ${variant}: cargando…`, '');
  log(`--- Prueba ${variant}, video ${id}`);
  byId('marco').innerHTML = '<div id="video"></div>';
  let yt: YouTubeApi;
  try {
    yt = await loadApi();
  } catch {
    if (mine === run) result('No hay conexión con YouTube. Revisa internet.', 'mal');
    return;
  }
  if (mine !== run) return;
  let settled = false;
  const late = setTimeout(() => {
    if (mine === run && !settled)
      result(`Prueba ${variant}: FALLÓ, no cargó en 15 segundos`, 'mal');
  }, 15_000);
  player = new yt.Player('video', {
    host: HOSTS[variant],
    width: '100%',
    height: '100%',
    videoId: id,
    playerVars: {
      playsinline: 1,
      rel: 0,
      origin: location.origin,
      widget_referrer: 'https://app.linguapop.mobile',
    },
    events: {
      onReady: () => {
        if (mine !== run) return;
        settled = true;
        clearTimeout(late);
        log('listo');
        result(`Prueba ${variant}: cargó. Ahora toca play en el video.`, '');
      },
      onStateChange: ({ data }) => {
        if (mine !== run) return;
        log(`estado: ${STATES[data] ?? data}`);
        if (data === 1) result(`Prueba ${variant}: PASÓ, el video se reproduce`, 'bien');
        if (data === 0) {
          // Como en la app: al terminar se retira el reproductor y no quedan videos sugeridos.
          player?.destroy();
          player = null;
          byId('marco').textContent = 'El video terminó. Aquí irían las preguntas.';
        }
      },
      onError: ({ data }) => {
        if (mine !== run) return;
        settled = true;
        clearTimeout(late);
        log(`error ${data}`);
        result(`Prueba ${variant}: FALLÓ, error ${data} (${ERRORS[data] ?? 'desconocido'})`, 'mal');
      },
    },
  });
}

document.querySelectorAll<HTMLButtonElement>('[data-variant]').forEach((button) => {
  button.onclick = () => void test(button.dataset.variant as Variant);
});
byId('salto').onclick = () => {
  player?.seekTo(30, true);
  player?.playVideo();
};
byId('lento').onclick = () => player?.setPlaybackRate(0.75);
byId('normal').onclick = () => player?.setPlaybackRate(1);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden || !player) return;
  player.pauseVideo();
  log('pantalla oculta: pausa');
});
log(`origen ${location.origin}`);
log(navigator.userAgent);

export {};
