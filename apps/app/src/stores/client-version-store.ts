import type { ClientVersionRemote, LocalStore } from '@linguapop/domain';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { CLIENT_VERSION } from '../version';

export const MIN_CLIENT_VERSION_KEY = 'linguapop:version-minima:v1';

/**
 * Versión mínima de la app (AD-36). Como el interruptor (AD-23), la app decide solo por la última
 * mínima conocida: se lee guardada al abrir y se vuelve a preguntar al arrancar y al cambiar de
 * cuenta. Sin red se conserva la última; sin ninguna guardada no se bloquea.
 */
export type ClientVersionState = {
  /** La app está por debajo de la mínima conocida: se muestra «Actualiza LinguaPop». */
  outdated: boolean;
  /**
   * El servidor ya respondió (o falló) en esta sesión, o no hay servidor. Lo guardado no cuenta:
   * una mínima vieja guardada no debe abrir la sincronización antes de saber la nueva.
   */
  known: boolean;
  /** Lee la última mínima guardada en el dispositivo. */
  load: () => Promise<void>;
  /** Pregunta al servidor; si responde un entero, guarda y publica. Nunca lanza. */
  refresh: () => Promise<void>;
};

export type ClientVersionStore = StoreApi<ClientVersionState>;

function readSaved(raw: string | null): number | null {
  if (raw === null) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === 'number' && Number.isInteger(v) ? v : null;
  } catch {
    return null;
  }
}

export function createClientVersionStore(
  local: LocalStore,
  remote: ClientVersionRemote,
  version: number = CLIENT_VERSION,
): ClientVersionStore {
  // Una respuesta del servidor manda sobre lo guardado, aunque `load` termine después.
  let answered = false;
  // Solo cuenta la respuesta de la consulta más reciente (al cambiar de cuenta pueden cruzarse).
  let latest = 0;
  return createStore<ClientVersionState>((set) => ({
    outdated: false,
    // Sin servidor no hay ninguna respuesta que esperar.
    known: !remote.available(),
    async load() {
      const saved = readSaved(await local.get(MIN_CLIENT_VERSION_KEY).catch(() => null));
      // Lo guardado solo decide la pantalla; la sincronización espera la respuesta de esta sesión.
      if (!answered && saved !== null) set({ outdated: saved > version });
    },
    async refresh() {
      if (!remote.available()) {
        set({ known: true }); // sin servidor no hay nada que esperar
        return;
      }
      const request = ++latest;
      let minimum: number | null;
      try {
        minimum = await remote.minimum();
      } catch {
        // Sin red, con error o sin la función: se conserva lo guardado (o no se bloquea).
        if (request === latest) set({ known: true });
        return;
      }
      if (request !== latest) return;
      if (minimum === null) {
        set({ known: true }); // respuesta rara: se conserva lo guardado
        return;
      }
      answered = true;
      set({ known: true, outdated: minimum > version });
      await local.set(MIN_CLIENT_VERSION_KEY, JSON.stringify(minimum)).catch(() => undefined);
    },
  }));
}

/** Vuelve a preguntar cada vez que la sesión se abre, se cierra o cambia; devuelve cómo parar. */
export function startClientVersionRefresh(
  auth: { subscribe(listener: () => void): () => void },
  store: ClientVersionStore,
): () => void {
  return auth.subscribe(() => void store.getState().refresh());
}

/** Lo que la sincronización necesita saber: si puede enviar y traer eventos, y cuándo cambia. */
export type SyncGate = {
  canSync(): boolean;
  subscribe(listener: () => void): () => void;
};

/** Se sincroniza solo con una mínima conocida que esta app cumple. */
export function clientVersionGate(store: ClientVersionStore): SyncGate {
  const canSync = () => {
    const s = store.getState();
    return s.known && !s.outdated;
  };
  return {
    canSync,
    subscribe(listener) {
      let was = canSync();
      return store.subscribe(() => {
        const now = canSync();
        if (now !== was) {
          was = now;
          listener();
        }
      });
    },
  };
}
