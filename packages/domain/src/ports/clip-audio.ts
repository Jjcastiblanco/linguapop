import type { AudioSpeed, RemoteAudio } from '@linguapop/content';
import type { PackLevel } from './level-pack-remote';

/** Una línea de un clip o una frase de un video: lo que se dice, con qué voz y a qué velocidad (`normal` si falta). */
export type ClipLineAudio = { text: string; voice: string; speed?: AudioSpeed };

/**
 * El audio de los clips de los paquetes. Suena solo lo grabado: a diferencia de `Speech`, nunca cae a
 * la voz del sistema ni a otra voz, porque quién habla es parte del ejercicio.
 */
export interface ClipAudio {
  /**
   * El audio que publica el paquete de un nivel (sin él, ese nivel ya no pide nada). Se guarda en
   * segundo plano salvo con ahorro de datos, y nunca quita el del curso ni el de otro nivel. El
   * británico (`audioGb`) solo se guarda si se eligió ese acento.
   */
  use(level: PackLevel, audio: RemoteAudio | undefined, audioGb?: RemoteAudio): void;
  /** Vuelve a intentar lo que quedó sin guardar (al volver la red). */
  retry(): void;
  /** ¿Están todas las líneas en el dispositivo? */
  saved(lines: readonly ClipLineAudio[]): Promise<boolean>;
  /** Guarda ya las líneas (botón «Descargar», también con ahorro de datos); dice si quedaron todas. */
  download(lines: readonly ClipLineAudio[]): Promise<boolean>;
  /** Suena una línea hasta acabar (`ended`) o hasta que se corta (`stopped`); lanza si no puede sonar. */
  play(line: ClipLineAudio): Promise<'ended' | 'stopped'>;
  stop(): void;
  /** Avisa cuando cambia lo guardado; devuelve cómo dejar de escuchar. */
  subscribe(listener: () => void): () => void;
}
