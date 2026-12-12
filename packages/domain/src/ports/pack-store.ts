import type { PackLevel } from './level-pack-remote';

/** Un paquete de nivel guardado en el dispositivo, con la versión publicada de la que viene. */
export type StoredPack = { version: number; content: unknown };

/**
 * Paquetes por nivel guardados en el dispositivo (AD-17). Es una caché, no la verdad: el sistema
 * puede borrarla y la app vuelve a bajar lo que falte. Uno por nivel; guardar reemplaza.
 */
export interface PackStore {
  get(level: PackLevel): Promise<StoredPack | null>;
  put(level: PackLevel, pack: StoredPack): Promise<void>;
}
