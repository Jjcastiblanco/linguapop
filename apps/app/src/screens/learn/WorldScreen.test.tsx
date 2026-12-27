// @vitest-environment jsdom
import { buildLevelPacks, buildTestLevelPacks } from '@linguapop/content';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LevelPackSnapshot, PackLevel, PendingEvent } from '@linguapop/domain';
import { createMemoryPackStore } from '../../composition/adapters/indexeddb-pack-store';
import {
  crearServicios,
  interruptorFingido,
  memoria,
  paquetesFingidos,
  relojFalso,
  renderApp,
} from '../../test/helpers';

const [A1, A2] = buildTestLevelPacks();

/** `server.level_passed@1` ya traído del servidor y guardado en el dispositivo. */
const aprobado = (level: string) => ({
  id: '00000000-0000-4000-8000-00000000a001',
  type: 'server.level_passed@1',
  occurredAt: '2026-10-26T12:00:00.000Z',
  contentVersion: 0,
  payload: { level },
});

async function abrir(
  ruta: string,
  {
    encendido = true,
    publicados = { A1: { version: 1, content: A1 } },
    guardado,
    eventos = [],
  }: {
    encendido?: boolean;
    publicados?: Partial<Record<PackLevel, LevelPackSnapshot>> | 'sin-red';
    guardado?: LevelPackSnapshot;
    eventos?: unknown[];
  } = {},
) {
  const packStore = createMemoryPackStore();
  if (guardado) await packStore.put('A1', guardado);
  const mem = memoria();
  if (eventos.length > 0) mem.data.set('linguapop:events:v1', JSON.stringify(eventos));
  const services = await crearServicios({
    storage: mem.storage,
    clock: relojFalso(),
    featureFlags: interruptorFingido(encendido),
    levelPackRemote: paquetesFingidos(publicados).remoto,
    packStore,
  });
  return { services, ...renderApp(services, ruta) };
}

