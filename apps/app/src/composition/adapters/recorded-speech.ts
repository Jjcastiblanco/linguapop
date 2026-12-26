import {
  AMERICAN_FOR,
  audioKey,
  BRITISH_VOICES,
  DEFAULT_VOICE,
  RemoteAudioSchema,
  speedFor,
  type Accent,
  type AudioManifest,
  type RemoteAudio,
} from '@linguapop/content';
import type { ListenOptions, SpeakOptions, Speech } from '@linguapop/domain';
import type { DevicePackStore } from './indexeddb-pack-store';
import { browserClipCache, createRemoteClips, type RemoteClips } from './remote-clips';

/** Reproduce un archivo de audio; `stop` lo corta. */
export type ClipPlayer = {
  /** Termina al acabar (`ended`) o al cortarlo (`stopped`); lanza si no pudo sonar. */
  play(url: string, playbackRate: number): Promise<'ended' | 'stopped'>;
  stop(): void;
};

/** Lo que el adaptador usa del entorno; las pruebas lo reemplazan por uno falso. */
export type RecordingsEnv = {
  /** Las claves con grabación (`audio/manifest.json`); lanza si no se pudo leer. */
  loadManifest(): Promise<readonly string[]>;
  player: ClipPlayer;
  /** Dónde viven los archivos, con la barra final: `/audio/`. */
  baseUrl: string;
  /** Clips que publica el snapshot y no vienen empaquetados; opcional. */
  remote?: Pick<RemoteClips, 'has' | 'urlOf'> & Partial<Pick<RemoteClips, 'saved'>>;
};

/** El audio que publican los paquetes guardados, leído sin validar el resto de su contenido. */
export async function audioOfStoredPacks(packs: DevicePackStore): Promise<RemoteAudio[]> {
  return (await packs.all()).flatMap(({ content }) => {
    const { audio, audioGb } = (content ?? {}) as { audio?: unknown; audioGb?: unknown };
    return [audio, audioGb].flatMap((piece) => {
      const parsed = RemoteAudioSchema.safeParse(piece);
      return parsed.success ? [parsed.data] : [];
    });
  });
}

/** `packs` son los paquetes guardados en el dispositivo: el audio que mencionan no se retira. */
export function browserRecordingsEnv(
  packs: DevicePackStore,
): RecordingsEnv & { remote: RemoteClips } {
  const baseUrl = `${import.meta.env.BASE_URL}audio/`;
  let current: HTMLAudioElement | null = null;
  let finish: ((result: 'ended' | 'stopped') => void) | null = null;
  const stop = () => {
    current?.pause();
    current = null;
    finish?.('stopped');
    finish = null;
  };
  return {
    baseUrl,
    remote: createRemoteClips({
      openCache: browserClipCache,
      storedAudio: () => audioOfStoredPacks(packs),
    }),
    async loadManifest() {
      const response = await fetch(`${baseUrl}manifest.json`);
      if (!response.ok) throw new Error(`manifest ${response.status}`);
      return ((await response.json()) as AudioManifest).keys;
    },
    player: {
      stop,
      play(url, playbackRate) {
        stop();
        const audio = new Audio(url);
        audio.playbackRate = playbackRate;
        audio.preservesPitch = true;
        return new Promise((resolve, reject) => {
          current = audio;
          finish = resolve;
          audio.onended = () => {
            if (current === audio) {
              current = null;
              finish = null;
            }
            resolve('ended');
          };
          audio.onerror = () => reject(new Error('no se pudo cargar el audio'));
          audio.play().catch(reject);
        });
      },
    },
  };
}

/**
 * Voz pregrabada del curso (AD-11): lo que la app dice del curso suena desde archivos generados
 * con anticipación, al instante y sin red una vez guardados. Lo que no tiene grabación (frases
 * libres, un archivo que falta o no carga) lo dice la voz de respaldo `base`, y escuchar siempre
 * es de `base`. El manifiesto se lee una vez al crear el adaptador.
 *
 * Con acento británico suena la grabación británica si ya está en el dispositivo; mientras no, la voz
 * británica del sistema, y si no hay, la grabación americana.
 */
