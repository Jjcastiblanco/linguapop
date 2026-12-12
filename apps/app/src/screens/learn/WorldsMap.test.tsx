// @vitest-environment jsdom
import { buildTestLevelPacks } from '@linguapop/content';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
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

const [A1, A2] = buildTestLevelPacks();

/** `server.level_passed@1` ya traído del servidor y guardado en el dispositivo. */
const aprobado = (level: string, id = '00000000-0000-4000-8000-00000000a001') => ({
  id,
  type: 'server.level_passed@1',
  occurredAt: '2026-10-26T12:00:00.000Z',
  contentVersion: 0,
  payload: { level },
});

async function abrir({
  encendido = true,
  publicados = { A1: { version: 1, content: A1 } },
  guardado,
  eventos = [],
}: {
  encendido?: boolean;
  publicados?: Partial<Record<PackLevel, LevelPackSnapshot>> | 'sin-red';
  guardado?: LevelPackSnapshot;
  eventos?: unknown[];
} = {}) {
  const servidor = paquetesFingidos(publicados);
  const packStore = createMemoryPackStore();
  if (guardado) await packStore.put('A1', guardado);
  const mem = memoria();
  if (eventos.length > 0) mem.data.set('linguapop:events:v1', JSON.stringify(eventos));
  const services = await crearServicios({
    storage: mem.storage,
    clock: relojFalso(),
    featureFlags: interruptorFingido(encendido),
    levelPackRemote: servidor.remoto,
    packStore,
  });
  const app = renderApp(services, '/aprender');
  return { servidor, services, packStore, ...app };
}

function conAhorroDeDatos(activo: boolean) {
  Object.defineProperty(navigator, 'connection', {
    value: activo ? { saveData: true } : undefined,
    configurable: true,
  });
}

function conexion(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { value: online, configurable: true });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}

afterEach(() => {
  conAhorroDeDatos(false);
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
});

