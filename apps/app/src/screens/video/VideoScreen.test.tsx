// @vitest-environment jsdom
import { buildTestLevelPacks, videoExercises } from '@linguapop/content';
import type { ClipAudio } from '@linguapop/domain';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { conVideo } from '../../../../../packages/content/src/video.fixture';
import { createMemoryPackStore } from '../../composition/adapters/indexeddb-pack-store';
import type { VideoEvents, VideoPlayer } from '../../composition/adapters/youtube-player';
import {
  crearServicios,
  interruptorFingido,
  memoria,
  paquetesFingidos,
  relojFalso,
  renderApp,
} from '../../test/helpers';
import { HIDE_VIDEO_MS, hideVideo } from './hidden-videos';

const { pack: A1, video: VIDEO } = conVideo(buildTestLevelPacks()[0]!);
const UNIDAD = A1.units[0]!;
const RUTA = `/mundo/A1/video/${UNIDAD.id}/${VIDEO.id}`;

function reproductorFingido() {
  const abierto = { playAt: vi.fn(), pause: vi.fn(), close: vi.fn() };
  let on: VideoEvents;
  const open = vi.fn<VideoPlayer['open']>((_host, _cut, eventos) => {
    on = eventos;
    return abierto;
  });
  return {
    ...abierto,
    open,
    avisa: (aviso: (on: VideoEvents) => void) => act(async () => aviso(on)),
  };
}

async function abrir({ ruta = RUTA, hechas = 2, encendido = true, suena = true } = {}) {
  const packStore = createMemoryPackStore();
  await packStore.put('A1', { version: 1, content: A1 });
  const reproductor = reproductorFingido();
  const clipAudio = {
    use: vi.fn(),
    retry: vi.fn(),
    saved: async () => true,
    download: async () => true,
    play: vi.fn<ClipAudio['play']>(async () => {
      if (!suena) throw new Error('sin grabación');
      return 'ended';
    }),
    stop: vi.fn(),
    subscribe: () => () => undefined,
  } satisfies ClipAudio;
  const services = await crearServicios({
    storage: memoria().storage,
    clock: relojFalso(),
    featureFlags: interruptorFingido(encendido),
    levelPackRemote: paquetesFingidos({ A1: { version: 1, content: A1 } }).remoto,
    packStore,
    clipAudio,
    videoPlayer: reproductor,
  });
  await services.progress.getState().record(
    UNIDAD.lessons.slice(0, hechas).map((l) => ({
      type: 'session_completed@1' as const,
      payload: {
        mode: 'lesson' as const,
        unitId: UNIDAD.id,
        lessonId: l.id,
        correct: 10,
        wrong: 0,
        answered: 10,
        durationSec: 60,
        outOfHearts: false,
      },
    })),
  );
  return { services, reproductor, clipAudio, ...renderApp(services, ruta) };
}

const boton = (name: string | RegExp) => screen.findByRole('button', { name });
const conRed = (online: boolean) =>
  vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(online);

afterEach(() => vi.restoreAllMocks());

describe('videos en el camino', () => {
  it('el nodo va tras su lección, abierto aunque falte hacerla', async () => {
    const { router, reproductor } = await abrir({ ruta: '/mundo/A1', hechas: 0 });
    const nodo = await screen.findByTestId(`video-${VIDEO.id}`);
    expect(nodo).toBeEnabled();
    expect(nodo).toHaveAccessibleName('Video: En la cafetería');
    expect(reproductor.open).not.toHaveBeenCalled();
    await userEvent.click(nodo);
    expect(router.state.location.pathname).toBe(RUTA);
    expect(await screen.findByText(/Mejor después de la lección 2/)).toBeInTheDocument();
  });

  it('con el interruptor apagado no se abre ni se conecta a YouTube', async () => {
    const { router, reproductor } = await abrir({ encendido: false });
    await waitFor(() => expect(router.state.location.pathname).toBe('/aprender'));
    expect(reproductor.open).not.toHaveBeenCalled();
  });

  it('un video que no existe vuelve al mundo', async () => {
    const { router } = await abrir({ ruta: `/mundo/A1/video/${UNIDAD.id}/otro` });
    await waitFor(() => expect(router.state.location.pathname).toBe('/mundo/A1'));
  });

  it('uno retirado se avisa, se oculta un día y luego se prueba otra vez', async () => {
    const { reproductor, services, router } = await abrir();
    await screen.findByTestId('video-screen');
    await reproductor.avisa((on) => on.error('gone'));
    expect(screen.getByText('Este video no está disponible')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    await userEvent.click(await boton('Salir del video'));
    expect(router.state.location.pathname).toBe('/mundo/A1');
    await screen.findByTestId(`node-${UNIDAD.lessons[2]!.id}`);
    expect(screen.queryByTestId(`video-${VIDEO.id}`)).toBeNull();

    const { store, clock } = services.composition;
    const ayer = { store, clock: { now: () => clock.now() - HIDE_VIDEO_MS } };
    await store.remove('linguapop:videos-ocultos');
    await hideVideo(ayer, VIDEO.youtubeId);
    await act(() => router.navigate('/aprender'));
    await act(() => router.navigate('/mundo/A1'));
    expect(await screen.findByTestId(`video-${VIDEO.id}`)).toBeInTheDocument();
  });
});

describe('pantalla del video', () => {
  it('abre su tramo, sin avisar de una lección ya hecha', async () => {
    const { reproductor } = await abrir();
    await screen.findByTestId('video-screen');
    expect(reproductor.open.mock.calls[0]![1]).toEqual({
      youtubeId: VIDEO.youtubeId,
      start: 5,
      end: 95,
      from: 5,
    });
    expect(screen.queryByText(/Mejor después/)).toBeNull();
    expect(screen.getByText('pick up')).toBeInTheDocument();
  });

  it('al terminar retira el reproductor y «Ver otra vez» lo abre de nuevo', async () => {
    const { reproductor } = await abrir();
    await screen.findByTestId('video-screen');
    await reproductor.avisa((on) => on.ended());
    expect(reproductor.close).toHaveBeenCalled();
    expect(await boton('Responder preguntas')).toBeInTheDocument();
    await userEvent.click(await boton('Ver otra vez'));
    expect(reproductor.open).toHaveBeenCalledTimes(2);
  });

  it('sin red lo dice y al volver carga; un corte no quita uno ya abierto', async () => {
    const red = conRed(false);
    const { reproductor } = await abrir();
    expect(await screen.findByText('Necesitas conexión para esto')).toBeInTheDocument();
    expect(reproductor.open).not.toHaveBeenCalled();
    red.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(reproductor.open).toHaveBeenCalledTimes(1));
    await reproductor.avisa((on) => on.ready());
    red.mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(reproductor.close).not.toHaveBeenCalled();
  });

  it('un error pasajero ofrece reintentar y no oculta el video', async () => {
    const { reproductor, services } = await abrir();
    await screen.findByTestId('video-screen');
    await reproductor.avisa((on) => on.error('failed'));
    await userEvent.click(await boton('Reintentar'));
    expect(reproductor.open).toHaveBeenCalledTimes(2);
    expect(await services.composition.store.get('linguapop:videos-ocultos')).toBeNull();
  });

  it('se detiene al salir de la app y al volver atrás', async () => {
    const { reproductor } = await abrir();
    await screen.findByTestId('video-screen');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reproductor.pause).toHaveBeenCalled();
    await userEvent.click(await boton('Salir del video'));
    expect(reproductor.close).toHaveBeenCalled();
  });
});

