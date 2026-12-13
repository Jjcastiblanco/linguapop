// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, Auth } from '@linguapop/domain';
import { createComposition } from '../composition';
import { createLocalStore } from '../composition/adapters/local-store';
import { memoria, nuevoId, relojFalso } from '../test/helpers';
import {
  MIN_CLIENT_VERSION_KEY,
  clientVersionGate,
  createClientVersionStore,
} from './client-version-store';
import { createProgressStore } from './progress-store';
import { startProgressSync, SYNC_POLL_MS } from './progress-sync';

const ana: Account = { id: 'ana', email: 'ana@prueba.test' };

/** Una cuenta con sesión y un servidor que cuenta las veces que se le pregunta por eventos nuevos. */
async function arrancar(
  cuenta: Account | null = ana,
  gate?: Parameters<typeof startProgressSync>[2],
) {
  const auth: Auth = {
    available: () => true,
    account: () => cuenta,
    subscribe: () => () => undefined,
    signUp: async () => ({ kind: 'failed', reason: 'error' }),
    signIn: async () => ({ kind: 'failed', reason: 'error' }),
    signOut: async () => undefined,
    googleAvailable: () => false,
    signInWithGoogle: async () => ({ kind: 'failed', reason: 'error' }),
    deleteAccount: async () => ({ kind: 'ok' }),
  };
  const pulls = { n: 0, pushes: 0 };
  const c = createComposition({
    storage: memoria().storage,
    timeZone: 'UTC',
    newId: nuevoId,
    clock: relojFalso(),
    auth,
    progressRemote: {
      available: () => true,
      push: async (lote) => {
        pulls.pushes++;
        return { accepted: lote.map((e) => e.id), rejected: [] };
      },
      pull: async () => {
        pulls.n++;
        return { events: [], rejected: [], cursor: null, resetAt: null };
      },
      erase: async () => ({ kind: 'ok' }),
    },
  });
  const progress = createProgressStore(c);
  await progress.getState().load();
  const { stop, requestSync } = startProgressSync(c, progress, gate);
  // Se descarta la pasada inicial que provoca la carga del progreso.
  await vi.advanceTimersByTimeAsync(5000);
  pulls.n = 0;
  pulls.pushes = 0;
  return { pulls, stop, requestSync, progress };
}

const visibilidad = (estado: 'visible' | 'hidden') =>
  Object.defineProperty(document, 'visibilityState', { value: estado, configurable: true });

describe('cuándo sincroniza una pestaña abierta', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    visibilidad('visible');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('cuando se pide con requestSync (al volver del examen)', async () => {
    const { pulls, stop, requestSync } = await arrancar();
    requestSync();
    await vi.advanceTimersByTimeAsync(0);
    expect(pulls.n).toBe(1);
    stop();
  });

  it('al recuperar el foco de la ventana (cambio de ventana, sin ocultar la pestaña)', async () => {
    const { pulls, stop } = await arrancar();
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(pulls.n).toBe(1);
    stop();
  });

  it('cada minuto mientras la pestaña está visible', async () => {
    const { pulls, stop } = await arrancar();
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS * 3);
    expect(pulls.n).toBe(3);
    stop();
  });

  it('con la pestaña oculta no pregunta al servidor', async () => {
    const { pulls, stop } = await arrancar();
    visibilidad('hidden');
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS * 3);
    expect(pulls.n).toBe(0);
    stop();
  });

  it('al detenerla ya no sondea ni escucha el foco', async () => {
    const { pulls, stop } = await arrancar();
    stop();
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS * 2);
    expect(pulls.n).toBe(0);
  });

  it('sin sesión no pregunta al servidor aunque se sondee', async () => {
    const { pulls, stop } = await arrancar(null);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS * 2);
    expect(pulls.n).toBe(0);
    stop();
  });

  it('al volver a la pestaña sigue sincronizando', async () => {
    const { pulls, stop } = await arrancar();
    visibilidad('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    visibilidad('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(pulls.n).toBe(1);
    stop();
  });
});

describe('con la versión mínima (AD-36)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    visibilidad('visible');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Una mínima que el servidor contesta cuando la prueba dice. */
  function minima() {
    let responder: (v: number) => void = () => undefined;
    let valor: number | null = null;
    const store = createClientVersionStore(
      createLocalStore(memoria().storage),
      {
        available: () => true,
        minimum: () =>
          valor !== null ? Promise.resolve(valor) : new Promise<number>((r) => (responder = r)),
      },
      1,
    );
    return {
      store,
      gate: clientVersionGate(store),
      fijar: (v: number) => (valor = v),
      responder: (v: number) => responder(v),
    };
  }

  const leccion = {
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
  } as const;

  it('recién instalada: no trae ni envía hasta saber la mínima, y entonces sincroniza enseguida', async () => {
    const v = minima();
    const refresco = v.store.getState().refresh();
    const { pulls, stop, progress } = await arrancar(ana, v.gate);
    await progress.getState().record([leccion]);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS);
    expect(pulls).toMatchObject({ n: 0, pushes: 0 });
    v.responder(1);
    await refresco;
    await vi.advanceTimersByTimeAsync(0);
    expect(pulls.n).toBeGreaterThan(0);
    expect(pulls.pushes).toBe(1);
    stop();
  });

  it('guardada 1 y el servidor responde 2: lo pendiente no se envía', async () => {
    const local = memoria();
    local.data.set(MIN_CLIENT_VERSION_KEY, '1');
    let responder: (v: number) => void = () => undefined;
    const store = createClientVersionStore(
      createLocalStore(local.storage),
      { available: () => true, minimum: () => new Promise<number>((r) => (responder = r)) },
      1,
    );
    await store.getState().load();
    const refresco = store.getState().refresh();
    const { pulls, stop, progress } = await arrancar(ana, clientVersionGate(store));
    await progress.getState().record([leccion]);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS);
    responder(2);
    await refresco;
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS * 2);
    expect(store.getState().outdated).toBe(true);
    expect(pulls).toMatchObject({ n: 0, pushes: 0 });
    stop();
  });

  it('bloqueada no trae ni envía; al bajar la mínima envía lo pendiente enseguida', async () => {
    const v = minima();
    v.fijar(2);
    await v.store.getState().refresh();
    expect(v.store.getState().outdated).toBe(true);
    const { pulls, stop, progress } = await arrancar(ana, v.gate);
    await progress.getState().record([leccion]);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS * 2);
    expect(pulls).toMatchObject({ n: 0, pushes: 0 });
    v.fijar(1);
    await v.store.getState().refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(pulls.n).toBeGreaterThan(0);
    expect(pulls.pushes).toBe(1);
    stop();
  });
});
