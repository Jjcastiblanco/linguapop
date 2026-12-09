/**
 * Interruptores remotos (AD-23): el servidor responde si una clave está encendida para la sesión
 * actual (valor global del entorno o encendido anticipado de la cuenta). Sin sesión, solo el global.
 */
export interface FeatureFlags {
  /** Hay un servidor al que preguntar. */
  available(): boolean;
  /** ¿Está encendida `key` para la sesión actual? Lanza si no se pudo preguntar (sin red, error). */
  enabled(key: string): Promise<boolean>;
}
