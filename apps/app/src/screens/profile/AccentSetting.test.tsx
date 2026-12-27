// @vitest-environment jsdom
import { ACCENT_VOICES, type Accent } from '@linguapop/content';
import type { AccentAudio, AccentAudioStatus } from '@linguapop/domain';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { crearServicios, memoria, relojFalso, renderApp } from '../../test/helpers';

/** Audio británico fingido: la prueba decide cómo va la descarga. */
function audioFingido(inicial: Partial<AccentAudioStatus> = {}) {
  let status: AccentAudioStatus = {
    available: true,
    total: 600,
    saved: 0,
    sizeMb: 5,
    downloading: false,
    courseMissing: false,
    ...inicial,
  };
  let elegido: Accent = 'us';
  const avisos = new Set<() => void>();
  const audio = {
    choose: vi.fn((a: Accent) => void (elegido = a)),
    current: () => (elegido === 'gb' && status.available ? 'gb' : 'us'),
    status: () => status,
    download: vi.fn(),
    retry: vi.fn(),
    subscribe: (l) => {
      avisos.add(l);
      return () => void avisos.delete(l);
    },
  } satisfies AccentAudio;
  const va = (cambio: Partial<AccentAudioStatus>) =>
    act(async () => {
      status = { ...status, ...cambio };
      avisos.forEach((l) => l());
    });
  return { audio, va };
}

async function abrir(fingido = audioFingido(), ruta = '/perfil', storage = memoria().storage) {
  const services = await crearServicios({
    storage,
    clock: relojFalso(),
    accentAudio: fingido.audio,
  });
  return { ...fingido, services, storage, ...renderApp(services, ruta) };
}

const boton = (name: string) => screen.getByRole('button', { name });
const nota = () => screen.queryByTestId('accent-note')?.textContent;
const conRed = (online: boolean) =>
  vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(online);

afterEach(() => vi.restoreAllMocks());

describe('acento del inglés en Perfil', () => {
  it('empieza en americano, dice cuánto pesa el británico y no lo baja', async () => {
    const { audio } = await abrir();
    expect(boton('Americano')).toHaveAttribute('aria-pressed', 'true');
    expect(nota()).toContain('unos 5 MB');
    expect(audio.choose.mock.calls).toEqual([['us']]);
    expect(audio.download).not.toHaveBeenCalled();
  });

  it('al elegir británico cambia ya, muestra el avance y queda guardado en el dispositivo', async () => {
    const { audio, va, storage, unmount } = await abrir();
    await userEvent.click(boton('Británico'));
    expect(audio.choose).toHaveBeenLastCalledWith('gb');
    await va({ downloading: true, saved: 120 });
    expect(nota()).toBe('Guardando el audio británico: 120 de 600');
    expect(screen.queryByRole('button', { name: 'Descargar' })).toBeNull();
    await va({ downloading: false, saved: 600 });
    expect(nota()).toContain('sin conexión');
    unmount();
    const otra = await abrir(audioFingido({ saved: 600 }), '/perfil', storage);
    expect(otra.audio.choose).toHaveBeenLastCalledWith('gb');
    expect(boton('Británico')).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(boton('Americano'));
    expect(otra.audio.choose).toHaveBeenLastCalledWith('us');
  });

  it('con ahorro de datos o a medias ofrece descargar', async () => {
    const { audio } = await abrir();
    await userEvent.click(boton('Británico'));
    expect(nota()).toContain('unos 5 MB');
    await userEvent.click(boton('Descargar'));
    expect(audio.download).toHaveBeenCalledTimes(1);
  });

  it('sin red queda elegido y se reintenta al volver', async () => {
    const red = conRed(false);
    const { audio } = await abrir();
    await userEvent.click(boton('Británico'));
    expect(nota()).toBe('El audio británico se guardará al volver la conexión.');
    red.mockReturnValue(true);
    await act(async () => void window.dispatchEvent(new Event('online')));
    expect(audio.retry).toHaveBeenCalledTimes(1);
  });

  it('si el contenido no trae británico, lo dice', async () => {
    await abrir(audioFingido({ available: false, total: 0, sizeMb: 0 }));
    expect(nota()).toBeUndefined();
    await userEvent.click(boton('Británico'));
    expect(nota()).toContain('aún no está listo');
  });

  it('si solo bajó el de un nivel, no dice que todo está guardado', async () => {
    const { va } = await abrir(audioFingido({ saved: 600, courseMissing: true }));
    await userEvent.click(boton('Británico'));
    expect(nota()).toContain('ábrela de nuevo');
    await va({ courseMissing: false });
    expect(nota()).toBe('Audio británico guardado: también suena sin conexión.');
  });

  it('«Entrena tu oído» usa voces del acento elegido', async () => {
    const voces: string[] = [];
    const fingido = audioFingido({ saved: 600 });
    const services = await crearServicios({
      storage: memoria().storage,
      clock: relojFalso(),
      accentAudio: fingido.audio,
      speech: {
        capabilities: () => ({ canSpeak: true, canListen: false }),
        speak: async (_t, o) => (voces.push(o?.voice ?? ''), true),
        listen: async () => ({ kind: 'silence' }),
        cancel: () => undefined,
      },
    });
    await services.ui.getState().setAccent('gb');
    const { router } = renderApp(services, '/perfil');
    await act(async () => router.navigate('/practicar/oido'));
    await vi.waitFor(() => expect(voces.length).toBeGreaterThan(0));
    for (const v of voces) expect(ACCENT_VOICES.gb).toContain(v);
  });
});
