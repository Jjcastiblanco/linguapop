// @vitest-environment jsdom
import { buildTestLevelPacks, type Exercise, type LevelPack } from '@linguapop/content';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LevelPackSnapshot, PackLevel } from '@linguapop/domain';
import { createMemoryPackStore } from '../../composition/adapters/indexeddb-pack-store';
import {
  crearServicios,
  interruptorFingido,
  memoria,
  paquetesFingidos,
  relojFalso,
  renderApp,
} from '../../test/helpers';
import { SALUDOS } from '../../test/curso-de-prueba';

/**
 * El A1 de prueba con la primera lección de Saludos reducida a un ejercicio de elegir y otro de
 * escribir, sin «Palabras nuevas», para entrar directo al ejercicio. El enunciado de elegir se
 * marca para comprobar que se juega lo del paquete y no lo del curso de siempre.
 */
function paqueteA1(): LevelPack {
  const [a1] = buildTestLevelPacks();
  return {
    ...a1!,
    units: a1!.units.map((u, i) =>
      i !== 0
        ? u
        : {
            ...u,
            exercises: u.exercises.map((e) =>
              e.id === SALUDOS.mc[0] && e.type === 'mc'
                ? { ...e, prompt: `${e.prompt} (paquete)` }
                : e,
            ),
            lessons: u.lessons.map((l, j) => {
              if (j !== 0) return l;
              const { teach: _semilla, ...sinTeach } = l;
              void _semilla;
              return { ...sinTeach, exerciseIds: [SALUDOS.mc[0], SALUDOS.write[0]] };
            }),
          },
    ),
  };
}

const A1 = paqueteA1();
const saludos = A1.units[0]!;
const ejercicio = (id: string): Exercise => saludos.exercises.find((e) => e.id === id)!;
const L1 = `/mundo/A1/leccion/${saludos.id}/${saludos.lessons[0]!.id}`;