describe('mundo de un nivel', () => {
  it('desde el mapa, tocar la tarjeta de A1 abre su camino con la cabecera y las 3 unidades del paquete', async () => {
    const { router } = await abrir('/aprender');
    const a1 = within(screen.getByTestId('world-A1'));
    await userEvent.click(await a1.findByRole('link', { name: /Continuar/ }));
    expect(router.state.location.pathname).toBe('/mundo/A1');

    const cabecera = within(screen.getByRole('region', { name: 'Mundo 1 · A1' }));
    expect(cabecera.getByRole('heading', { level: 1, name: 'A1' })).toBeInTheDocument();
    expect(cabecera.getByText('Unidad 1 de 3 · Saludos')).toBeInTheDocument();
    const unidades = [...document.querySelectorAll('[data-testid^="unit-"]')];
    expect(unidades.map((u) => u.getAttribute('data-testid'))).toEqual(
      A1!.units.map((u) => `unit-${u.id}`),
    );
    // Misma regla de apertura que hoy: solo la primera lección está por hacer.
    const primera = A1!.units[0]!.lessons[0]!;
    expect(screen.getByTestId(`node-${primera.id}`)).toHaveAttribute('data-status', 'current');
    expect(screen.getByTestId(`node-${A1!.units[0]!.lessons[1]!.id}`)).toBeDisabled();
    expect(screen.getByTestId(`chest-${A1!.units[0]!.id}`)).toHaveAttribute(
      'data-status',
      'locked',
    );
    // Sin «Saltar», Nova ni repaso dentro del mundo.
    expect(screen.queryByText(/Saltar/)).toBeNull();
    expect(screen.queryByTestId('daily-review')).toBeNull();

    await userEvent.click(screen.getByTestId(`node-${primera.id}`));
    expect(router.state.location.pathname).toBe(
      `/mundo/A1/leccion/${A1!.units[0]!.id}/${primera.id}`,
    );
  });

  it('una lección con nombre lo muestra al lado de su nodo y lo dice al lector de pantalla', async () => {
    const [conNombres] = buildLevelPacks();
    await abrir('/mundo/A1', {
      publicados: 'sin-red',
      guardado: { version: 1, content: conNombres },
    });
    const nodo = await screen.findByTestId('node-u-saludos-l1');
    expect(nodo).toHaveAccessibleName('Lección 1, Hola y adiós');
    expect(within(nodo).getByText('Hola y adiós')).toBeInTheDocument();
    expect(screen.getByTestId('node-u-comida-l1')).toHaveAccessibleName('Lección 1, bloqueada');
  });

  it('con el progreso de una unidad, la cabecera dice en qué unidad va', async () => {
    const { services } = await abrir('/mundo/A1', {
      publicados: 'sin-red',
      guardado: { version: 1, content: A1 },
    });
    const saludos = A1!.units[0]!;
    await act(() =>
      services.progress.getState().record(
        saludos.lessons.map((l): PendingEvent => ({
          type: 'session_completed@1',
          payload: {
            mode: 'lesson',
            unitId: saludos.id,
            lessonId: l.id,
            correct: 10,
            wrong: 0,
            answered: 10,
            durationSec: 60,
            outOfHearts: false,
          },
        })),
      ),
    );
    expect(await screen.findByText(`Unidad 2 de 3 · ${A1!.units[1]!.name}`)).toBeInTheDocument();
    expect(screen.getByTestId(`chest-${saludos.id}`)).toHaveAttribute('data-status', 'ready');
  });

  it('cada lección hecha muestra su avance, que baja al fallar en el repaso y vuelve al acertar', async () => {
    const { services } = await abrir('/mundo/A1', {
      publicados: 'sin-red',
      guardado: { version: 1, content: A1 },
    });
    const saludos = A1!.units[0]!;
    const leccion = saludos.lessons[0]!;
    const ids = leccion.exerciseIds;
    const responder = (exerciseId: string, correct: boolean, mode: 'lesson' | 'review') =>
      ({ type: 'exercise_answered@1', payload: { exerciseId, correct, mode } }) as PendingEvent;
    await act(() =>
      services.progress.getState().record([
        ...ids.map((id) => responder(id, true, 'lesson')),
        {
          type: 'session_completed@1',
          payload: {
            mode: 'lesson',
            level: 'A1',
            unitId: saludos.id,
            lessonId: leccion.id,
            correct: ids.length,
            wrong: 0,
            answered: ids.length,
            durationSec: 60,
            outOfHearts: false,
          },
        },
      ]),
    );
    const nodo = await screen.findByTestId(`node-${leccion.id}`);
    expect(nodo).toHaveAttribute('data-status', 'done');
    expect(screen.getByTestId(`percent-${leccion.id}`)).toHaveTextContent('100 %');
    expect(nodo).toHaveAccessibleName('Lección 1, completada, avance 100 %');
    // La siguiente, sin hacer, no muestra porcentaje.
    expect(screen.queryByTestId(`percent-${saludos.lessons[1]!.id}`)).toBeNull();

    await act(() => services.progress.getState().record([responder(ids[0]!, false, 'review')]));
    const bajo = Math.round((100 * (ids.length - 1)) / ids.length);
    expect(screen.getByTestId(`percent-${leccion.id}`)).toHaveTextContent(`${bajo} %`);
    expect(screen.getByTestId(`node-${leccion.id}`)).toHaveAttribute('data-status', 'done');

    await act(() => services.progress.getState().record([responder(ids[0]!, true, 'review')]));
    expect(screen.getByTestId(`percent-${leccion.id}`)).toHaveTextContent('100 %');
  });

  it('la cabecera muestra las cuatro barras por habilidad con la marca de 60 %', async () => {
    await abrir('/mundo/A1', { publicados: 'sin-red', guardado: { version: 1, content: A1 } });
    const cabecera = within(await screen.findByRole('region', { name: 'Mundo 1 · A1' }));
    expect(cabecera.getByText('Tus habilidades')).toBeInTheDocument();
    expect(cabecera.getByText('▏ 60 % para el examen')).toBeInTheDocument();
    expect(cabecera.getAllByTestId(/^skill-(read|write|listen|speak)$/)).toHaveLength(4);
    expect(cabecera.getByRole('button', { name: 'Escucha, 0 %, sin empezar' })).toBeInTheDocument();
  });

  it('sin red con A1 guardado, el mundo se abre', async () => {
    await abrir('/mundo/A1', { publicados: 'sin-red', guardado: { version: 1, content: A1 } });
    expect(await screen.findByTestId('world-screen-A1')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-testid^="unit-"]')).toHaveLength(3);
  });

  it('un mundo sin descargar o cerrado redirige al mapa', async () => {
    const sinPaquete = await abrir('/mundo/A1', { publicados: 'sin-red' });
    await waitFor(() => expect(sinPaquete.router.state.location.pathname).toBe('/aprender'));
    expect(await screen.findByRole('button', { name: 'Descargar A1' })).toBeInTheDocument();
    sinPaquete.unmount();

    const cerrado = await abrir('/mundo/A2', { guardado: { version: 1, content: A1 } });
    await waitFor(() => expect(cerrado.router.state.location.pathname).toBe('/aprender'));
    cerrado.unmount();

    const inventado = await abrir('/mundo/Z9', { guardado: { version: 1, content: A1 } });
    await waitFor(() => expect(inventado.router.state.location.pathname).toBe('/aprender'));
  });

  it('con un paquete inválido (error) tampoco se abre', async () => {
    const { router } = await abrir('/mundo/A1', {
      publicados: { A1: { version: 2, content: { roto: true } } },
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/aprender'));
    expect(await screen.findByText('No se pudo descargar A1.')).toBeInTheDocument();
  });

  it('con el interruptor apagado redirige al camino de siempre', async () => {
    const { router } = await abrir('/mundo/A1', {
      encendido: false,
      guardado: { version: 1, content: A1 },
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/aprender'));
    expect(screen.queryByTestId('worlds-map')).toBeNull();
    expect(document.querySelectorAll('[data-testid^="unit-"]')).toHaveLength(5);
  });
});

describe('ir a un nivel anterior', () => {
  const ambos = {
    A1: { version: 1, content: A1 },
    A2: { version: 2, content: A2 },
  } as Partial<Record<PackLevel, LevelPackSnapshot>>;

  it('sin niveles aprobados, el mundo A1 no ofrece bajar', async () => {
    await abrir('/mundo/A1', { publicados: 'sin-red', guardado: { version: 1, content: A1 } });
    expect(await screen.findByTestId('world-screen-A1')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ir a un nivel anterior' })).toBeNull();
  });

  it('desde A2, «Ir a un nivel anterior» abre A1; se juega y TU NIVEL no cambia', async () => {
    const { router, services } = await abrir('/aprender', {
      publicados: ambos,
      eventos: [aprobado('A1')],
    });
    // El aprobado se baja junto con TU NIVEL.
    await waitFor(() => expect(services.levelPacks.getState().status.A1).toBe('ready'));
    const a2 = within(screen.getByTestId('world-A2'));
    await userEvent.click(await a2.findByRole('link', { name: /Continuar/ }));
    const cabecera = within(await screen.findByRole('region', { name: 'Mundo 2 · A2' }));
    const antes = services.progress.getState().events.length;
    await userEvent.click(cabecera.getByRole('link', { name: 'Ir a un nivel anterior' }));
    expect(router.state.location.pathname).toBe('/mundo/A1');
    expect(await screen.findByTestId('world-screen-A1')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ir a un nivel anterior' })).toBeNull();
    // No guarda nada ni cambia TU NIVEL.
    expect(services.progress.getState().events).toHaveLength(antes);
    expect(services.progress.getState().progress.levelsPassed).toEqual(['A1']);
    // Sus lecciones se juegan con las mismas reglas.
    const primera = A1!.units[0]!.lessons[0]!;
    expect(screen.getByTestId(`node-${primera.id}`)).toHaveAttribute('data-status', 'current');
    await userEvent.click(screen.getByTestId(`node-${primera.id}`));
    expect(router.state.location.pathname).toBe(
      `/mundo/A1/leccion/${A1!.units[0]!.id}/${primera.id}`,
    );
  });

  it('con A1 aprobado, A1 se abre aunque su paquete solo esté guardado (sin red)', async () => {
    await abrir('/mundo/A1', {
      publicados: 'sin-red',
      guardado: { version: 1, content: A1 },
      eventos: [aprobado('A1')],
    });
    expect(await screen.findByTestId('world-screen-A1')).toBeInTheDocument();
  });

  it('una URL a un nivel cerrado redirige al mapa', async () => {
    const { router } = await abrir('/mundo/B2', { publicados: ambos, eventos: [aprobado('A1')] });
    await waitFor(() => expect(router.state.location.pathname).toBe('/aprender'));
  });
});

describe('repaso libre tras C2', () => {
  // A1 guardado y sin red: el mundo se abre ya, sin esperar descargas.
  const guardadoA1 = {
    publicados: 'sin-red' as const,
    guardado: { version: 1, content: A1 } as LevelPackSnapshot,
  };
  const hasta = (top: number) =>
    ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].slice(0, top).map((level, i) => ({
      ...aprobado(level),
      id: `00000000-0000-4000-8000-00000000b00${i}`,
    }));
  const saludos = A1!.units[0]!;
  const familia = A1!.units[2]!;

  it('con C2 aprobado, toda lección de un mundo se puede tocar y se juega como repetición', async () => {
    const { router, services } = await abrir('/mundo/A1', { ...guardadoA1, eventos: hasta(6) });
    const actual = await screen.findByTestId(`node-${saludos.lessons[0]!.id}`);
    expect(actual).toHaveAttribute('data-status', 'current');
    const adelantada = screen.getByTestId(`node-${saludos.lessons[1]!.id}`);
    expect(adelantada).toHaveAttribute('data-status', 'open');
    expect(adelantada).toBeEnabled();
    expect(adelantada).toHaveAccessibleName('Lección 2');
    const otraUnidad = screen.getByTestId(`node-${familia.lessons[0]!.id}`);
    expect(otraUnidad).toHaveAttribute('data-status', 'open');
    expect(
      screen.getAllByTestId(/^node-/).filter((n) => n.dataset.status === 'current'),
    ).toHaveLength(1);
    // El cofre sigue la regla normal.
    expect(screen.getByTestId(`chest-${familia.id}`)).toHaveAttribute('data-status', 'locked');

    await userEvent.click(otraUnidad);
    const ruta = `/mundo/A1/leccion/${familia.id}/${familia.lessons[0]!.id}`;
    expect(router.state.location.pathname).toBe(ruta);
    await waitFor(() => expect(services.lesson.getState().lesson?.config.isReplay).toBe(true));
    expect(router.state.location.pathname).toBe(ruta);

    // Al terminarla no marca nada: vuelve al mundo con lo mismo.
    await act(() =>
      services.progress.getState().record([
        {
          type: 'session_completed@1',
          payload: {
            mode: 'lesson',
            level: 'A1',
            unitId: familia.id,
            lessonId: familia.lessons[0]!.id,
            correct: 10,
            wrong: 0,
            answered: 10,
            durationSec: 60,
            outOfHearts: false,
          },
        },
      ]),
    );
    const p = services.progress.getState().progress;
    expect(p.stats.lessons).toBe(1);
    expect(p.lessonsDone[familia.id] ?? 0).toBe(0);
  });

  it('con C2 aprobado, una lección adelantada también se abre por URL', async () => {
    const ruta = `/mundo/A1/leccion/${saludos.id}/${saludos.lessons[2]!.id}`;
    const { router, services } = await abrir(ruta, { ...guardadoA1, eventos: hasta(6) });
    await waitFor(() => expect(services.lesson.getState().lesson?.config.mode).toBe('lesson'));
    expect(router.state.location.pathname).toBe(ruta);
  });

  it('sin C2 (C1 aprobado) el camino sigue en orden y la adelantada por URL vuelve al mundo', async () => {
    const enMundo = await abrir('/mundo/A1', { ...guardadoA1, eventos: hasta(5) });
    const adelantada = await screen.findByTestId(`node-${saludos.lessons[1]!.id}`);
    expect(adelantada).toHaveAttribute('data-status', 'locked');
    expect(adelantada).toBeDisabled();
    enMundo.unmount();

    const { router } = await abrir(`/mundo/A1/leccion/${saludos.id}/${saludos.lessons[2]!.id}`, {
      ...guardadoA1,
      eventos: hasta(5),
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/mundo/A1'));
  });
});

describe('«Preparación» (examen de nivel, historia 8)', () => {
  it('en TU NIVEL siempre está, también sin conexión y sin servidor de examen', async () => {
    const { router, services } = await abrir('/mundo/A1', {
      publicados: 'sin-red',
      guardado: { version: 1, content: A1 },
    });
    act(() => services.connectivity.setState({ online: false }));
    await userEvent.click(await screen.findByRole('link', { name: /Preparación/ }));
    expect(router.state.location.pathname).toBe('/mundo/A1/preparacion');
    expect(await screen.findByTestId('skill-bars')).toBeInTheDocument();
  });

  it('en un nivel ya aprobado no está, y su preparación vuelve al mapa', async () => {
    const opciones = { eventos: [aprobado('A1')], guardado: { version: 1, content: A1 } };
    const mundo = await abrir('/mundo/A1', opciones);
    await screen.findByTestId('world-screen-A1');
    expect(screen.queryByRole('link', { name: /Preparación/ })).toBeNull();
    mundo.unmount();
    const { router } = await abrir('/mundo/A1/preparacion', opciones);
    await waitFor(() => expect(router.state.location.pathname).toBe('/aprender'));
  });
});