describe('mapa de mundos con paquetes por nivel', () => {
  it('primera vez: A1 se descarga y queda listo; los demás, cerrados con candado', async () => {
    const { packStore } = await abrir();
    const a1 = within(screen.getByTestId('world-A1'));
    await waitFor(() => expect(a1.getByText('Listo para usar sin conexión')).toBeInTheDocument());
    expect(await packStore.get('A1')).toEqual({ version: 1, content: A1 });
    const a2 = within(screen.getByTestId('world-A2'));
    expect(a2.getByText(/Aprueba A1 o haz la prueba de ubicación/)).toBeInTheDocument();
    expect(a2.getByText('🔒')).toBeInTheDocument();
    // Todo mundo cerrado pide aprobar TU NIVEL.
    expect(
      within(screen.getByTestId('world-C2')).getByText(/Aprueba A1 o haz la prueba de ubicación/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Descargar/ })).toBeNull();
  });

  it('un mundo listo entra a su camino; uno sin descargar o cerrado no', async () => {
    await abrir({ publicados: 'sin-red' });
    const a1 = within(screen.getByTestId('world-A1'));
    await screen.findByRole('button', { name: 'Descargar A1' });
    expect(a1.queryByRole('link')).toBeNull();
    expect(a1.getByText('Pronto: tu camino de A1')).toBeInTheDocument();
    expect(within(screen.getByTestId('world-A2')).queryByRole('link')).toBeNull();
  });

  it('A1 listo: toda la tarjeta dice «Tu camino de A1» y «Continuar · Unidad 1 de 3» y lleva a /mundo/A1', async () => {
    const { router } = await abrir();
    const a1 = within(screen.getByTestId('world-A1'));
    const tarjeta = await a1.findByRole('link', { name: /Continuar · Unidad 1 de 3/ });
    expect(tarjeta).toHaveTextContent('Tu camino de A1');
    expect(tarjeta).toHaveTextContent('Listo para usar sin conexión');
    expect(a1.queryByRole('button')).toBeNull();
    await userEvent.click(tarjeta);
    expect(router.state.location.pathname).toBe('/mundo/A1');
  });

  it('con ahorro de datos y versión nueva, «Actualizar A1» queda fuera de la tarjeta', async () => {
    conAhorroDeDatos(true);
    await abrir({
      publicados: { A1: { version: 3, content: A1 } },
      guardado: { version: 1, content: A1 },
    });
    const boton = await screen.findByRole('button', { name: 'Actualizar A1' });
    const tarjeta = within(screen.getByTestId('world-A1')).getByRole('link');
    expect(tarjeta).not.toContainElement(boton);
  });

  it('mientras descarga muestra «Descargando A1…» con barra', async () => {
    let soltar!: () => void;
    const pendiente = new Promise<void>((r) => (soltar = r));
    const servidor = paquetesFingidos({ A1: { version: 1, content: A1 } });
    const latest = servidor.remoto.latest;
    servidor.remoto.latest = async (level) => (await pendiente, latest(level));
    const services = await crearServicios({
      storage: memoria().storage,
      featureFlags: interruptorFingido(true),
      levelPackRemote: servidor.remoto,
      packStore: createMemoryPackStore(),
    });
    renderApp(services, '/aprender');
    const a1 = within(screen.getByTestId('world-A1'));
    await waitFor(() => expect(a1.getByRole('status')).toHaveTextContent('Descargando A1…'));
    await act(async () => soltar());
    await waitFor(() => expect(a1.getByText('Listo para usar sin conexión')).toBeInTheDocument());
  });

  it('con ahorro de datos no baja solo: «Descargar A1» lo baja al tocarlo', async () => {
    conAhorroDeDatos(true);
    const { servidor } = await abrir();
    const boton = await screen.findByRole('button', { name: 'Descargar A1' });
    expect(servidor.descargas).toEqual([]);
    await userEvent.click(boton);
    await waitFor(() =>
      expect(
        within(screen.getByTestId('world-A1')).getByText('Listo para usar sin conexión'),
      ).toBeInTheDocument(),
    );
    expect(servidor.descargas).toEqual(['A1']);
  });

  it('con ahorro de datos y versión nueva: «Actualizar A1» la baja', async () => {
    conAhorroDeDatos(true);
    const { servidor, packStore } = await abrir({
      publicados: { A1: { version: 3, content: A1 } },
      guardado: { version: 1, content: A1 },
    });
    const boton = await screen.findByRole('button', { name: 'Actualizar A1' });
    expect(servidor.descargas).toEqual([]);
    await userEvent.click(boton);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Actualizar A1' })).toBeNull());
    expect(await packStore.get('A1')).toEqual({ version: 3, content: A1 });
  });

  it('un paquete inválido deja A1 en error con el botón para reintentar', async () => {
    await abrir({ publicados: { A1: { version: 2, content: { roto: true } } } });
    const a1 = within(screen.getByTestId('world-A1'));
    await waitFor(() => expect(a1.getByText('No se pudo descargar A1.')).toBeInTheDocument());
    expect(a1.getByRole('button', { name: 'Descargar A1' })).toBeInTheDocument();
  });

  it('sin red con A1 guardado: banner sin conexión y A1 listo', async () => {
    await abrir({ publicados: 'sin-red', guardado: { version: 1, content: A1 } });
    act(() => conexion(false));
    expect(screen.getByTestId('offline-banner')).toHaveTextContent(
      'Sin conexión: puedes seguir con lo descargado.',
    );
    await waitFor(() =>
      expect(
        within(screen.getByTestId('world-A1')).getByText('Listo para usar sin conexión'),
      ).toBeInTheDocument(),
    );
    act(() => conexion(true));
    expect(screen.queryByTestId('offline-banner')).toBeNull();
  });

  it('sin red sin paquete: banner y A1 sin descargar con su botón', async () => {
    await abrir({ publicados: 'sin-red' });
    act(() => conexion(false));
    expect(screen.getByTestId('offline-banner')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Descargar A1' })).toBeInTheDocument();
  });

  it('con el interruptor apagado no hay banner ni consulta de paquetes', async () => {
    const { servidor } = await abrir({ encendido: false });
    act(() => conexion(false));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    expect(screen.queryByTestId('worlds-map')).toBeNull();
    expect(servidor.versiones).toBe(0);
    expect(servidor.descargas).toEqual([]);
  });
});

