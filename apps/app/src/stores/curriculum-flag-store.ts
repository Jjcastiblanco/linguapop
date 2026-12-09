import type { FeatureFlags, LocalStore } from '@linguapop/domain';
import { createStore, type StoreApi } from 'zustand/vanilla';

export const CURRICULUM_FLAG_KEY = 'linguapop:curriculo-nuevo:v1';
/** La clave del interruptor en la base (`feature_flags.key`). */
export const CURRICULUM_FLAG = 'curriculo_nuevo';

/**
 * Interruptor «currículo nuevo» (AD-23). La app elige el currículo solo por el último valor
 * conocido: se lee guardado al abrir y se vuelve a preguntar al servidor al arrancar y al cambiar
 * de cuenta. Sin red o sin servidor se conserva el último valor; sin ninguno guardado, apagado.
 */
export type CurriculumFlagState = {
  enabled: boolean;
  /** Lee el último valor guardado en el dispositivo. */
  load: () => Promise<void>;
  /** Pregunta al servidor; si responde, guarda y publica el valor. Nunca lanza. */
  refresh: () => Promise<void>;
};

export type CurriculumFlagStore = StoreApi<CurriculumFlagState>;

function readSaved(raw: string | null): boolean | null {
  if (raw === null) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === 'boolean' ? v : null;
  } catch {
    return null;
  }
}

export function createCurriculumFlagStore(
  local: LocalStore,
  flags: FeatureFlags,
): CurriculumFlagStore {
  // Una respuesta del servidor manda sobre lo guardado, aunque `load` termine después.
  let answered = false;
  // Solo cuenta la respuesta de la consulta más reciente (al cambiar de cuenta pueden cruzarse).
  let latest = 0;
  return createStore<CurriculumFlagState>((set) => ({
    enabled: false,
    async load() {
      const saved = readSaved(await local.get(CURRICULUM_FLAG_KEY).catch(() => null));
      if (!answered && saved !== null) set({ enabled: saved });
    },
    async refresh() {
      if (!flags.available()) return;
      const request = ++latest;
      let enabled: boolean;
      try {
        enabled = await flags.enabled(CURRICULUM_FLAG);
      } catch {
        return; // sin red o con error: se conserva el último valor
      }
      if (request !== latest) return;
      answered = true;
      set({ enabled });
      await local.set(CURRICULUM_FLAG_KEY, JSON.stringify(enabled)).catch(() => undefined);
    },
  }));
}

/** Vuelve a preguntar cada vez que la sesión se abre, se cierra o cambia; devuelve cómo parar. */
export function startCurriculumFlagRefresh(
  auth: { subscribe(listener: () => void): () => void },
  store: CurriculumFlagStore,
): () => void {
  return auth.subscribe(() => void store.getState().refresh());
}
