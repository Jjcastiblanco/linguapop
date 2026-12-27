// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VIDEO_TIMEOUT_MS, createYouTubePlayer, type YouTubeApi } from './youtube-player';

type Opciones = ConstructorParameters<YouTubeApi['Player']>[1];

function preparar(load?: () => Promise<YouTubeApi>) {
  let opciones: Opciones | null = null;
  const yt = {
    destroy: vi.fn(),
    pauseVideo: vi.fn(),
    playVideo: vi.fn(),
    seekTo: vi.fn(),
    getCurrentTime: vi.fn(() => 10),
  };
  const api: YouTubeApi = {
    Player: class {
      constructor(_: HTMLElement, o: Opciones) {
        opciones = o;
        return yt;
      }
    } as unknown as YouTubeApi['Player'],
  };
  const on = { ready: vi.fn(), playing: vi.fn(), ended: vi.fn(), error: vi.fn() };
  const player = createYouTubePlayer({
    load: load ?? (async () => api),
    referrer: () => 'https://app.ejemplo',
    log: () => undefined,
  });
  const host = document.createElement('div');
  const abierto = player.open(host, { youtubeId: 'xxxxxxxxxxx', start: 5, end: 95 }, on);
  return {
    yt,
    on,
    abierto,
    host,
    opciones: () => opciones!,
    llega: (que: keyof Opciones['events'], data = 0) => opciones!.events[que]({ data }),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const cargar = () => vi.advanceTimersByTimeAsync(0);

describe('reproductor de YouTube', () => {
  it('crearlo no conecta con YouTube', () => {
    createYouTubePlayer();
    expect(document.querySelector('script')).toBeNull();
  });

  it('abre el tramo, identifica la app y no arranca solo', async () => {
    const { opciones, yt } = preparar();
    await cargar();
    expect(opciones()).toMatchObject({
      videoId: 'xxxxxxxxxxx',
      playerVars: { start: 5, end: 95, rel: 0, widget_referrer: 'https://app.ejemplo' },
    });
    expect(opciones().playerVars).not.toHaveProperty('autoplay');
    expect(yt.playVideo).not.toHaveBeenCalled();
  });

  it('salta a un segundo y suena; pedido antes de estar listo, espera', async () => {
    const { abierto, yt, llega, on } = preparar();
    await cargar();
    abierto.playAt(20);
    expect(yt.seekTo).not.toHaveBeenCalled();
    llega('onReady');
    expect(on.ready).toHaveBeenCalled();
    expect(yt.seekTo).toHaveBeenCalledExactlyOnceWith(20, true);
    expect(yt.playVideo).toHaveBeenCalledTimes(1);
    abierto.playAt(40);
    expect(yt.seekTo).toHaveBeenLastCalledWith(40, true);
  });

  it('una pausa antes de estar listo olvida el salto pedido', async () => {
    const { abierto, yt, llega } = preparar();
    await cargar();
    abierto.playAt(20);
    abierto.pause();
    llega('onReady');
    expect(yt.playVideo).not.toHaveBeenCalled();
  });

  it('termina una sola vez al pasar el final del tramo, aunque YouTube no lo avise', async () => {
    const { yt, llega, on, host } = preparar();
    await cargar();
    llega('onReady');
    llega('onStateChange', 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(on.ended).not.toHaveBeenCalled();
    yt.getCurrentTime.mockReturnValue(95);
    await vi.advanceTimersByTimeAsync(1000);
    llega('onStateChange', 0);
    expect(on.ended).toHaveBeenCalledTimes(1);
    expect(yt.destroy).toHaveBeenCalledTimes(1);
    expect(host.childNodes).toHaveLength(0);
  });

  it.each([
    [100, 'gone'],
    [101, 'gone'],
    [150, 'gone'],
    [5, 'failed'],
    [153, 'failed'],
  ])('el error %i es «%s»', async (codigo, motivo) => {
    const { llega, on } = preparar();
    await cargar();
    llega('onError', codigo);
    expect(on.error).toHaveBeenCalledExactlyOnceWith(motivo);
  });

  it('si no carga a tiempo o no hay red, falla y se puede reintentar', async () => {
    const lento = preparar(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(VIDEO_TIMEOUT_MS);
    expect(lento.on.error).toHaveBeenCalledExactlyOnceWith('failed');
    const sinRed = preparar(() => Promise.reject(new Error('sin red')));
    await cargar();
    expect(sinRed.on.error).toHaveBeenCalledExactlyOnceWith('failed');
  });

  it('cerrado antes de cargar no crea nada ni avisa', async () => {
    const { abierto, opciones, on } = preparar();
    abierto.close();
    await vi.advanceTimersByTimeAsync(VIDEO_TIMEOUT_MS);
    expect(opciones()).toBeNull();
    expect(on.error).not.toHaveBeenCalled();
  });
});
