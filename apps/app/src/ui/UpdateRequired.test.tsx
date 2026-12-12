// @vitest-environment jsdom
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { crearServicios, memoria, minimaFingida, renderApp } from '../test/helpers';

async function abrir(minima: number, ruta = '/aprender') {
  const openUpdate = vi.fn();
  const services = await crearServicios({
    storage: memoria().storage,
    clientVersion: minimaFingida(minima),
    openUpdate,
  });
  renderApp(services, ruta);
  return { services, openUpdate };
}

describe('«Actualiza LinguaPop» (versión mínima)', () => {
  it.each([
    '/aprender',
    '/perfil',
    '/leccion/u-saludos/u-saludos-l1',
    '/mundo/A1/leccion/u-saludos/u-saludos-l1',
    '/llamada',
    '/practicar/sesion',
    '/privacidad',
  ])('bloqueada, %s muestra la pantalla y el botón sale por `openUpdate`', async (ruta) => {
    const { openUpdate } = await abrir(2, ruta);
    expect(screen.getByRole('heading', { name: 'Actualiza LinguaPop' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(openUpdate).toHaveBeenCalledTimes(1);
  });

  it('al día, la app se ve normal', async () => {
    await abrir(1);
    expect(screen.queryByTestId('update-required')).not.toBeInTheDocument();
    expect(screen.getByRole('navigation')).toBeInTheDocument();
  });

  it('si la mínima cambia en caliente, la pantalla aparece y se va sin reiniciar', async () => {
    let minima = 1;
    const services = await crearServicios({
      storage: memoria().storage,
      clientVersion: { available: () => true, minimum: async () => minima },
    });
    renderApp(services, '/aprender');
    expect(screen.queryByTestId('update-required')).not.toBeInTheDocument();
    minima = 2;
    await act(() => services.clientVersion.getState().refresh());
    expect(screen.getByTestId('update-required')).toBeInTheDocument();
    minima = 1;
    await act(() => services.clientVersion.getState().refresh());
    expect(screen.queryByTestId('update-required')).not.toBeInTheDocument();
  });
});
