// @vitest-environment jsdom
import { buildTestLevelPacks } from '@linguapop/content';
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

const [A1] = buildTestLevelPacks();

async function abrir(
  ruta: string,
  {
    encendido = true,
    publicados = { A1: { version: 1, content: A1 } },
    guardado,
  }: {
    encendido?: boolean;
    publicados?: Partial<Record<PackLevel, LevelPackSnapshot>> | 'sin-red';
    guardado?: LevelPackSnapshot;
  } = {},
) {
  const packStore = createMemoryPackStore();
  if (guardado) await packStore.put('A1', guardado);
  const services = await crearServicios({
    storage: memoria().storage,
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
