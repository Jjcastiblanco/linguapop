import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserExamAudio } from './exam-audio';

/** Un `Audio` falso: registra lo que se le pide y deja disparar sus eventos. */
class AudioFalso {
  static creados: AudioFalso[] = [];
  src = '';
  playbackRate = 1;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onplaying: (() => void) | null = null;
  play = vi.fn(async () => undefined);
  pause = vi.fn();
  constructor() {
    AudioFalso.creados.push(this);
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  AudioFalso.creados = [];
});

describe('reproductor del audio de la escucha', () => {
  it('desbloquea un solo elemento en el toque y luego le asigna la URL firmada, sin crossOrigin', async () => {
    vi.stubGlobal('Audio', AudioFalso);
    const player = browserExamAudio();
    player.unlock();
    expect(AudioFalso.creados).toHaveLength(1);
    const el = AudioFalso.creados[0]!;
    expect(el.src).toMatch(/^data:audio\/wav;base64,/);
    expect(el.play).toHaveBeenCalledTimes(1);
    const sonando = player.play('https://x.test/a.mp3?token=t', 1);
    expect(AudioFalso.creados).toHaveLength(1);
    expect(el.src).toBe('https://x.test/a.mp3?token=t');
    expect(el).not.toHaveProperty('crossOrigin');
    el.onended?.();
    expect(await sonando).toBe('ended');
  });

  it('stop corta lo que suena; un error de carga rechaza', async () => {
    vi.stubGlobal('Audio', AudioFalso);
    const player = browserExamAudio();
    player.unlock();
    const el = AudioFalso.creados[0]!;
    const sonando = player.play('https://x.test/a.mp3', 1);
    player.stop();
    expect(await sonando).toBe('stopped');
    expect(el.pause).toHaveBeenCalled();
    const roto = player.play('https://x.test/b.mp3', 1);
    el.onerror?.();
    await expect(roto).rejects.toThrow();
  });

  it('si no empieza a sonar a tiempo, falla; si empezó, no', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Audio', AudioFalso);
    const player = browserExamAudio({ startTimeoutMs: 1000 });
    player.unlock();
    const el = AudioFalso.creados[0]!;
    const colgado = player.play('https://x.test/a.mp3', 1);
    const fallo = expect(colgado).rejects.toThrow(/no empezó/);
    await vi.advanceTimersByTimeAsync(1000);
    await fallo;
    expect(el.pause).toHaveBeenCalled();
    const sonando = player.play('https://x.test/b.mp3', 1);
    el.onplaying?.();
    await vi.advanceTimersByTimeAsync(5000);
    el.onended?.();
    expect(await sonando).toBe('ended');
  });
});
