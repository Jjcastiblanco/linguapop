import type { Accent } from '@linguapop/content';

/** Cómo va el audio británico en este dispositivo. */
export type AccentAudioStatus = {
  /** ¿Lo trae el contenido que tiene la app? Sin él, todo suena en americano aunque se elija. */
  available: boolean;
  /** Grabaciones que hay y cuántas ya están guardadas. */
  total: number;
  saved: number;
  /** Tamaño aproximado de todas, en megabytes. */
  sizeMb: number;
  downloading: boolean;
  /** El curso en uso aún no trae el británico, aunque algún nivel sí: llega al volver a abrir la app. */
  courseMissing: boolean;
};

/**
 * El acento con el que habla la app. Las grabaciones americanas vienen con ella; las británicas se
 * bajan solo si se elige ese acento, y volver al americano no necesita red.
 */
export interface AccentAudio {
  /** Fija el acento elegido; con `gb` guarda sus grabaciones de fondo, salvo con ahorro de datos. */
  choose(accent: Accent): void;
  /** El acento con el que suena la app ahora: el elegido, si el contenido lo trae. */
  current(): Accent;
  /** El mismo objeto mientras nada cambie. */
  status(): AccentAudioStatus;
  /** Baja lo que falta porque la persona lo pidió, también con ahorro de datos. */
  download(): void;
  /** Vuelve a intentar lo que quedó sin guardar (al volver la red). */
  retry(): void;
  /** Avisa cuando cambia el estado; devuelve cómo dejar de escuchar. */
  subscribe(listener: () => void): () => void;
}
