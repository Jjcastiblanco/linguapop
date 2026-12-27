import { AUDIO_KEY_PATTERN, type Accent, type RemoteAudio } from '@linguapop/content';

/** La parte de la API de caché que se usa; las pruebas la reemplazan por una en memoria. */
export type ClipCache = {
  match(url: string): Promise<Response | undefined>;
  put(url: string, response: Response): Promise<void>;
  keys(): Promise<readonly string[]>;
  delete(url: string): Promise<boolean>;
};

export type RemoteClipsOptions = {
  /** Abre la caché de los clips; sin ella (`null`) se reproduce directo desde la red. */
  openCache: () => Promise<ClipCache | null>;
  fetchClip?: typeof fetch;
  /** Convierte lo descargado en una dirección que `Audio` pueda reproducir. */
  objectUrl?: (blob: Blob) => string;
  /** Libera una dirección creada con `objectUrl`. */
  revokeUrl?: (url: string) => void;
  /** Cuántas descargas a la vez al guardar por adelantado, entre todas las fuentes. */
  concurrency?: number;
  /** Espera máxima de un clip pedido para sonar ya; el guardado por adelantado espera más. */
  playTimeoutMs?: number;
  prefetchTimeoutMs?: number;
  /** Si el dispositivo pidió ahorrar datos no se guarda por adelantado. */
  saveData?: () => boolean;
  /**
   * El audio de los paquetes guardados en el dispositivo, estén o no en uso (AD-17): sus archivos no
   * se retiran. Si lanza, no se sabe qué hay guardado y no se retira nada.
   */
  storedAudio?: () => Promise<readonly RemoteAudio[]>;
  log?: (message: string) => void;
};

/** De dónde sale el audio del curso; cada paquete usa el código de su nivel. */
const COURSE = 'curso';

/** Un clip pesa unos 10 KB; el bucket admite 1 MiB: más que eso no es un clip. */
export const MAX_CLIP_BYTES = 1024 * 1024;

/** El audio de una fuente: el americano y, aparte, el británico, que solo se guarda si se eligió. */
type Source = { audio?: RemoteAudio; audioGb?: RemoteAudio };

export const CLIP_CACHE_NAME = 'linguapop-audio-remote-v1';

export function browserClipCache(): Promise<ClipCache | null> {
  if (typeof caches === 'undefined') return Promise.resolve(null);
  return caches
    .open(CLIP_CACHE_NAME)
    .then((cache): ClipCache => ({
      match: (url) => cache.match(url),
      put: (url, response) => cache.put(url, response),
      keys: async () => (await cache.keys()).map((request) => request.url),
      delete: (url) => cache.delete(url),
    }))
    .catch(() => null);
}

/**
 * Los clips de audio que publican el snapshot del curso y los paquetes de nivel y no vienen
 * empaquetados en la app. Todos comparten una caché. Un clip se descarga una vez, se guarda en el
 * dispositivo y suena sin red después. Los nombres son huellas del contenido, así que lo guardado
 * nunca queda viejo: solo se retira lo que ya no menciona ninguna fuente, ni en uso ni guardada. Todo lo que falle (red, caché, un archivo que no es audio) lanza, y quien llama
 * cae a la voz de respaldo.
 */
