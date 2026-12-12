/**
 * Versión mínima de la app (AD-36): el servidor publica por entorno la versión de cliente más vieja
 * que acepta. Una app por debajo se bloquea y deja de enviar eventos.
 */
export interface ClientVersionRemote {
  /** Hay un servidor al que preguntar. */
  available(): boolean;
  /**
   * La versión mínima vigente, o `null` si la respuesta no es un entero. Lanza si no se pudo
   * preguntar (sin red, error, función ausente).
   */
  minimum(): Promise<number | null>;
}
