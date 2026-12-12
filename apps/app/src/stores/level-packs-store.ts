import { LEVELS, LevelPackSchema, type Level, type LevelPack } from '@linguapop/content';
import type { LevelPackRemote, PackStore } from '@linguapop/domain';
import { createStore, type StoreApi } from 'zustand/vanilla';

/**
 * Niveles abiertos para la persona. Provisional: hasta que el servidor los derive, solo A1. Vive
 * solo aquí para que esa derivación lo reemplace sin tocar el resto del almacén.
 */
export const OPEN_LEVELS: readonly Level[] = ['A1'];

/**
 * Estado del paquete de un nivel: cerrado (no se baja), abierto sin paquete, bajando, guardado y
 * listo, o con error (lo bajado no pasó la validación y no hay nada guardado).
 */
export type PackStatus = 'locked' | 'missing' | 'downloading' | 'ready' | 'error';

export type LevelPacksState = {
  status: Record<Level, PackStatus>;
  /** Versión guardada de cada nivel listo. */
  versions: Partial<Record<Level, number>>;
  /** Niveles listos con una versión nueva sin bajar (con ahorro de datos solo se baja al tocar). */
  updates: Partial<Record<Level, boolean>>;
  /**
   * Contenido ya validado de cada nivel listo, en memoria, para que el mundo y la lección lo lean de
   * forma síncrona y sin red.
   */
  packs: Partial<Record<Level, LevelPack>>;
  /** Ya se leyó lo guardado en el dispositivo (antes, un nivel sin `ready` puede estar guardado). */
  loaded: boolean;
  /** Lee lo guardado en el dispositivo y pide almacenamiento persistente (una vez). */
  load: () => Promise<void>;
  /** Consulta la versión vigente de cada nivel abierto y baja lo que falte o sea nuevo. Nunca lanza. */
  refresh: () => Promise<void>;
  /** Baja ya el paquete de un nivel abierto (botón «Descargar»). Nunca lanza. */
  download: (level: Level) => Promise<void>;
};

export type LevelPacksStore = StoreApi<LevelPacksState>;

export type LevelPacksOptions = {
  packs: PackStore;
  remote: LevelPackRemote;
  openLevels?: readonly Level[];
  /** Pide al navegador que no borre lo guardado (`navigator.storage.persist`). */
  persist?: () => Promise<boolean>;
  /** Si el dispositivo pidió ahorrar datos no se baja nada solo, como con los clips. */
  saveData?: () => boolean;
  log?: (message: string) => void;
};

export function browserPersist(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return Promise.resolve(false);
  }
  return navigator.storage.persist().catch(() => false);
}

export function browserSaveData(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true
  );
}

function initialStatus(open: readonly Level[]): Record<Level, PackStatus> {
  return Object.fromEntries(
    LEVELS.map((level) => [level, open.includes(level) ? 'missing' : 'locked']),
  ) as Record<Level, PackStatus>;
}

/** Un paquete guardado o bajado sirve solo si pasa el esquema y es del nivel pedido. */
function validPack(level: Level, content: unknown): LevelPack | null {
  const parsed = LevelPackSchema.safeParse(content);
  return parsed.success && parsed.data.level === level ? (parsed.data as LevelPack) : null;
}

/**
 * Paquetes de los niveles abiertos en el dispositivo (AD-17). Lo guardado es caché: lo que falte se
 * vuelve a bajar. Un paquete inválido o una descarga fallida nunca reemplaza lo guardado.
 */