describe('nivel alcanzado y TU NIVEL', () => {
  const ambos = {
    A1: { version: 1, content: A1 },
    A2: { version: 2, content: A2 },
  } as Partial<Record<PackLevel, LevelPackSnapshot>>;

  it('sin niveles aprobados, A1 es TU NIVEL y no hay insignias', async () => {
    await abrir();
    const a1 = within(screen.getByTestId('world-A1'));
    await waitFor(() => expect(a1.getByText('Listo para usar sin conexión')).toBeInTheDocument());
    expect(a1.getByText('Mundo 1 · Tu nivel')).toBeInTheDocument();
    expect(screen.getByTestId('world-A1')).toHaveAttribute('data-view', 'current');
    expect(screen.queryByRole('img', { name: /Insignia/ })).toBeNull();
    expect(screen.queryByText('Nivel alcanzado')).toBeNull();
  });

  it('con A1 aprobado: A1 alcanzado con insignia y sin enlace; A2 TU NIVEL se baja y se abre', async () => {
    const { servidor } = await abrir({ publicados: ambos, eventos: [aprobado('A1')] });
    const a1 = within(screen.getByTestId('world-A1'));
    expect(a1.getByText('Nivel alcanzado')).toBeInTheDocument();
    expect(a1.getByRole('img', { name: 'Insignia A1' })).toHaveTextContent('🏅');
    expect(a1.queryByRole('link')).toBeNull();
    expect(screen.getByTestId('world-A1')).toHaveAttribute('data-view', 'reached');

    const a2 = within(screen.getByTestId('world-A2'));
    const tarjeta = await a2.findByRole('link', { name: /Continuar/ });
    expect(tarjeta).toHaveTextContent('Mundo 2 · Tu nivel');
    expect(tarjeta).toHaveTextContent('Tu camino de A2');
    expect(tarjeta).toHaveAttribute('href', '/mundo/A2');
    // Los aprobados también se bajan, para entrar con «Ir a un nivel anterior» sin red.
    await waitFor(() => expect([...servidor.descargas].sort()).toEqual(['A1', 'A2']));
    expect(
      within(screen.getByTestId('world-B1')).getByText(/Aprueba A2 o haz la prueba de ubicación/),
    ).toBeInTheDocument();
    expect(screen.getByTestId('world-B1')).toHaveAttribute('data-view', 'locked');
    for (const level of ['B2', 'C1', 'C2']) {
      expect(
        within(screen.getByTestId(`world-${level}`)).getByText(
          /Aprueba A2 o haz la prueba de ubicación/,
        ),
      ).toBeInTheDocument();
    }
  });

  it('dos eventos de A1 aprobado valen como uno', async () => {
    await abrir({
      publicados: ambos,
      eventos: [aprobado('A1'), aprobado('A1', '00000000-0000-4000-8000-00000000a002')],
    });
    expect(screen.getAllByRole('img', { name: /Insignia/ })).toHaveLength(1);
    expect(screen.getByTestId('world-A2')).toHaveAttribute('data-view', 'current');
  });

  it('un nivel inválido se ignora: todo sigue como sin niveles aprobados', async () => {
    await abrir({ eventos: [aprobado('Z9')] });
    expect(screen.getByTestId('world-A1')).toHaveAttribute('data-view', 'current');
    expect(screen.getByTestId('world-A2')).toHaveAttribute('data-view', 'locked');
  });

  it('con A1 aprobado y sin red: A1 alcanzado y A2 sin descargar, cada uno con su botón', async () => {
    await abrir({ publicados: 'sin-red', eventos: [aprobado('A1')] });
    expect(await screen.findByRole('button', { name: 'Descargar A2' })).toBeInTheDocument();
    const a1 = within(screen.getByTestId('world-A1'));
    expect(a1.getByText('Nivel alcanzado')).toBeInTheDocument();
    expect(a1.getByRole('button', { name: 'Descargar A1' })).toBeInTheDocument();
  });
});

describe('mapa en repaso libre (C2 aprobado)', () => {
  const ambos = {
    A1: { version: 1, content: A1 },
    A2: { version: 2, content: A2 },
  } as Partial<Record<PackLevel, LevelPackSnapshot>>;
  const todos = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].map((level, i) =>
    aprobado(level, `00000000-0000-4000-8000-00000000b00${i}`),
  );

  it('cada mundo alcanzado y listo enlaza a su camino, con su insignia', async () => {
    await abrir({ publicados: ambos, eventos: todos });
    for (const level of ['A1', 'A2']) {
      const mundo = within(screen.getByTestId(`world-${level}`));
      const enlace = await mundo.findByRole('link');
      expect(enlace).toHaveAttribute('href', `/mundo/${level}`);
      expect(enlace).toHaveTextContent('Nivel alcanzado');
      expect(mundo.getByRole('img', { name: `Insignia ${level}` })).toBeInTheDocument();
    }
    // Sin paquete, sigue sin enlace y con su botón de descarga fuera.
    const b1 = within(screen.getByTestId('world-B1'));
    expect(b1.queryByRole('link')).toBeNull();
  });

  it('sin C2 el alcanzado sigue sin enlace', async () => {
    await abrir({ publicados: ambos, eventos: todos.slice(0, 5) });
    const a1 = within(screen.getByTestId('world-A1'));
    await waitFor(() =>
      expect(screen.getByTestId('world-A1')).toHaveAttribute('data-state', 'ready'),
    );
    expect(a1.queryByRole('link')).toBeNull();
  });
});

