import type { Level } from '@linguapop/content';
import {
  completeEvent,
  foldEvents,
  initialProgress,
  type PendingEvent,
  type ProgressContext,
  type ProgressEvent,
  type ProgressState,
  type ProgressUnits,
} from '@linguapop/domain';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { Composition } from '../composition';

export type ProgressStoreState = {
  /** Ya se leyeron los eventos guardados. */
  ready: boolean;
  events: ProgressEvent[];
  /** El estado del estudiante: siempre es el pliegue de `events`. */
  progress: ProgressState;
  /** Lee los eventos guardados y reconstruye el estado; también sirve para releer tras sincronizar. */
  load: () => Promise<void>;
  /** Guarda eventos nuevos (con id, instante y versión) y reconstruye el estado. */
  record: (pending: readonly PendingEvent[]) => Promise<void>;
  /** Reemplaza todo el progreso por estos eventos y reconstruye el estado. */
  importEvents: (events: readonly ProgressEvent[]) => Promise<void>;
  /** Borra todo el progreso. */
  reset: () => Promise<void>;
  /**
   * Unidades del paquete de cada nivel leído (currículo nuevo): las lecciones jugadas desde un mundo
   * se pliegan con ellas. Si cambian, se vuelve a plegar.
   */
  setLevelUnits: (levelUnits: Partial<Record<Level, ProgressUnits>>) => void;
};

export type ProgressStore = StoreApi<ProgressStoreState>;

export type ProgressStoreOptions = {
  /** Se llama tras registrar eventos nuevos (no al cargar, importar ni borrar), con el estado de antes y el de después. */
  onRecorded?: (prev: ProgressState, next: ProgressState) => void;
};

export function createProgressStore(
  c: Composition,
  options: ProgressStoreOptions = {},
): ProgressStore {
  let lastMs = 0;
  let queue: Promise<void> = Promise.resolve();
  /** Eventos que el servidor rechazó: se conservan, pero no cuentan al plegar. */
  let rejectedIds: ReadonlySet<string> = new Set();
  /** Cada evento recibe un instante propio y creciente, así el orden de guardado se conserva al plegar. */
  const stamp = () => (lastMs = Math.max(c.clock.now(), lastMs + 1));
  /** Unidades de los paquetes de niveles ya leídos; se suman al contexto del pliegue. */
  let levelUnits: Partial<Record<Level, ProgressUnits>> = {};
  const context = (): ProgressContext => ({ ...c.progressContext, levelUnits });

  const store: ProgressStore = createStore<ProgressStoreState>((set, get) => {
    /** Toma estos eventos como el progreso actual. */
    const adopt = async (events: ProgressEvent[], extra: { ready?: boolean } = {}) => {
      lastMs = events.reduce((m, e) => Math.max(m, Date.parse(e.occurredAt)), 0);
      rejectedIds = await c.progressSink.rejectedIds();
      set({ events, progress: foldEvents(events, context(), { rejectedIds }), ...extra });
      // La zona horaria decide qué es "hoy": se registra la del dispositivo si cambió.
      if (get().progress.settings.timeZone !== c.timeZone) {
        await get().record([{ type: 'settings_changed@1', payload: { timeZone: c.timeZone } }]);
      }
    };
    return {
      ready: false,
      events: [],
      progress: initialProgress(),
      async load() {
        await adopt(await c.progressSink.readAll(), { ready: true });
      },
      async importEvents(events) {
        await c.progressSink.clear();
        for (const e of events) await c.progressSink.append(e);
        await adopt(await c.progressSink.readAll());
      },
      record(pending) {
        // Los instantes se asignan ya, en orden de llamada; el guardado va en cola para que dos
        // registros seguidos no pisen el estado del otro.
        const nuevos = pending.map((p) =>
          completeEvent(p, { id: c.newId(), nowMs: stamp(), contentVersion: c.contentVersion }),
        );
        const guardado = queue.then(async () => {
          for (const e of nuevos) await c.progressSink.append(e);
          const prev = get().progress;
          const events = [...get().events, ...nuevos];
          const progress = foldEvents(events, context(), { rejectedIds });
          set({ events, progress });
          options.onRecorded?.(prev, progress);
        });
        queue = guardado.catch(() => undefined);
        return guardado;
      },
      async reset() {
        await c.progressSink.clear();
        lastMs = 0;
        rejectedIds = new Set();
        set({ events: [], progress: initialProgress() });
      },
      setLevelUnits(next) {
        const levels = new Set([...Object.keys(levelUnits), ...Object.keys(next)]) as Set<Level>;
        if ([...levels].every((l) => levelUnits[l] === next[l])) return;
        levelUnits = { ...next };
        const { events } = get();
        set({ progress: foldEvents(events, context(), { rejectedIds }) });
      },
    };
  });
  return store;
}
