import type { ProgressEvent } from '../events';

/** Qué hizo el servidor con los eventos enviados. Un id repetido cuenta como aceptado. */
export type PushOutcome = {
  accepted: string[];
  /** El servidor los rechazó de forma definitiva (AD-7): no se reintentan y no cuentan. */
  rejected: string[];
};

/**
 * Lo que trae una pasada de `pull`. `cursor` es la hora del servidor (`received_at`) más reciente
 * que se ha visto, que la siguiente pasada pasa como `since`: si no llegó ningún evento nuevo es el
 * mismo `since`, y es nulo solo cuando tampoco había `since`.
 */
export type PullResult = {
  /** Eventos aceptados que esta versión entiende, también los de otros dispositivos. */
  events: ProgressEvent[];
  /** Ids de los eventos que el servidor guardó como rechazados (AD-7): no cuentan. */
  rejected: string[];
  cursor: string | null;
  /**
   * Cuándo borró la cuenta todo su progreso por última vez (`profiles.progress_reset_at`), o nulo si
   * nunca. Lo ocurrido hasta entonces ya no está en el servidor: el dispositivo lo descarta.
   */
  resetAt: string | null;
};

/** Cómo terminó borrar el progreso de la cuenta en el servidor. Si falla, no se borró nada. */
export type EraseResult = { kind: 'ok' } | { kind: 'failed'; reason: 'network' | 'error' };

/**
 * Copia del progreso en el servidor (AD-6, AD-7). Solo conoce los eventos de la cuenta con la
 * sesión abierta. Si no hay red o el servidor no responde, lanza: los eventos siguen pendientes.
 */
export interface ProgressRemote {
  /** Hay un servidor configurado. */
  available(): boolean;
  /** Envía eventos de forma idempotente: reenviar un id ya guardado no lo duplica. */
  push(events: readonly ProgressEvent[]): Promise<PushOutcome>;
  /**
   * Lo que el servidor recibió de la cuenta desde `since` (con un pequeño solape que cubre las
   * escrituras que confirman fuera de orden); sin `since`, todo. Repetir un evento es inocuo: el
   * cliente lo ignora por su id.
   */
  pull(since: string | null): Promise<PullResult>;
  /**
   * Borra todos los eventos de la cuenta (también los del servidor) y pone en 0 su XP de la liga de
   * esta semana. Desde entonces el servidor rechaza para siempre los eventos ocurridos antes, aunque
   * otra pestaña o dispositivo los reenvíe. No lanza: dice si falló por la red o por otra causa.
   */
  erase(): Promise<EraseResult>;
}
