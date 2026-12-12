/** Código de un nivel del currículo, en mayúscula como en contenido, eventos y tablas. */
export type PackLevel = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';

/** Un paquete de nivel publicado, tal como llega del servidor y sin validar. */
export type LevelPackSnapshot = { version: number; content: unknown };

/**
 * Paquetes por nivel publicados en el servidor (AD-17, AD-19). Solo lectura: cada nivel tiene su
 * puntero `latest`. Si no hay red o el servidor falla, lanza.
 */
export interface LevelPackRemote {
  /** Hay un servidor configurado. */
  available(): boolean;
  /** Solo la versión vigente del nivel (o `null` si no hay ninguna publicada), sin el contenido. */
  latestVersion(level: PackLevel): Promise<number | null>;
  /** El paquete vigente del nivel, o `null` si aún no hay ninguno publicado. */
  latest(level: PackLevel): Promise<LevelPackSnapshot | null>;
}
