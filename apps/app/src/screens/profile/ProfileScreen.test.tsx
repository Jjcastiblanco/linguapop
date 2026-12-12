// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Auth, EraseResult, PendingEvent, ProgressRemote } from '@linguapop/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestLevelPacks } from '@linguapop/content';
import { createMemoryPackStore } from '../../composition/adapters/indexeddb-pack-store';
import {
  crearServicios,
  interruptorFingido,
  memoria,
  paquetesFingidos,
  relojFalso,
  renderApp,
} from '../../test/helpers';

const DIA = 86_400_000;
const MIERCOLES = Date.UTC(2026, 9, 28, 12, 0, 0);

const sesion = (correct: number): PendingEvent => ({
  type: 'session_completed@1',
  payload: {
    mode: 'lesson',
    unitId: 'u-saludos',
    lessonId: 'u-saludos-l1',
    correct,
    wrong: 0,
    answered: correct,
    durationSec: 60,
    outOfHearts: false,
  },
});

async function abrir(
  opts: { storage?: ReturnType<typeof memoria>['storage']; antes?: PendingEvent[] } = {},
) {
  const storage = opts.storage ?? memoria().storage;
  const clock = relojFalso(MIERCOLES);
  const services = await crearServicios({ storage, clock });
  if (opts.antes?.length) await services.progress.getState().record(opts.antes);
  const app = renderApp(services, '/perfil');
  return { services, clock, storage, ...app };
}

const progreso = (s: Awaited<ReturnType<typeof abrir>>['services']) =>
  s.progress.getState().progress;
const interruptor = (nombre: string) => screen.getByRole('switch', { name: nombre });

afterEach(() => vi.restoreAllMocks());

describe('estadísticas y gráfico', () => {
  it('muestra las estadísticas del progreso', async () => {
    await abrir({ antes: [sesion(10)] });
    const stats = screen.getByLabelText('Estadísticas');
    expect(within(stats).getByText('🔥 Racha').nextSibling).toHaveTextContent('1 días');
    expect(within(stats).getByText('⚡ XP total').nextSibling).toHaveTextContent('120');
    expect(within(stats).getByText('📚 Lecciones').nextSibling).toHaveTextContent('1');
    expect(within(stats).getByText('🎯 Precisión').nextSibling).toHaveTextContent('100%');
  });

  it('el gráfico suma el XP de cada día y deja la última barra para hoy', async () => {
    const { services, clock } = await abrir({ antes: [sesion(10)] });
    clock.avanzar(DIA);
    await act(() => services.progress.getState().record([sesion(5)]));
    const barras = screen.getAllByTestId(/^bar-/);
    expect(barras).toHaveLength(7);
    expect(barras.at(-1)).toHaveAttribute('data-testid', 'bar-2026-10-29');
    expect(barras.at(-1)).toHaveAttribute(
      'data-xp',
      String(progreso(services).xpByDay['2026-10-29']),
    );
    expect(screen.getByTestId('bar-2026-10-28')).toHaveAttribute(
      'data-xp',
      String(progreso(services).xpByDay['2026-10-28']),
    );
    expect(screen.getByTestId('bar-2026-10-23')).toHaveAttribute('data-xp', '0');
  });
});

describe('logros', () => {
  it('cuenta los desbloqueados y atenúa el resto', async () => {
    await abrir({ antes: [sesion(10)] });
    const lista = screen.getByRole('region', { name: 'Logros' });
    expect(
      within(lista)
        .getByText(/Primer paso/)
        .closest('li'),
    ).toHaveAttribute('data-unlocked', 'true');
    expect(
      within(lista)
        .getAllByRole('listitem')
        .some((li) => li.getAttribute('data-unlocked') === 'false'),
    ).toBe(true);
    expect(within(lista).getByText(/^🏆 Logros \(\d+\/\d+\)$/)).toBeInTheDocument();
  });
});

