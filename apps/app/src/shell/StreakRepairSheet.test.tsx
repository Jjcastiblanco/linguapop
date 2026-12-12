// @vitest-environment jsdom
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { PendingEvent } from '@linguapop/domain';
import {
  crearServicios,
  interruptorFingido,
  memoria,
  paquetesFingidos,
  relojFalso,
  renderApp,
} from '../test/helpers';

const DIA = 24 * 3600 * 1000;

const leccion: PendingEvent = {
  type: 'session_completed@1',
  payload: {
    mode: 'lesson',
    unitId: 'u-saludos',
    lessonId: 'u-saludos-l1',
    correct: 10,
    wrong: 0,
    answered: 10,
    durationSec: 60,
    outOfHearts: false,
  },
};

/**
 * Racha de 3 días (27, 28 y 29 de octubre) y luego dos días sin actividad: con la gracia de esa
 * semana disponible, el 1 de noviembre a las 12:00 la racha se ve rota y quedan 36 h para repararla.
 */
async function rachaRota(encendido = true, dias = 3, evento: PendingEvent = leccion) {
  const reloj = relojFalso();
  const services = await crearServicios({
    storage: memoria().storage,
    clock: reloj,
    featureFlags: interruptorFingido(encendido),
    levelPackRemote: paquetesFingidos('sin-red').remoto,
  });
  for (let i = 0; i < dias; i++) {
    await services.progress.getState().record([evento]);
    reloj.avanzar(DIA);
  }
  reloj.avanzar(2 * DIA);
  return { services, reloj };
}

describe('hoja de racha reparable', () => {
  it('con la racha rota muestra la racha perdida, el plazo y el botón del repaso extra', async () => {
    const { services } = await rachaRota();
    const { router } = renderApp(services);
    const hoja = await screen.findByTestId('streak-repair');
    expect(hoja).toHaveTextContent(
      'Se rompió tu racha de 3 días. Recupérala con un repaso extra antes de 48 h.',
    );
    expect(hoja).toHaveTextContent('Te quedan 36 h');
    await userEvent.click(screen.getByRole('button', { name: 'Hacer el repaso extra' }));
    expect(router.state.location.pathname).toBe('/practicar/sesion');
    // Lanzada desde Aprender, la sesión vuelve a Aprender al terminar.
    expect(router.state.location.state).toEqual({ exitTo: '/aprender' });
    expect(services.lesson.getState().lesson?.config).toMatchObject({
      mode: 'review',
      streakRepair: true,
    });
  });

  it('«Ahora no» la cierra por hoy, también al volver a montar el marco', async () => {
    const { services } = await rachaRota();
    const { unmount } = renderApp(services);
    await screen.findByTestId('streak-repair');
    await userEvent.click(screen.getByRole('button', { name: 'Ahora no' }));
    expect(screen.queryByTestId('streak-repair')).not.toBeInTheDocument();
    unmount();
    renderApp(services);
    await act(async () => {});
    expect(screen.queryByTestId('streak-repair')).not.toBeInTheDocument();
  });

  it('tras reparar no vuelve y la racha queda rellena', async () => {
    const { services } = await rachaRota();
    await services.progress
      .getState()
      .record([
        { ...leccion, payload: { ...leccion.payload, mode: 'review', streakRepair: true } },
      ]);
    // Racha 3 hasta el 29; rota el 1 de noviembre: 3 + 0 + 1.
    expect(services.progress.getState().progress.streak.streak).toBe(4);
    renderApp(services);
    await act(async () => {});
    expect(screen.queryByTestId('streak-repair')).not.toBeInTheDocument();
  });

  it('fuera de plazo no se muestra', async () => {
    const { services, reloj } = await rachaRota();
    reloj.avanzar(2 * DIA);
    renderApp(services);
    await act(async () => {});
    expect(screen.queryByTestId('streak-repair')).not.toBeInTheDocument();
  });

  it('con el interruptor apagado no se muestra', async () => {
    const { services } = await rachaRota(false);
    renderApp(services);
    await act(async () => {});
    expect(screen.queryByTestId('streak-repair')).not.toBeInTheDocument();
  });

  it('lanzada desde Practicar, la sesión vuelve a Practicar (sin estado de salida)', async () => {
    const { services } = await rachaRota();
    const { router } = renderApp(services, '/practicar');
    await screen.findByTestId('streak-repair');
    await userEvent.click(screen.getByRole('button', { name: 'Hacer el repaso extra' }));
    expect(router.state.location.pathname).toBe('/practicar/sesion');
    expect(router.state.location.state).toBeFalsy();
  });

  it('con la racha rota pero sin ninguna lección hecha (nada que repasar) no se muestra', async () => {
    const repaso: PendingEvent = {
      type: 'session_completed@1',
      payload: {
        mode: 'review',
        correct: 5,
        wrong: 0,
        answered: 5,
        durationSec: 60,
        outOfHearts: false,
      },
    };
    const { services } = await rachaRota(true, 3, repaso);
    expect(services.progress.getState().progress.lessonsDone).toEqual({});
    renderApp(services);
    await act(async () => {});
    expect(screen.queryByTestId('streak-repair')).not.toBeInTheDocument();
  });

  it('con una lección hecha tras la rotura (racha visible 1) sigue diciendo la racha perdida', async () => {
    // 12 días seguidos (27 oct – 7 nov) y luego el 10 de noviembre, con la gracia disponible, se ve rota.
    const { services } = await rachaRota(true, 12);
    await services.progress.getState().record([leccion]);
    expect(services.progress.getState().progress.streak.streak).toBe(1);
    renderApp(services);
    const hoja = await screen.findByTestId('streak-repair');
    expect(hoja).toHaveTextContent('Se rompió tu racha de 12 días.');
    expect(screen.getByTestId('streak').textContent).toBe('1');
  });
});
