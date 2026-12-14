import type { ClipPlayer } from './recorded-speech';

/**
 * Reproductor del audio de la escucha del examen (historia 3). Es un `ClipPlayer` (como la voz pregrabada) con un
 * paso más: `unlock` se llama en el mismo toque, antes de pedir la URL al servidor, y crea y desbloquea el elemento
 * de audio; `play` le asigna la URL firmada cuando llega. Así la reproducción no la bloquea el navegador (o el
 * WebView) por llegar después de una espera de red. No usa la caché de clips ni `crossOrigin`: la URL vence pronto
 * y solo se reproduce.
 */
export type ExamAudioPlayer = ClipPlayer & {
  /** Prepara el audio dentro del gesto de la persona; se llama antes de `play`. */
  unlock(): void;
};

/** WAV de un instante de silencio: desbloquea el elemento sin sonar. */
function silentWav(): string {
  const samples = 8;
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, s: string) =>
    [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  let binary = '';
  bytes.forEach((b) => (binary += String.fromCharCode(b)));
  return `data:audio/wav;base64,${btoa(binary)}`;
}

/** Si el audio no empieza a sonar en este tiempo, `play` falla (red colgada o archivo que no carga). */
export const START_TIMEOUT_MS = 15_000;

export function browserExamAudio({ startTimeoutMs = START_TIMEOUT_MS } = {}): ExamAudioPlayer {
  let audio: HTMLAudioElement | null = null;
  let finish: ((result: 'ended' | 'stopped') => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const settle = (result: 'ended' | 'stopped') => {
    clearTimer();
    const done = finish;
    finish = null;
    done?.(result);
  };
  const stop = () => {
    if (audio) {
      audio.pause();
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
    }
    settle('stopped');
  };
  return {
    unlock() {
      if (audio) return;
      audio = new Audio();
      audio.src = silentWav();
      audio.play().catch(() => undefined);
    },
    stop,
    play(url, playbackRate) {
      stop();
      const el = audio ?? new Audio();
      audio = el;
      el.playbackRate = playbackRate;
      return new Promise((resolve, reject) => {
        const fail = (e: Error) => {
          if (finish !== resolve) return; // ya terminó o se cortó
          clearTimer();
          finish = null;
          el.pause();
          reject(e);
        };
        finish = resolve;
        el.onended = () => settle('ended');
        el.onerror = () => fail(new Error('no se pudo cargar el audio'));
        el.onplaying = clearTimer;
        timer = setTimeout(() => fail(new Error('el audio no empezó a sonar')), startTimeoutMs);
        el.src = url;
        el.play().catch((e: unknown) =>
          fail(e instanceof Error ? e : new Error('no se pudo reproducir el audio')),
        );
      });
    },
  };
}