describe('«Así suena»', () => {
  const FRASE = VIDEO.sounds[0]!;

  it('la frase lenta detiene el video y suena con la voz de la app', async () => {
    const { reproductor, clipAudio } = await abrir();
    await userEvent.click(await boton(`Lento: ${FRASE.en}`));
    expect(reproductor.pause).toHaveBeenCalled();
    expect(clipAudio.play).toHaveBeenCalledWith({
      text: FRASE.en,
      voice: 'af_heart',
      speed: 'slow',
    });
    clipAudio.stop.mockClear();
    await reproductor.avisa((on) => on.playing());
    expect(clipAudio.stop).toHaveBeenCalled();
  });

  it('si no puede sonar, lo dice', async () => {
    await abrir({ suena: false });
    await userEvent.click(await boton(`Lento: ${FRASE.en}`));
    expect(await screen.findByRole('alert')).toHaveTextContent('El audio no pudo sonar');
  });

  it('lleva el video a ese segundo, también si ya había terminado', async () => {
    const { reproductor } = await abrir();
    const salto = await boton(`Oír en el video: ${FRASE.en}`);
    await userEvent.click(salto);
    expect(reproductor.playAt).toHaveBeenCalledWith(FRASE.at);
    await reproductor.avisa((on) => on.ended());
    await userEvent.click(salto);
    expect(reproductor.open.mock.calls.at(-1)![1]).toMatchObject({ from: FRASE.at });
  });
});

describe('preguntas del video', () => {
  it('se responden sin verlo, sin vidas ni XP, y lo fallado queda para el repaso', async () => {
    const { services, router, reproductor, clipAudio } = await abrir();
    const antes = services.progress.getState().progress;
    await userEvent.click(await boton('Responder preguntas'));
    expect(reproductor.close).toHaveBeenCalled();
    const [una, dos] = VIDEO.questions;
    expect(clipAudio.play).toHaveBeenCalledWith({ text: una!.heard.en, voice: 'af_heart' });
    await userEvent.click(await boton(una!.options[1]!));
    expect(screen.getByTestId('heard-line')).toHaveTextContent(`La frase: «${una!.heard.en}»`);
    await userEvent.click(await boton('Siguiente'));
    await userEvent.click(await boton(dos!.options[dos!.answerIndex]!));
    await userEvent.click(await boton('Ver resumen'));
    const despues = services.progress.getState().progress;
    expect(despues.errors).toEqual([videoExercises(VIDEO)[0]!.id]);
    expect(despues.hearts).toBe(antes.hearts);
    expect(despues.xpByDay).toEqual(antes.xpByDay);
    expect(await boton('Continuar')).toBeVisible();
    // El resumen es solo de los clips.
    expect(screen.queryByRole('button', { name: /Escribir un resumen/ })).toBeNull();
    await userEvent.click(await boton('Continuar'));
    expect(router.state.location.pathname).toBe('/mundo/A1');
    expect(await screen.findByTestId(`video-${VIDEO.id}`)).toHaveAccessibleName(/^Video hecho/);
  });
});
