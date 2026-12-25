// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browserExamRecorder, MAX_VOICE_MS } from './exam-recorder';

type Pista = { stop: ReturnType<typeof vi.fn>; onended: (() => void) | null };
let pista: Pista;
let grabador: GrabadorFalso;
let formatos: string[];
let getUserMedia: ReturnType<typeof vi.fn>;

class GrabadorFalso {
  static isTypeSupported = (f: string) => formatos.includes(f);
  state: 'inactive' | 'recording' = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  audio = 'voz';
  constructor(
    _stream: unknown,
    public opciones: { mimeType: string; audioBitsPerSecond: number },
  ) {
    grabador = this;
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob([this.audio]) });
    this.onstop?.();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  formatos = ['audio/webm;codecs=opus', 'audio/mp4'];
  pista = { stop: vi.fn(), onended: null };
  getUserMedia = vi.fn(async () => ({
    getTracks: () => [pista],
    getAudioTracks: () => [pista],
  }));
  vi.stubGlobal('MediaRecorder', GrabadorFalso);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function empezar() {
  const r = await browserExamRecorder().start();
  if (!r.ok) throw new Error(r.reason);
  return r.recording;
}

describe('grabadora del examen', () => {
  it('graba en webm a 32 kbps, entrega el tipo sin codecs y suelta el micrófono al detener', async () => {
    const g = await empezar();
    expect(grabador.opciones).toEqual({
      mimeType: 'audio/webm;codecs=opus',
      audioBitsPerSecond: 32_000,
    });
    expect(pista.stop).not.toHaveBeenCalled();
    g.stop();
    const clip = await g.done;
    expect(clip?.type).toBe('audio/webm');
    expect(clip?.size).toBe(3);
    expect(pista.stop).toHaveBeenCalled();
  });

  it('sin webm usa mp4', async () => {
    formatos = ['audio/mp4'];
    const g = await empezar();
    g.stop();
    expect((await g.done)?.type).toBe('audio/mp4');
  });

  it('se detiene sola a los 60 s y lo grabado vale', async () => {
    const g = await empezar();
    vi.advanceTimersByTime(MAX_VOICE_MS - 1);
    expect(grabador.state).toBe('recording');
    vi.advanceTimersByTime(1);
    expect((await g.done)?.size).toBe(3);
    expect(pista.stop).toHaveBeenCalled();
  });

  it.each([
    ['cancelar', (g: { cancel(): void }) => g.cancel()],
    ['el grabador se detiene solo', () => grabador.stop()],
    ['la pista termina (otra app tomó el micrófono)', () => pista.onended?.()],
    ['error del grabador', () => grabador.onerror?.()],
  ])('%s: null y suelta el micrófono', async (_nombre, corta) => {
    const g = await empezar();
    corta(g);
    expect(await g.done).toBeNull();
    expect(pista.stop).toHaveBeenCalled();
    expect(grabador.state).toBe('inactive');
  });

  it('una grabación vacía es null', async () => {
    const g = await empezar();
    grabador.audio = '';
    g.stop();
    expect(await g.done).toBeNull();
  });

  it('check pide el permiso y suelta el micrófono enseguida', async () => {
    expect(await browserExamRecorder().check()).toBeNull();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(pista.stop).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['NotAllowedError', 'not-allowed'],
    ['NotFoundError', 'no-microphone'],
    ['NotReadableError', 'error'],
  ])('%s: %s', async (name, reason) => {
    getUserMedia.mockRejectedValue(Object.assign(new Error(name), { name }));
    expect(await browserExamRecorder().check()).toBe(reason);
    expect(await browserExamRecorder().start()).toEqual({ ok: false, reason });
  });

  it('sin formato compatible, sin MediaRecorder o sin mediaDevices: no hay micrófono, sin pedir permiso', async () => {
    formatos = [];
    expect(await browserExamRecorder().check()).toBe('no-microphone');
    vi.stubGlobal('MediaRecorder', undefined);
    expect(await browserExamRecorder().check()).toBe('no-microphone');
    vi.stubGlobal('MediaRecorder', GrabadorFalso);
    formatos = ['audio/mp4'];
    vi.stubGlobal('navigator', {});
    expect(await browserExamRecorder().check()).toBe('no-microphone');
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('si grabar no arranca, suelta el micrófono', async () => {
    vi.spyOn(GrabadorFalso.prototype, 'start').mockImplementationOnce(() => {
      throw new Error('ocupado');
    });
    expect(await browserExamRecorder().start()).toEqual({ ok: false, reason: 'error' });
    expect(pista.stop).toHaveBeenCalled();
  });
});