export function createRemoteClips({
  openCache,
  fetchClip = (...args) => fetch(...args),
  objectUrl = (blob) => URL.createObjectURL(blob),
  revokeUrl = (url) => URL.revokeObjectURL(url),
  concurrency = 6,
  playTimeoutMs = 4000,
  prefetchTimeoutMs = 20000,
  saveData = () =>
    (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData ===
    true,
  storedAudio = async () => [],
  log = (m) => console.warn(m),
}: RemoteClipsOptions) {
  /** El audio en uso de cada fuente (el curso y cada nivel). */
  const sources = new Map<string, Source>();
  let accent: Accent = 'us';
  /** La persona pidió bajar el británico aunque el dispositivo ahorre datos. */
  let britishRequested = false;
  /** Cuántas fuentes están bajando audio británico ahora. */
  let britishRunning = 0;
  /** La dirección de cada clave en uso. */
  let located: ReadonlyMap<string, string> = new Map();
  let cache: Promise<ClipCache | null> | null = null;
  /** Direcciones reproducibles ya creadas, con la dirección de red de la que salieron. */
  const urls = new Map<string, { from: string; playable: string }>();
  const listeners = new Set<() => void>();
  const inFlight = new Map<string, Promise<Blob>>();

  /** Descargas por adelantado en curso y las que esperan su turno. */
  let running = 0;
  const waiting: Array<() => void> = [];
  async function inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (running < concurrency) running++;
    else await new Promise<void>((resolve) => waiting.push(resolve)); // hereda el puesto de quien termina
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  }

  const cacheOf = () => (cache ??= openCache().catch(() => null));
  const clipUrl = (audio: RemoteAudio, key: string) => `${audio.baseUrl}${key}.mp3`;
  const validKeys = (audio: RemoteAudio) => audio.keys.filter((k) => AUDIO_KEY_PATTERN.test(k));
  const changed = () => listeners.forEach((listener) => listener());

  const inUse = (url: string) => {
    const key = url.slice(url.lastIndexOf('/') + 1).replace(/\.mp3$/, '');
    return located.get(key) === url;
  };

  /** Recalcula dónde está cada clave y suelta las direcciones que ya no corresponden. */
  function locate() {
    const next = new Map<string, string>();
    for (const { audio, audioGb } of sources.values()) {
      for (const piece of [audio, audioGb]) {
        if (!piece) continue;
        for (const key of validKeys(piece)) if (!next.has(key)) next.set(key, clipUrl(piece, key));
      }
    }
    located = next;
    for (const [key, { from, playable }] of urls) {
      if (next.get(key) === from) continue;
      revokeUrl(playable);
      urls.delete(key);
    }
  }

  /** Lee el cuerpo sin pasar de `MAX_CLIP_BYTES`: corta en cuanto se excede. */
  async function readLimited(response: Response): Promise<Blob> {
    const declared = Number(response.headers.get('content-length'));
    if (declared > MAX_CLIP_BYTES) throw new Error('el archivo pasa del tamaño de un clip');
    const reader = response.body?.getReader();
    if (!reader) {
      const blob = await response.blob();
      if (blob.size > MAX_CLIP_BYTES) throw new Error('el archivo pasa del tamaño de un clip');
      return blob;
    }
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_CLIP_BYTES) {
        void reader.cancel().catch(() => undefined); // no se espera: en un `clone` solo termina al cancelar las dos ramas
        throw new Error('el archivo pasa del tamaño de un clip');
      }
      chunks.push(value as Uint8Array<ArrayBuffer>);
    }
    return new Blob(chunks, { type: response.headers.get('content-type') ?? '' });
  }

  async function blobOf(url: string, timeoutMs: number): Promise<Blob> {
    const store = await cacheOf();
    const saved = await store?.match(url).catch(() => undefined);
    if (saved) return saved.blob();
    const pending = inFlight.get(url);
    if (pending) return pending;
    const download = (async () => {
      const response = await fetchClip(url, {
        credentials: 'omit',
        signal: AbortSignal.timeout(timeoutMs),
      });
      try {
        if (!response.ok) throw new Error(`clip ${response.status}`);
        const blob = await readLimited(response.clone());
        if (blob.size === 0 || !blob.type.startsWith('audio/')) {
          throw new Error('el archivo no es un clip de audio válido');
        }
        // Sin caché sigue sonando, solo no se guarda.
        await store?.put(url, response).then(changed, () => undefined);
        return blob;
      } catch (error) {
        void response.body?.cancel().catch(() => undefined);
        throw error;
      }
    })().finally(() => inFlight.delete(url));
    inFlight.set(url, download);
    return download;
  }

  /** Se queda con una dirección reproducible de lo bajado, si la clave sigue estando ahí. */
  function remember(key: string, from: string, blob: Blob): string {
    if (located.get(key) !== from) {
      throw new Error('el audio cambió mientras se descargaba el clip');
    }
    const known = urls.get(key);
    if (known) return known.playable;
    const playable = objectUrl(blob);
    urls.set(key, { from, playable });
    return playable;
  }

  /** Retira lo que no menciona ninguna fuente, ni en uso ni guardada en el dispositivo. */
  async function prune(store: ClipCache): Promise<void> {
    let stored: readonly RemoteAudio[];
    let present: readonly string[];
    try {
      [stored, present] = await Promise.all([storedAudio(), store.keys()]);
    } catch {
      return; // no se sabe qué hace falta: mejor que sobre a borrar la voz de un nivel
    }
    const kept = new Set(stored.flatMap((a) => validKeys(a).map((k) => clipUrl(a, k))));
    for (const url of present) {
      // `located` se mira en cada paso: otra fuente pudo registrarse mientras se retiraba.
      if (kept.has(url) || inUse(url)) continue;
      await store.delete(url).catch(() => undefined);
    }
  }

  /** Guarda lo que falta de una fuente que se pueda guardar por adelantado: primero el americano. */
  async function prefetch(id: string, store: ClipCache): Promise<void> {
    if (!saveData()) await prefetchPiece(id, 'audio', store);
    await prefetchBritish(id, store);
  }

  const wantsBritish = () => accent === 'gb' && (britishRequested || !saveData());

  async function prefetchBritish(id: string, store: ClipCache): Promise<void> {
    if (!wantsBritish() || !sources.get(id)?.audioGb) return;
    britishRunning++;
    changed();
    await prefetchPiece(id, 'audioGb', store).finally(() => britishRunning--);
    changed();
  }

  async function prefetchPiece(id: string, piece: keyof Source, store: ClipCache): Promise<void> {
    const mine = sources.get(id);
    const audio = mine?.[piece];
    if (!audio) return;
    const present = new Set(await store.keys().catch((): string[] => []));
    const missing = validKeys(audio).flatMap((key) => {
      const url = located.get(key);
      return url && !present.has(url) ? [{ key, url }] : [];
    });
    const worker = async () => {
      for (;;) {
        const clip = await inTurn(async () => {
          if (sources.get(id) !== mine) return null; // llegó otro audio: lo que queda lo guarda quien lo registró
          if (piece === 'audioGb' && !wantsBritish()) return null; // volvió al americano
          const next = missing.shift();
          if (!next) return null;
          await blobOf(next.url, prefetchTimeoutMs).catch((error: unknown) => {
            log(
              `Clip ${next.key} sin guardar: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
          return next;
        });
        if (!clip) return;
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, missing.length) }, worker));
  }

  async function useSource(id: string, audio?: RemoteAudio, audioGb?: RemoteAudio): Promise<void> {
    const next = audio ?? audioGb;
    if (next) sources.set(id, { audio, audioGb });
    else sources.delete(id);
    locate();
    changed();
    const store = await cacheOf();
    if (!store) return;
    // Con ahorro de datos los clips se guardan al reproducirlos, no por adelantado.
    if (next && saveData() && !wantsBritish()) return;
    await prune(store);
    await prefetch(id, store);
  }

  /** Las direcciones del audio británico de todas las fuentes, sin repetir. */
  const britishUrls = () =>
    new Set(
      [...sources.values()].flatMap(({ audioGb }) =>
        audioGb ? validKeys(audioGb).flatMap((key) => located.get(key) ?? []) : [],
      ),
    );

  async function fetchBritish(): Promise<void> {
    const store = await cacheOf();
    if (store) await Promise.all([...sources.keys()].map((id) => prefetchBritish(id, store)));
  }

  async function isSaved(key: string): Promise<boolean> {
    const url = located.get(key);
    if (!url) return false;
    if (urls.has(key)) return true;
    const store = await cacheOf();
    return (await store?.match(url).catch(() => undefined)) !== undefined;
  }

  return {
    /** Registra el audio del curso, retira lo que ya nadie menciona y guarda por adelantado lo que falta. */
    use: (audio: RemoteAudio | undefined, audioGb?: RemoteAudio) =>
      useSource(COURSE, audio, audioGb),
    /** Lo mismo con el audio del paquete de un nivel, que se suma al del curso y al de los demás. */
    useLevel: (level: string, audio: RemoteAudio | undefined, audioGb?: RemoteAudio) =>
      useSource(level, audio, audioGb),
    /** Elige el acento. Con `gb` guarda sus grabaciones; al volver a `us` deja de bajarlas, sin borrar nada. */
    async setAccent(next: Accent): Promise<void> {
      if (accent === next) return;
      accent = next;
      changed();
      await fetchBritish();
    },
    /** El británico elegido y el contenido lo trae: con eso suena la app. */
    accent: (): Accent => (accent === 'gb' && britishUrls().size > 0 ? 'gb' : 'us'),
    /** Guarda lo que falta del británico; `asked` si lo pidió la persona, aun con ahorro de datos. */
    async fetchBritish(asked = false): Promise<void> {
      britishRequested ||= asked;
      await fetchBritish();
    },
    /**
     * Cuántas grabaciones británicas hay, cuántas están guardadas y si se están bajando. El curso se
     * lee al arrancar: si el guardado es viejo, solo un nivel las trae (`courseMissing`).
     */
    async british(): Promise<{
      total: number;
      saved: number;
      downloading: boolean;
      courseMissing: boolean;
    }> {
      const wanted = britishUrls();
      const store = wanted.size > 0 ? await cacheOf() : null;
      const present = new Set(await store?.keys().catch((): string[] => []));
      return {
        total: wanted.size,
        saved: [...wanted].filter((url) => present.has(url)).length,
        downloading: britishRunning > 0,
        courseMissing: wanted.size > 0 && !sources.get(COURSE)?.audioGb,
      };
    },
    /** Vuelve a intentar lo que falte de los paquetes de nivel; con ahorro de datos, nada. */
    async retryLevels(): Promise<void> {
      const store = await cacheOf();
      if (!store || saveData()) return;
      await Promise.all(
        [...sources.keys()].filter((id) => id !== COURSE).map((id) => prefetch(id, store)),
      );
    },
    has: (key: string) => located.has(key),
    /** ¿Están todas en el dispositivo? */
    saved: async (keys: readonly string[]): Promise<boolean> =>
      (await Promise.all(keys.map(isSaved))).every(Boolean),
    /**
     * Guarda ya estas claves, porque alguien lo pidió. Si el dispositivo no deja guardar, quedan en
     * memoria mientras la app siga abierta. Dice si quedaron todas.
     */
    async save(keys: readonly string[]): Promise<boolean> {
      const store = await cacheOf();
      const pending = [...new Set(keys)];
      let complete = true;
      const worker = async () => {
        for (let key = pending.shift(); key !== undefined; key = pending.shift()) {
          const url = located.get(key);
          try {
            if (!url) throw new Error('clip desconocido');
            const blob = await blobOf(url, prefetchTimeoutMs);
            if (!(await store?.match(url).catch(() => undefined))) remember(key, url, blob);
          } catch {
            complete = false;
          }
        }
      };
      await Promise.all(Array.from({ length: concurrency }, worker));
      changed();
      return complete;
    },
    /** Una dirección reproducible del clip; lanza si no se pudo obtener. */
    async urlOf(key: string): Promise<string> {
      const url = located.get(key);
      if (!url) throw new Error('clip desconocido');
      return urls.get(key)?.playable ?? remember(key, url, await blobOf(url, playTimeoutMs));
    },
    /** Avisa cuando cambia lo que hay guardado; devuelve cómo dejar de escuchar. */
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type RemoteClips = ReturnType<typeof createRemoteClips>;
