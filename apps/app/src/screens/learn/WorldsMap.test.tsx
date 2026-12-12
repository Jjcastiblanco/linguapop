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

const [A1] = buildTestLevelPacks();

async function abrir({
  encendido = true,
  publicados = { A1: { version: 1, content: A1 } },
  guardado,
}: {
  encendido?: boolean;
  publicados?: Partial<Record<PackLevel, LevelPackSnapshot>> | 'sin-red';
  guardado?: LevelPackSnapshot;
} = {}) {
  const servidor = paquetesFingidos(publicados);
  const packStore = createMemoryPackStore();
  if (guardado) await packStore.put('A1', guardado);
  const services = await crearServicios({
    storage: memoria().storage,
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
    expect(
      within(screen.getByTestId('world-C2')).getByText(/Aprueba C1 o haz la prueba de ubicación/),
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
