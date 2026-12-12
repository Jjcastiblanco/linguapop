import { describe, expect, it, vi } from 'vitest';
import type { Account, Auth, ClientVersionRemote } from '@linguapop/domain';
import { createLocalStore } from '../composition/adapters/local-store';
import { unavailableClientVersion } from '../composition/adapters/supabase-client-version';
import { memoria, minimaFingida } from '../test/helpers';
import { CLIENT_VERSION } from '../version';
import {
  MIN_CLIENT_VERSION_KEY,
  clientVersionGate,
  createClientVersionStore,
  startClientVersionRefresh,
} from './client-version-store';

/** Una app con versión 1, como la de hoy. */
function crear(remote: ClientVersionRemote, guardada?: string) {
  const m = memoria();
  if (guardada !== undefined) m.data.set(MIN_CLIENT_VERSION_KEY, guardada);
  const store = createClientVersionStore(createLocalStore(m.storage), remote, 1);
  return {
    m,
    store,
    arrancar: () =>
      store
        .getState()
        .load()
        .then(() => store.getState().refresh()),
  };
}

describe('versión mínima de la app', () => {
  it('la app nace con la versión 1', () => {
    expect(CLIENT_VERSION).toBe(1);
  });

  it('al día: mínima ≤ versión, no bloquea y guarda la mínima', async () => {
    const { m, store, arrancar } = crear(minimaFingida(1));
    expect(store.getState()).toMatchObject({ known: false, outdated: false });
    await arrancar();
    expect(store.getState()).toMatchObject({ known: true, outdated: false });
    expect(m.data.get(MIN_CLIENT_VERSION_KEY)).toBe('1');
  });

  it('vieja con red: el servidor sube la mínima y bloquea', async () => {
    const { m, store, arrancar } = crear(minimaFingida(2));
    await arrancar();
    expect(store.getState()).toMatchObject({ known: true, outdated: true });
    expect(m.data.get(MIN_CLIENT_VERSION_KEY)).toBe('2');
  });

  it('vieja sin red: sigue bloqueada por lo guardado', async () => {
    const { store, arrancar } = crear(minimaFingida('sin-red'), '2');
    await store.getState().load();
    // Lo guardado bloquea la pantalla, pero no cuenta como sabido hasta que el servidor conteste.
    expect(store.getState()).toMatchObject({ known: false, outdated: true });
    await arrancar();
    expect(store.getState()).toMatchObject({ known: true, outdated: true });
  });

  it('primera vez sin red: no bloquea y ya se sabe que no hay respuesta', async () => {
    const { m, store, arrancar } = crear(minimaFingida('sin-red'));
    await arrancar();
    expect(store.getState()).toMatchObject({ known: true, outdated: false });
    expect(m.data.has(MIN_CLIENT_VERSION_KEY)).toBe(false);
  });

  it('bajan la mínima: se desbloquea en caliente', async () => {
    let minima = 2;
    const { m, store, arrancar } = crear({ available: () => true, minimum: async () => minima });
    await arrancar();
    expect(store.getState().outdated).toBe(true);
    minima = 1;
    await store.getState().refresh();
    expect(store.getState().outdated).toBe(false);
    expect(m.data.get(MIN_CLIENT_VERSION_KEY)).toBe('1');
  });

  it('recién instalada: mientras no responde no se sabe la mínima, pero no bloquea', async () => {
    let responder: (v: number) => void = () => undefined;
    const { store } = crear({
      available: () => true,
      minimum: () => new Promise<number>((r) => (responder = r)),
    });
    await store.getState().load();
    const pendiente = store.getState().refresh();
    expect(store.getState()).toMatchObject({ known: false, outdated: false });
    responder(1);
    await pendiente;
    expect(store.getState()).toMatchObject({ known: true, outdated: false });
  });

  it('función ausente (error del servidor) y nada guardado: no bloquea', async () => {
    const { store, arrancar } = crear({
      available: () => true,
      minimum: () =>
        Promise.reject(new Error('function public.min_client_version() does not exist')),
    });
    await arrancar();
    expect(store.getState()).toMatchObject({ known: true, outdated: false });
  });

  it('respuesta rara (null): se conserva lo guardado', async () => {
    const bloqueada = crear(minimaFingida(null), '2');
    await bloqueada.arrancar();
    expect(bloqueada.store.getState()).toMatchObject({ known: true, outdated: true });
    expect(bloqueada.m.data.get(MIN_CLIENT_VERSION_KEY)).toBe('2');

    const nueva = crear(minimaFingida(null));
    await nueva.arrancar();
    expect(nueva.store.getState()).toMatchObject({ known: true, outdated: false });
    expect(nueva.m.data.has(MIN_CLIENT_VERSION_KEY)).toBe(false);
  });

  it('guardada una mínima vieja: no se sabe hasta que el servidor responde la nueva', async () => {
    let responder: (v: number) => void = () => undefined;
    const { store } = crear(
      { available: () => true, minimum: () => new Promise<number>((r) => (responder = r)) },
      '1',
    );
    const gate = clientVersionGate(store);
    await store.getState().load();
    expect(store.getState()).toMatchObject({ known: false, outdated: false });
    expect(gate.canSync()).toBe(false);
    const pendiente = store.getState().refresh();
    responder(2);
    await pendiente;
    expect(store.getState()).toMatchObject({ known: true, outdated: true });
    expect(gate.canSync()).toBe(false);
  });

  it('un valor guardado dañado o no entero cuenta como nada guardado', async () => {
    for (const raro of ['{roto', '"2"', '1.5']) {
      const { store } = crear(minimaFingida('sin-red'), raro);
      await store.getState().load();
      expect(store.getState()).toMatchObject({ known: false, outdated: false });
    }
  });

  it('sin Supabase configurado: ya sabe (no hay a quién esperar) y usa lo guardado', async () => {
    const { store, arrancar } = crear(unavailableClientVersion, '2');
    expect(store.getState().known).toBe(true);
    await arrancar();
    expect(store.getState().outdated).toBe(true);
  });

  it('la respuesta del servidor manda aunque lo guardado se lea después', async () => {
    const { store } = crear(minimaFingida(1), '2');
    await store.getState().refresh();
    await store.getState().load();
    expect(store.getState().outdated).toBe(false);
  });

  it('si dos consultas se cruzan, vale la más reciente', async () => {
    const pendientes: ((v: number) => void)[] = [];
    const { m, store } = crear({
      available: () => true,
      minimum: () => new Promise<number>((r) => pendientes.push(r)),
    });
    const vieja = store.getState().refresh();
    const nueva = store.getState().refresh();
    pendientes[1]!(1);
    await nueva;
    pendientes[0]!(2);
    await vieja;
    expect(store.getState().outdated).toBe(false);
    expect(m.data.get(MIN_CLIENT_VERSION_KEY)).toBe('1');
  });

  it('al entrar o salir una cuenta vuelve a preguntar', async () => {
    const oyentes = new Set<() => void>();
    const auth = {
      account: () => null as Account | null,
      subscribe: (l: () => void) => (oyentes.add(l), () => void oyentes.delete(l)),
    } as unknown as Auth;
    const minimum = vi.fn(async () => 1);
    const { store } = crear({ available: () => true, minimum });
    const parar = startClientVersionRefresh(auth, store);
    oyentes.forEach((l) => l());
    await new Promise((r) => setTimeout(r, 0));
    expect(minimum).toHaveBeenCalledTimes(1);
    parar();
    expect(oyentes.size).toBe(0);
  });

  it('el paso de la sincronización: abierto solo con la mínima conocida y cumplida', async () => {
    let minima = 2;
    const { store } = crear({ available: () => true, minimum: async () => minima });
    const gate = clientVersionGate(store);
    const cambios = vi.fn();
    const parar = gate.subscribe(cambios);
    expect(gate.canSync()).toBe(false); // aún no se sabe
    await store.getState().refresh();
    expect(gate.canSync()).toBe(false); // bloqueada
    expect(cambios).not.toHaveBeenCalled(); // seguía cerrado: no avisa
    minima = 1;
    await store.getState().refresh();
    expect(gate.canSync()).toBe(true);
    expect(cambios).toHaveBeenCalledTimes(1);
    parar();
  });
});