describe('repaso de hoy en el mapa', () => {
  const DIA = 24 * 3600 * 1000;
  const acierto = (exerciseId: string) => ({
    type: 'exercise_answered@1' as const,
    payload: { exerciseId, correct: true, mode: 'lesson' as const },
  });

  /** A1 con unidades, lecciones y ejercicios propios (ids que no están en el curso de siempre). */
  const A1Propio = JSON.parse(JSON.stringify(A1).replaceAll('"u-', '"pk-u-')) as typeof A1;

  async function preparar({
    encendido = true,
    aciertos = [],
    dias = 0,
    content = A1!,
    eventos = [],
  }: {
    encendido?: boolean;
    aciertos?: string[];
    dias?: number;
    content?: LevelPackSnapshot['content'];
    eventos?: unknown[];
  } = {}) {
    const clock = relojFalso();
    const mem = memoria();
    if (eventos.length > 0) mem.data.set('linguapop:events:v1', JSON.stringify(eventos));
    const services = await crearServicios({
      storage: mem.storage,
      clock,
      featureFlags: interruptorFingido(encendido),
      levelPackRemote: paquetesFingidos({ A1: { version: 1, content } }).remoto,
      packStore: createMemoryPackStore(),
    });
    const store = services.progress.getState();
    await store.record([{ type: 'settings_changed@1', payload: { plan: 'free' } }]);
    if (aciertos.length > 0) await store.record(aciertos.map(acierto));
    clock.avanzar(dias * DIA);
    return { services, ...renderApp(services, '/aprender') };
  }

  it('con vencidos, la tarjeta va arriba de los mundos con el contador (plan gratis)', async () => {
    await preparar({ aciertos: ['u-saludos-e01', 'u-saludos-e02', 'u-saludos-e03'], dias: 2 });
    const tarjeta = await screen.findByTestId('daily-review');
    expect(tarjeta).toHaveTextContent('3 por repasar');
    expect(tarjeta).toBeEnabled();
    const mapa = screen.getByTestId('worlds-map');
    expect(mapa.contains(tarjeta)).toBe(false);
    expect(tarjeta.compareDocumentPosition(mapa) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('al tocarla empieza un repaso y al terminar vuelve a Aprender', async () => {
    const { services, router } = await preparar({
      aciertos: ['u-saludos-e01', 'u-saludos-e02'],
      dias: 2,
    });
    await userEvent.click(await screen.findByTestId('daily-review'));
    expect(router.state.location.pathname).toBe('/practicar/sesion');
    expect(router.state.location.state).toEqual({ exitTo: '/aprender' });
    expect(services.lesson.getState().lesson?.config.mode).toBe('review');
  });

  it('un vencido solo de un paquete descargado cuenta y entra al repaso', async () => {
    const id = A1Propio!.units[0]!.exercises[0]!.id;
    expect(id.startsWith('pk-u-')).toBe(true);
    const { services } = await preparar({ aciertos: [id], dias: 2, content: A1Propio! });
    const a1 = within(screen.getByTestId('world-A1'));
    await waitFor(() => expect(a1.getByText('Listo para usar sin conexión')).toBeInTheDocument());
    const tarjeta = screen.getByTestId('daily-review');
    await waitFor(() => expect(tarjeta).toHaveTextContent('1 por repasar'));
    await userEvent.click(tarjeta);
    const ids = services.lesson.getState().lesson?.config.exercises.map((e) => e.id);
    expect(ids).toHaveLength(1);
    expect(ids?.[0]).toContain(id);
  });

  it('con C2 aprobado, los vencidos de A1 siguen contando y entran al repaso', async () => {
    const id = A1Propio!.units[0]!.exercises[0]!.id;
    const todos = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].map((level, i) =>
      aprobado(level, `00000000-0000-4000-8000-00000000b00${i}`),
    );
    const { services } = await preparar({
      aciertos: [id],
      dias: 2,
      content: A1Propio!,
      eventos: todos,
    });
    expect(services.progress.getState().progress.levelsPassed).toContain('C2');
    const tarjeta = screen.getByTestId('daily-review');
    await waitFor(() => expect(tarjeta).toHaveTextContent('1 por repasar'));
    await userEvent.click(tarjeta);
    const ids = services.lesson.getState().lesson?.config.exercises.map((e) => e.id);
    expect(ids?.[0]).toContain(id);
  });

  it('sin vencidos la tarjeta se ve deshabilitada y dice que estás al día', async () => {
    await preparar({ aciertos: ['u-saludos-e01'] });
    const tarjeta = await screen.findByTestId('daily-review');
    expect(tarjeta).toHaveTextContent('Estás al día');
    expect(tarjeta).toBeDisabled();
  });

  it('con el interruptor apagado, el camino de siempre con su tarjeta y sin mapa', async () => {
    await preparar({ encendido: false, aciertos: ['u-saludos-e01'], dias: 2 });
    expect(screen.getByTestId('daily-review')).toHaveTextContent('1 por repasar');
    expect(screen.queryByTestId('worlds-map')).toBeNull();
    expect(document.querySelectorAll('[data-testid^="unit-"]')).toHaveLength(5);
  });
});