describe('ajustes', () => {
  it('plan, meta y nombre se guardan como eventos y sobreviven a recargar', async () => {
    const { storage, services } = await abrir();
    await userEvent.click(interruptor('Plan PRO (todo desbloqueado)'));
    await userEvent.click(screen.getByRole('button', { name: '100 XP' }));
    await userEvent.click(screen.getByRole('button', { name: /Cambiar nombre/ }));
    const campo = screen.getByRole('textbox', { name: 'Tu nombre' });
    await userEvent.clear(campo);
    await userEvent.type(campo, '  Ana  ');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(progreso(services).settings.displayName).toBe('Ana'));
    expect(progreso(services).settings).toMatchObject({ plan: 'free', dailyGoalXp: 100 });

    const otra = await crearServicios({ storage, clock: relojFalso(MIERCOLES) });
    expect(progreso(otra).settings).toMatchObject({
      plan: 'free',
      dailyGoalXp: 100,
      displayName: 'Ana',
    });
  });

  it('un nombre vacío no se puede guardar', async () => {
    const { services } = await abrir();
    const antes = services.progress.getState().events.length;
    await userEvent.click(screen.getByRole('button', { name: /Cambiar nombre/ }));
    await userEvent.clear(screen.getByRole('textbox', { name: 'Tu nombre' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Tu nombre' }), '   ');
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled();
    expect(services.progress.getState().events).toHaveLength(antes);
  });

  it('tema, sonido y subtítulos se guardan en el dispositivo y sobreviven a recargar', async () => {
    const { storage, services } = await abrir();
    expect(interruptor('Sonidos')).toBeChecked();
    await userEvent.click(interruptor('Sonidos'));
    await userEvent.click(interruptor('Subtítulos en llamadas'));
    await userEvent.click(interruptor('Modo oscuro'));
    expect(services.ui.getState()).toMatchObject({ sound: false, subtitles: false, theme: 'dark' });

    const otra = await crearServicios({ storage });
    expect(otra.ui.getState()).toMatchObject({ sound: false, subtitles: false, theme: 'dark' });
  });
});

describe('exportar, importar y borrar', () => {
  async function exportar(services: Awaited<ReturnType<typeof abrir>>['services']) {
    const blobs: Blob[] = [];
    URL.createObjectURL = (b: Blob | MediaSource) => (blobs.push(b as Blob), 'blob:x');
    URL.revokeObjectURL = () => undefined;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await userEvent.click(screen.getByRole('button', { name: /Exportar progreso/ }));
    expect(blobs).toHaveLength(1);
    const texto = await new Promise<string>((ok) => {
      const lector = new FileReader();
      lector.onload = () => ok(String(lector.result));
      lector.readAsText(blobs[0]!);
    });
    return new File([texto], 'linguapop-progreso.json', { type: 'application/json' });
  }

  it('exportar seguido de importar reproduce el mismo estado', async () => {
    const origen = await abrir({
      antes: [
        sesion(10),
        { type: 'settings_changed@1', payload: { displayName: 'Ana', dailyGoalXp: 100 } },
      ],
    });
    const archivo = await exportar(origen.services);
    origen.unmount();

    const destino = await abrir();
    expect(progreso(destino.services)).not.toEqual(progreso(origen.services));
    await userEvent.upload(screen.getByTestId('import-file'), archivo);
    expect(await screen.findByText('✅ Progreso importado')).toBeInTheDocument();
    expect(progreso(destino.services)).toEqual(progreso(origen.services));
    expect(screen.getByTestId('profile-name')).toHaveTextContent('Ana');
  });

  it('un archivo inválido avisa y no cambia el progreso', async () => {
    const { services } = await abrir({ antes: [sesion(10)] });
    const antes = progreso(services);
    await userEvent.upload(
      screen.getByTestId('import-file'),
      new File(['{no es json'], 'malo.json', { type: 'application/json' }),
    );
    expect(await screen.findByText('Archivo no válido')).toBeInTheDocument();
    expect(progreso(services)).toEqual(antes);
  });

  it('borrar pide confirmación; cancelar no cambia nada', async () => {
    const { services } = await abrir({ antes: [sesion(10)] });
    await userEvent.click(screen.getByRole('button', { name: 'Borrar todo el progreso' }));
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(progreso(services).xp).toBeGreaterThan(0);
  });

  it('el aviso dice que también se pierden los niveles aprobados y el XP de la liga', async () => {
    await abrir({ antes: [sesion(10)] });
    await userEvent.click(screen.getByRole('button', { name: 'Borrar todo el progreso' }));
    expect(within(screen.getByRole('dialog')).getByText(/niveles aprobados/)).toHaveTextContent(
      /XP de la liga de esta semana, en todos tus dispositivos/,
    );
  });

  it('confirmar el borrado deja el progreso en cero', async () => {
    const { services } = await abrir({ antes: [sesion(10)] });
    await userEvent.click(screen.getByRole('button', { name: 'Borrar todo el progreso' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sí, borrar todo' }));
    expect(await screen.findByText('Progreso borrado')).toBeInTheDocument();
    expect(progreso(services).xp).toBe(0);
    expect(progreso(services).stats.lessons).toBe(0);
  });
});

describe('borrar todo el progreso con cuenta', () => {
  /** Una cuenta con la sesión abierta y un servidor que responde `respuesta` al borrar. */
  async function conCuenta(respuesta: EraseResult | Promise<EraseResult>) {
    const cuenta = { id: 'u1', email: 'ana@prueba.test' };
    const auth: Auth = {
      available: () => true,
      account: () => cuenta,
      subscribe: () => () => undefined,
      signUp: async () => ({ kind: 'failed', reason: 'error' }),
      signIn: async () => ({ kind: 'failed', reason: 'error' }),
      signOut: async () => undefined,
      googleAvailable: () => false,
      signInWithGoogle: async () => ({ kind: 'failed', reason: 'error' }),
      deleteAccount: async () => ({ kind: 'failed', reason: 'error' }),
    };
    const erase = vi.fn(async () => respuesta);
    const progressRemote: ProgressRemote = {
      available: () => true,
      push: async (events) => ({ accepted: events.map((e) => e.id), rejected: [] }),
      pull: async () => ({ events: [], rejected: [], cursor: null, resetAt: null }),
      erase,
    };
    const services = await crearServicios({
      storage: memoria().storage,
      clock: relojFalso(MIERCOLES),
      auth,
      progressRemote,
    });
    await services.progress.getState().record([sesion(10)]);
    renderApp(services, '/perfil');
    await userEvent.click(screen.getByRole('button', { name: 'Borrar todo el progreso' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sí, borrar todo' }));
    return { services, erase };
  }

  it('borra en el servidor y deja el progreso en cero', async () => {
    const { services, erase } = await conCuenta({ kind: 'ok' });
    expect(await screen.findByText('Progreso borrado')).toBeInTheDocument();
    expect(erase).toHaveBeenCalledTimes(1);
    expect(progreso(services).xp).toBe(0);
    expect(services.composition.auth.account()).not.toBeNull();
  });

  it.each([
    ['network', 'Necesitas conexión para borrar tu progreso.'],
    ['error', 'No se pudo borrar el progreso. Inténtalo de nuevo.'],
  ] as const)('si falla (%s) avisa y no borra nada', async (reason, texto) => {
    const { services } = await conCuenta({ kind: 'failed', reason });
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(texto);
    expect(screen.queryByText('Progreso borrado')).not.toBeInTheDocument();
    expect(progreso(services).xp).toBeGreaterThan(0);
  });

  it('un fallo que llega con el aviso cerrado no aparece al reabrirlo', async () => {
    let responder!: (r: EraseResult) => void;
    await conCuenta(new Promise<EraseResult>((r) => (responder = r)));
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => responder({ kind: 'failed', reason: 'network' }));
    await userEvent.click(screen.getByRole('button', { name: 'Borrar todo el progreso' }));
    expect(within(screen.getByRole('dialog')).queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('instalar la app', () => {
  function instalador() {
    let disponible = false;
    const oyentes = new Set<() => void>();
    const prompt = vi.fn(async () => 'accepted' as const);
    return {
      prompt,
      ofrecer() {
        disponible = true;
        oyentes.forEach((o) => o());
      },
      install: {
        available: () => disponible,
        subscribe: (o: () => void) => (oyentes.add(o), () => void oyentes.delete(o)),
        prompt,
        onInstalled: () => () => undefined,
      },
    };
  }

  it('la tarjeta aparece cuando el navegador permite instalar y lanza el aviso', async () => {
    const inst = instalador();
    const services = await crearServicios({ storage: memoria().storage, install: inst.install });
    renderApp(services, '/perfil');
    expect(screen.queryByText('Instalar LinguaPop')).not.toBeInTheDocument();
    act(() => inst.ofrecer());
    expect(screen.getByText('Instalar LinguaPop')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Instalar' }));
    expect(inst.prompt).toHaveBeenCalledTimes(1);
  });
});

describe('Mi progreso', () => {
  const resp = (correct: boolean): PendingEvent => ({
    type: 'exercise_answered@1',
    payload: { exerciseId: 'u-saludos-e03', correct, mode: 'lesson' },
  });

  it('sin repasos muestra 0 % y la retención como «—»', async () => {
    await abrir();
    expect(screen.getByTestId('mastery-skill-listen')).toHaveAttribute('data-percent', '0');
    expect(screen.getByTestId('retention7')).toHaveTextContent('—');
  });

  it('muestra la habilidad «Leer» y sube cuando se domina una pregunta de lectura', async () => {
    const { services, clock } = await abrir();
    expect(screen.getByTestId('mastery-skill-read')).toHaveAttribute('data-percent', '0');
    const pregunta: PendingEvent = {
      type: 'exercise_answered@1',
      payload: { exerciseId: 'read-saludos-1-q1', correct: true, mode: 'practice' },
    };
    for (const dias of [0, 1, 8, 38]) {
      clock.set(MIERCOLES + dias * DIA);
      await act(() => services.progress.getState().record([pregunta]));
    }
    expect(progreso(services).reviews['read-saludos-1-q1']?.mastered).toBe(true);
    expect(
      Number(screen.getByTestId('mastery-skill-read').getAttribute('data-percent')),
    ).toBeGreaterThan(0);
    expect(screen.getByText('Leer')).toBeInTheDocument();
  });

  it('tras dominar un ejercicio sube el porcentaje de su unidad y habilidad', async () => {
    const { services, clock } = await abrir();
    for (const dias of [0, 1, 8, 38]) {
      clock.set(MIERCOLES + dias * DIA);
      await act(() => services.progress.getState().record([resp(true)]));
    }
    expect(progreso(services).reviews['u-saludos-e03']?.mastered).toBe(true);
    const unidad = screen.getByTestId('mastery-unit-u-saludos');
    expect(Number(unidad.getAttribute('data-percent'))).toBeGreaterThan(0);
    expect(screen.getByTestId('retention7')).toHaveTextContent('—');
  });

  it('con cinco repasos a +7 muestra el porcentaje de retención', async () => {
    const { services, clock } = await abrir();
    const ids = [
      'u-saludos-e01',
      'u-saludos-e02',
      'u-saludos-e03',
      'u-saludos-e04',
      'u-saludos-e05',
    ];
    const responder = (aciertos: boolean[]) =>
      ids.map((exerciseId, i) => ({
        type: 'exercise_answered@1' as const,
        payload: { exerciseId, correct: aciertos[i]!, mode: 'lesson' as const },
      }));
    for (const [dias, aciertos] of [
      [0, [true, true, true, true, true]],
      [1, [true, true, true, true, true]],
      [8, [true, true, true, false, false]],
    ] as const) {
      clock.set(MIERCOLES + dias * DIA);
      await act(() => services.progress.getState().record(responder([...aciertos])));
    }
    expect(screen.getByTestId('retention7')).toHaveTextContent('60%');
  });
});

describe('Nivel estimado', () => {
  const lec = (unitId: string, n: number): PendingEvent[] =>
    Array.from({ length: n }, (_, i) => ({
      type: 'session_completed@1' as const,
      payload: {
        mode: 'lesson' as const,
        unitId,
        lessonId: `${unitId}-l${i + 1}`,
        correct: 5,
        wrong: 0,
        answered: 5,
        durationSec: 30,
        outOfHearts: false,
      },
    }));

  it('sin avance dice Inicial y muestra la nota de estimación', async () => {
    await abrir();
    expect(screen.getByTestId('estimated-level')).toHaveTextContent('Inicial');
    expect(screen.getByText(/es una estimación/i)).toBeInTheDocument();
  });

  it('con la unidad 3 completa por la prueba de nivel dice A1', async () => {
    const { services } = await abrir();
    const u3 = services.composition.course.units[2]!;
    await act(() =>
      services.progress.getState().record([
        {
          type: 'session_completed@1',
          payload: {
            mode: 'test',
            unitId: u3.id,
            lessonId: u3.lessons[0]!.id,
            correct: 10,
            wrong: 0,
            answered: 10,
            durationSec: 60,
            outOfHearts: false,
          },
        },
      ]),
    );
    expect(screen.getByTestId('estimated-level')).toHaveTextContent(/^A1$/);
  });

  it('con una lección jugada dice A1 en curso', async () => {
    await abrir({ antes: lec('u-saludos', 1) });
    expect(screen.getByTestId('estimated-level')).toHaveTextContent('A1 en curso');
  });
});

describe('modo inmersión', () => {
  afterEach(async () => {
    const { setInterfaceLanguage } = await import('../../i18n');
    setInterfaceLanguage('es');
  });

  it('el interruptor pone toda la interfaz en inglés, registra el cambio y vuelve al español', async () => {
    const { services } = await abrir();
    expect(interruptor('Modo inmersión (interfaz en inglés)')).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await userEvent.click(interruptor('Modo inmersión (interfaz en inglés)'));
    expect(progreso(services).settings.immersion).toBe(true);
    // La interfaz entera cambia, incluida la navegación y el propio interruptor.
    expect(await screen.findByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: 'Immersion mode (interface in English)' }),
    ).toBeChecked();
    expect(screen.getByLabelText('Settings')).toBeInTheDocument();
    expect(screen.queryByLabelText('Ajustes')).toBeNull();
    expect(document.documentElement.lang).toBe('en');
    const cambios = services.progress
      .getState()
      .events.filter((e) => e.type === 'settings_changed@1')
      .map((e) => e.payload);
    expect(cambios.at(-1)).toEqual({ immersion: true });

    await userEvent.click(
      screen.getByRole('switch', { name: 'Immersion mode (interface in English)' }),
    );
    expect(progreso(services).settings.immersion).toBe(false);
    expect(await screen.findByLabelText('Ajustes')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('es');
    expect(
      services.progress
        .getState()
        .events.filter((e) => e.type === 'settings_changed@1')
        .map((e) => e.payload)
        .slice(-2),
    ).toEqual([{ immersion: true }, { immersion: false }]);
  });

  it('con el modo activo al arrancar la interfaz sale en inglés y se conserva al recargar', async () => {
    const storage = memoria().storage;
    const primera = await abrir({ storage });
    await userEvent.click(interruptor('Modo inmersión (interfaz en inglés)'));
    primera.unmount();
    await abrir({ storage });
    expect(await screen.findByLabelText('Settings')).toBeInTheDocument();
  });
});

describe('Mi progreso con el currículo nuevo', () => {
  const [A1] = buildTestLevelPacks();

  async function abrirConCurriculo({ encendido = true, conPaquete = true } = {}) {
    const packStore = createMemoryPackStore();
    if (conPaquete) await packStore.put('A1', { version: 1, content: A1 });
    const services = await crearServicios({
      storage: memoria().storage,
      clock: relojFalso(MIERCOLES),
      featureFlags: interruptorFingido(encendido),
      levelPackRemote: paquetesFingidos('sin-red').remoto,
      packStore,
    });
    renderApp(services, '/perfil');
    return services;
  }

  it('muestra TU NIVEL con sus cuatro barras', async () => {
    await abrirConCurriculo();
    const seccion = within(screen.getByRole('region', { name: '🎓 Mi progreso' }));
    expect(seccion.getByText('Tu nivel: A1')).toBeInTheDocument();
    expect(await seccion.findByTestId('skill-bars')).toBeInTheDocument();
    expect(seccion.getAllByTestId(/^skill-(read|write|listen|speak)$/)).toHaveLength(4);
    expect(seccion.queryByTestId('retention7')).toBeNull();
  });

  it('sin el paquete de tu nivel en el aparato no hay barras (sin error)', async () => {
    await abrirConCurriculo({ conPaquete: false });
    const seccion = within(screen.getByRole('region', { name: '🎓 Mi progreso' }));
    expect(seccion.getByText('Tu nivel: A1')).toBeInTheDocument();
    expect(seccion.queryByTestId('skill-bars')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('con el interruptor apagado queda «Mi progreso» de siempre', async () => {
    await abrirConCurriculo({ encendido: false });
    expect(screen.getByTestId('retention7')).toBeInTheDocument();
    expect(screen.queryByTestId('skill-bars')).toBeNull();
    expect(screen.queryByText('Tu nivel: A1')).toBeNull();
  });
});