async function abrir(
  ruta: string,
  {
    encendido = true,
    publicados = 'sin-red',
    guardado = { version: 1, content: A1 },
  }: {
    encendido?: boolean;
    publicados?: Partial<Record<PackLevel, LevelPackSnapshot>> | 'sin-red';
    guardado?: LevelPackSnapshot | null;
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

async function responderBien(e: Exercise) {
  if (e.type === 'mc')
    await userEvent.click(
      screen.getByRole('button', { name: new RegExp(e.options[e.answerIndex]!.text) }),
    );
  else if (e.type === 'write') await userEvent.type(screen.getByRole('textbox'), e.en);
}
const boton = (name: string) => userEvent.click(screen.getByRole('button', { name }));
async function responderMal(e: Exercise) {
  if (e.type === 'mc')
    await userEvent.click(
      screen.getByRole('button', {
        name: new RegExp(e.options[(e.answerIndex + 1) % e.options.length]!.text),
      }),
    );
  else if (e.type === 'write') await userEvent.type(screen.getByRole('textbox'), 'zzz');
}

describe('lección de un mundo', () => {
  it('sin red, se juega con los ejercicios del paquete, vuelve al mundo y el nodo queda hecho', async () => {
    const { services, router } = await abrir('/mundo/A1');
    await userEvent.click(await screen.findByTestId(`node-${saludos.lessons[0]!.id}`));
    expect(router.state.location.pathname).toBe(L1);
    expect(await screen.findByText(/\(paquete\)/)).toBeInTheDocument();

    for (const id of [SALUDOS.mc[0], SALUDOS.write[0]]) {
      await responderBien(ejercicio(id));
      await boton('Comprobar');
      await boton('Continuar');
    }
    expect(screen.getByRole('heading', { name: '¡Lección completada!' })).toBeInTheDocument();
    const tipos = services.progress.getState().events.map((e) => e.type);
    expect(tipos.at(-1)).toBe('session_completed@1');
    expect(services.progress.getState().progress.lessonsDone[saludos.id]).toBe(1);

    await boton('Continuar');
    await waitFor(() => expect(router.state.location.pathname).toBe('/mundo/A1'));
    expect(screen.getByTestId(`node-${saludos.lessons[0]!.id}`)).toHaveAttribute(
      'data-status',
      'done',
    );
    expect(screen.getByTestId(`node-${saludos.lessons[1]!.id}`)).toHaveAttribute(
      'data-status',
      'current',
    );
  });

  it('con menos de 80 % no abre la siguiente, lo dice y deja repetir; al repetir con 100 % aprueba', async () => {
    const { services, router } = await abrir(L1);
    await screen.findByText(/\(paquete\)/);
    await responderBien(ejercicio(SALUDOS.mc[0]));
    await boton('Comprobar');
    await boton('Continuar');
    await responderMal(ejercicio(SALUDOS.write[0]));
    await boton('Comprobar');
    await boton('Continuar');

    expect(await screen.findByRole('heading', { name: '¡Casi lo logras!' })).toBeInTheDocument();
    expect(screen.getByTestId('result-lesson')).toHaveTextContent(
      'Necesitas 80 % para pasar; lograste 50 %.',
    );
    expect(screen.queryByTestId('confetti')).toBeNull();
    const ultimo = services.progress.getState().events.at(-1);
    expect(ultimo?.type === 'session_completed@1' && ultimo.payload.level).toBe('A1');
    expect(services.progress.getState().progress.lessonsDone[saludos.id] ?? 0).toBe(0);
    expect(services.progress.getState().progress.xp).toBeGreaterThan(0); // da XP como hoy

    await boton('Repetir lección');
    expect(router.state.location.pathname).toBe(L1);
    await screen.findByText(/\(paquete\)/);
    for (const id of [SALUDOS.mc[0], SALUDOS.write[0]]) {
      await responderBien(ejercicio(id));
      await boton('Comprobar');
      await boton('Continuar');
    }
    expect(screen.getByTestId('result-lesson')).toHaveTextContent(
      '¡Aprobaste la lección con 100 %!',
    );
    expect(screen.queryByRole('button', { name: 'Repetir lección' })).toBeNull();
    expect(services.progress.getState().progress.lessonsDone[saludos.id]).toBe(1);
  });

  it('salir de la lección vuelve al mundo', async () => {
    const { router } = await abrir(L1);
    await screen.findByText(/\(paquete\)/);
    await boton('Salir de la lección');
    const dialogo = screen.getByRole('dialog', { name: '¿Salir de la lección?' });
    await userEvent.click(within(dialogo).getByRole('button', { name: 'Salir' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/mundo/A1'));
  });

  it('una lección cerrada por URL redirige al mundo sin empezar sesión', async () => {
    const { services, router } = await abrir(
      `/mundo/A1/leccion/${saludos.id}/${saludos.lessons[2]!.id}`,
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/mundo/A1'));
    expect(services.lesson.getState().lesson).toBeNull();
    expect(services.progress.getState().events).toHaveLength(0);
  });

  it('una unidad o lección que no está en el paquete redirige al mundo', async () => {
    const a = await abrir('/mundo/A1/leccion/u-viajes/u-viajes-l1');
    await waitFor(() => expect(a.router.state.location.pathname).toBe('/mundo/A1'));
    a.unmount();
    const b = await abrir(`/mundo/A1/leccion/${saludos.id}/no-existe`);
    await waitFor(() => expect(b.router.state.location.pathname).toBe('/mundo/A1'));
  });

  it('sin paquete o con el interruptor apagado redirige a Aprender', async () => {
    const sinPaquete = await abrir(L1, { guardado: null });
    await waitFor(() => expect(sinPaquete.router.state.location.pathname).toBe('/aprender'));
    expect(sinPaquete.services.lesson.getState().lesson).toBeNull();
    sinPaquete.unmount();

    const apagado = await abrir(L1, { encendido: false });
    await waitFor(() => expect(apagado.router.state.location.pathname).toBe('/aprender'));
    expect(apagado.services.lesson.getState().lesson).toBeNull();
  });
});