export function withRecordings(
  base: Speech,
  env: RecordingsEnv,
  accent: () => Accent = () => 'us',
): Speech {
  /** Cambia con cada frase y al cancelar: lo que se pidió antes ya no debe sonar. */
  let turn = 0;
  /** La voz del sistema está diciendo algo en británico: se corta antes de que suene una grabación. */
  let systemSpeaking = false;
  let keys: ReadonlySet<string> = new Set();
  const ready = env
    .loadManifest()
    .then((list) => void (keys = new Set(list)))
    .catch(() => undefined); // sin manifiesto, todo lo dice la voz de respaldo

  /** Dice la frase en británico; `null` si aquí no hay con qué y toca el americano. */
  async function speakBritish(
    text: string,
    options: SpeakOptions,
    mine: number,
  ): Promise<boolean | null> {
    const { remote } = env;
    const wanted = options.rate ?? 1;
    const voice = BRITISH_VOICES.find((v) => v === options.voice) ?? BRITISH_VOICES[0];
    const { speed, playbackRate } = speedFor(wanted);
    const candidates = [
      { key: audioKey(text, speed, voice), rate: playbackRate },
      { key: audioKey(text, 'normal', voice), rate: wanted },
      { key: audioKey(text, 'normal', BRITISH_VOICES[0]), rate: wanted },
    ];
    for (const { key, rate } of candidates) {
      if (!remote?.has(key)) continue;
      try {
        if (!(await remote.saved?.([key]))) continue;
        const url = await remote.urlOf(key);
        if (mine !== turn) return false;
        if (systemSpeaking) base.cancel();
        return (await env.player.play(url, rate)) === 'ended';
      } catch {
        if (mine !== turn) return false; // si no, se prueba lo siguiente
      }
    }
    const hasVoice = await base.hasAccentVoice?.('gb').catch(() => false);
    if (mine !== turn) return false;
    if (!hasVoice) return null;
    env.player.stop();
    systemSpeaking = true;
    const spoken = await base.speak(text, options);
    if (mine === turn) systemSpeaking = false;
    return spoken || mine !== turn ? spoken : null;
  }

  return {
    capabilities: () => ({
      canSpeak: keys.size > 0 || base.capabilities().canSpeak,
      canListen: base.capabilities().canListen,
    }),
    async speak(text: string, options: SpeakOptions = {}) {
      const mine = ++turn;
      await ready;
      if (accent() === 'gb') {
        const british = await speakBritish(text, options, mine);
        if (british !== null) return british;
      }
      // Una voz británica sin con qué sonar deja su lugar a una americana: así siguen variando.
      const voice = AMERICAN_FOR[options.voice ?? ''] ?? options.voice;
      const wanted = options.rate ?? 1;
      let { speed, playbackRate } = speedFor(wanted);
      // Lo empaquetado manda; lo que publicó el snapshot completa lo que falta.
      const have = (k: string) => keys.has(k) || (env.remote?.has(k) ?? false);
      let key = audioKey(text, speed, voice);
      if (!have(key) && speed === 'slow') {
        // Las palabras sueltas no tienen versión lenta: se estira la normal.
        key = audioKey(text, 'normal', voice);
        playbackRate = wanted;
        speed = 'normal';
      }
      // Sin la grabación de esa voz suena la voz por defecto del curso.
      if (!have(key) && voice && voice !== DEFAULT_VOICE) {
        key = audioKey(text, speed, DEFAULT_VOICE);
      }
      if (have(key)) {
        try {
          const url = keys.has(key) ? `${env.baseUrl}${key}.mp3` : await env.remote!.urlOf(key);
          return (await env.player.play(url, playbackRate)) === 'ended';
        } catch {
          /* no se pudo reproducir el archivo: se prueba lo empaquetado y, si no, la voz de respaldo */
        }
        if (!keys.has(key)) {
          const packaged = [
            audioKey(text, 'normal', voice),
            audioKey(text, 'normal', DEFAULT_VOICE),
          ].find((k) => keys.has(k));
          if (packaged) {
            try {
              return (await env.player.play(`${env.baseUrl}${packaged}.mp3`, wanted)) === 'ended';
            } catch {
              /* también falló: voz de respaldo */
            }
          }
        }
      }
      return base.speak(text, options);
    },
    listen: (options?: ListenOptions) => base.listen(options),
    cancel() {
      turn++;
      env.player.stop();
      base.cancel();
    },
    ...(base.hasAccentVoice ? { hasAccentVoice: base.hasAccentVoice } : {}),
    ...(base.recognitionPack ? { recognitionPack: base.recognitionPack } : {}),
  };
}