export function createLevelPacksStore({
  packs,
  remote,
  openLevels = OPEN_LEVELS,
  persist = browserPersist,
  saveData = browserSaveData,
  log = (m) => console.warn(m),
}: LevelPacksOptions): LevelPacksStore {
  let persistAsked = false;
  const inFlight = new Map<Level, Promise<void>>();

  return createStore<LevelPacksState>((set, get) => {
    /**
     * Cambia el estado de un nivel. Con `saved` (versión y contenido validado) lo deja listo en
     * memoria y salda la actualización pendiente, salvo con `keepUpdate` (lo guardado sigue igual
     * porque la descarga falló); un estado que no es `ready` suelta el contenido.
     */
    const setStatus = (
      level: Level,
      status: PackStatus,
      saved?: { version: number; pack: LevelPack },
      keepUpdate = false,
    ) =>
      set((s) => {
        const nextPacks = { ...s.packs };
        if (saved) nextPacks[level] = saved.pack;
        else if (status !== 'ready') delete nextPacks[level];
        return {
          status: { ...s.status, [level]: status },
          versions: saved ? { ...s.versions, [level]: saved.version } : s.versions,
          // Guardar una versión nueva salda la actualización pendiente.
          updates: saved && !keepUpdate ? { ...s.updates, [level]: false } : s.updates,
          packs: nextPacks,
        };
      });

    /** Lo guardado de un nivel, si sigue siendo válido. */
    async function stored(level: Level): Promise<{ version: number; pack: LevelPack } | null> {
      const found = await packs.get(level).catch(() => null);
      const pack = found ? validPack(level, found.content) : null;
      return found && pack ? { version: found.version, pack } : null;
    }

    async function fetchAndSave(
      level: Level,
      saved: { version: number; pack: LevelPack } | null,
    ): Promise<void> {
      const current = saved?.version ?? null;
      if (current === null) setStatus(level, 'downloading');
      // Lo que queda si algo falla: lo guardado sigue listo; sin nada, falta.
      const fallback = () =>
        saved ? setStatus(level, 'ready', saved, true) : setStatus(level, 'missing');
      let snapshot;
      try {
        snapshot = await remote.latest(level);
      } catch {
        fallback();
        return;
      }
      if (!snapshot || (current !== null && snapshot.version <= current)) {
        fallback();
        return;
      }
      const pack = validPack(level, snapshot.content);
      if (!pack) {
        log(`Paquete ${level} v${snapshot.version} descartado: no pasa la validación`);
        if (saved) setStatus(level, 'ready', saved, true);
        else setStatus(level, 'error');
        return;
      }
      try {
        await packs.put(level, { version: snapshot.version, content: snapshot.content });
      } catch {
        fallback();
        return;
      }
      setStatus(level, 'ready', { version: snapshot.version, pack });
    }

    /** Una sola descarga por nivel a la vez. */
    function once(level: Level, run: () => Promise<void>): Promise<void> {
      const running = inFlight.get(level);
      if (running) return running;
      const task = run()
        .catch(() => undefined)
        .finally(() => inFlight.delete(level));
      inFlight.set(level, task);
      return task;
    }

    return {
      status: initialStatus(openLevels),
      versions: {},
      updates: {},
      packs: {},
      loaded: false,

      async load() {
        if (!persistAsked) {
          persistAsked = true;
          void persist().catch(() => false);
        }
        await Promise.all(
          openLevels.map(async (level) => {
            const saved = await stored(level);
            if (saved !== null && get().status[level] !== 'ready') {
              setStatus(level, 'ready', saved);
            }
          }),
        );
        if (!get().loaded) set({ loaded: true });
      },

      async refresh() {
        if (!remote.available()) return;
        await Promise.all(
          openLevels.map((level) =>
            once(level, async () => {
              const saved = await stored(level);
              if (saved === null && get().status[level] === 'ready') {
                // El sistema lo borró mientras la app estaba abierta.
                setStatus(level, 'missing');
              }
              let published;
              try {
                published = await remote.latestVersion(level);
              } catch {
                return; // sin red: se usa lo guardado
              }
              if (published === null) return;
              if (saved !== null && published <= saved.version) {
                setStatus(level, 'ready', saved);
                return;
              }
              if (saveData()) {
                // Con ahorro de datos solo se baja al tocar «Descargar» o «Actualizar».
                if (saved !== null) {
                  setStatus(level, 'ready', saved);
                  set((s) => ({ updates: { ...s.updates, [level]: true } }));
                }
                return;
              }
              await fetchAndSave(level, saved);
            }),
          ),
        );
      },

      async download(level) {
        if (!openLevels.includes(level) || !remote.available()) return;
        await once(level, async () => fetchAndSave(level, await stored(level)));
      },
    };
  });
}

/**
 * Baja los paquetes solo con el interruptor encendido (AD-23), también si se enciende después, y
 * vuelve a intentarlo al recuperar la conexión. Devuelve cómo parar.
 */
export function startLevelPacks(
  flag: {
    getState(): { enabled: boolean };
    subscribe(l: (s: { enabled: boolean }) => void): () => void;
  },
  packs: LevelPacksStore,
  connectivity?: {
    getState(): { online: boolean };
    subscribe(l: (s: { online: boolean }) => void): () => void;
  },
): () => void {
  let started = false;
  const start = () => {
    if (started || !flag.getState().enabled) return;
    started = true;
    void packs
      .getState()
      .load()
      .then(() => packs.getState().refresh())
      .catch(() => undefined);
  };
  start();
  const stops = [flag.subscribe(start)];
  if (connectivity) {
    let wasOnline = connectivity.getState().online;
    stops.push(
      connectivity.subscribe(({ online }) => {
        // Si el interruptor se apagó después de arrancar, ya no se consulta nada.
        if (online && !wasOnline && started && flag.getState().enabled) {
          void packs.getState().refresh();
        }
        wasOnline = online;
      }),
    );
  }
  return () => stops.forEach((stop) => stop());
}
