import { buildTestLevelPacks } from '@linguapop/content';
import { describe, expect, it, vi } from 'vitest';
import type { PackStore } from '@linguapop/domain';
import { createMemoryPackStore } from '../composition/adapters/indexeddb-pack-store';
import { unavailableLevelPackRemote } from '../composition/adapters/supabase-level-pack-remote';
import { createLocalStore } from '../composition/adapters/local-store';
import { memoria, paquetesFingidos } from '../test/helpers';
import { createConnectivityStore, type ConnectivityWindow } from './connectivity-store';
import { createCurriculumFlagStore } from './curriculum-flag-store';
import { createStore } from 'zustand/vanilla';
import { createLevelPacksStore, startLevelPacks } from './level-packs-store';

const [A1] = buildTestLevelPacks();
const a1 = (version: number) => ({ version, content: A1 });

function armar({
  guardado,
  publicados = { A1: a1(1) },
  saveData = false,
}: {
  guardado?: { version: number; content: unknown };
  publicados?: Parameters<typeof paquetesFingidos>[0];
  saveData?: boolean;
} = {}) {
  const packs = createMemoryPackStore();
  if (guardado) void packs.put('A1', guardado);
  const servidor = paquetesFingidos(publicados);
  const persist = vi.fn(async () => true);
  const log = vi.fn();
  const store = createLevelPacksStore({
    packs,
    remote: servidor.remoto,
    persist,
    saveData: () => saveData,
    log,
  });
  const abrir = async () => {
    await store.getState().load();
    await store.getState().refresh();
  };
  return { packs, servidor, persist, log, store, abrir };
}

describe('paquetes de los niveles abiertos', () => {
  it('sin niveles aprobados el único nivel abierto es A1; los demás están cerrados y no se bajan', async () => {
    const { store, servidor, abrir } = armar({ publicados: { A1: a1(1), A2: a1(2) } });
    expect(store.getState().status).toEqual({
      A1: 'missing',
      A2: 'locked',
      B1: 'locked',
      B2: 'locked',
      C1: 'locked',
      C2: 'locked',
    });
    await abrir();
    expect(servidor.descargas).toEqual(['A1']);
    expect(store.getState().status.A2).toBe('locked');
  });

  it('primera vez: baja A1, lo guarda y pide almacenamiento persistente una vez', async () => {
    const { store, packs, persist, abrir } = armar();
    const vistos: string[] = [];
    store.subscribe((s) => vistos.push(s.status.A1));
    await abrir();
    expect(vistos).toContain('downloading');
    expect(store.getState().status.A1).toBe('ready');
    expect(store.getState().versions.A1).toBe(1);
    expect(await packs.get('A1')).toEqual(a1(1));
    await store.getState().load();
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('ya guardado y sin versión nueva: listo sin bajar el contenido', async () => {
    const { store, servidor, abrir } = armar({ guardado: a1(1) });
    await abrir();
    expect(store.getState().status.A1).toBe('ready');
    expect(servidor.versiones).toBe(1);
    expect(servidor.descargas).toEqual([]);
  });

  it('versión nueva: baja la nueva y la reemplaza', async () => {
    const { store, packs, abrir } = armar({ guardado: a1(1), publicados: { A1: a1(3) } });
    const vistos: string[] = [];
    store.subscribe((s) => vistos.push(s.status.A1));
    await abrir();
    expect(vistos).not.toContain('downloading'); // lo guardado sigue listo mientras se actualiza
    expect(await packs.get('A1')).toEqual(a1(3));
    expect(store.getState().versions.A1).toBe(3);
  });

  it('el contenido validado queda en memoria al leer lo guardado y al bajar', async () => {
    const guardado = armar({ guardado: a1(1), publicados: 'sin-red' });
    expect(guardado.store.getState().loaded).toBe(false);
    expect(guardado.store.getState().packs.A1).toBeUndefined();
    await guardado.store.getState().load();
    expect(guardado.store.getState().loaded).toBe(true);
    expect(guardado.store.getState().packs.A1?.units.map((u) => u.id)).toEqual(
      A1!.units.map((u) => u.id),
    );

    const bajado = armar();
    await bajado.abrir();
    expect(bajado.store.getState().packs.A1).toEqual(A1);
    expect(bajado.store.getState().packs.A2).toBeUndefined();
  });

  it('un paquete inválido no llega a memoria', async () => {
    const { store, abrir } = armar({ publicados: { A1: { version: 2, content: { roto: true } } } });
    await abrir();
    expect(store.getState().status.A1).toBe('error');
    expect(store.getState().packs.A1).toBeUndefined();
  });

  it('borrado por el sistema: vuelve a bajarlo', async () => {
    const packs = createMemoryPackStore();
    const servidor = paquetesFingidos({ A1: a1(1) });
    const crear = (p: PackStore) =>
      createLevelPacksStore({ packs: p, remote: servidor.remoto, persist: async () => true });
    const antes = crear(packs);
    await antes.getState().load();
    await antes.getState().refresh();
    expect(servidor.descargas).toEqual(['A1']);
    // Otra apertura con IndexedDB vacía.
    const despues = crear(createMemoryPackStore());
    await despues.getState().load();
    expect(despues.getState().status.A1).toBe('missing');
    await despues.getState().refresh();
    expect(servidor.descargas).toEqual(['A1', 'A1']);
    expect(despues.getState().status.A1).toBe('ready');
  });

  it('sin red con paquete: A1 sigue listo y no se toca lo guardado', async () => {
    const { store, packs, abrir } = armar({ guardado: a1(1), publicados: 'sin-red' });
    await abrir();
    expect(store.getState().status.A1).toBe('ready');
    expect(await packs.get('A1')).toEqual(a1(1));
  });

  it('sin red sin paquete: sigue sin descargar', async () => {
    const { store, abrir } = armar({ publicados: 'sin-red' });
    await abrir();
    expect(store.getState().status.A1).toBe('missing');
    await store.getState().download('A1');
    expect(store.getState().status.A1).toBe('missing');
  });

  it('paquete inválido: no se escribe; sin nada guardado queda en error', async () => {
    const roto = { version: 2, content: { ...A1, schemaVersion: 1 } };
    const sinNada = armar({ publicados: { A1: roto } });
    await sinNada.abrir();
    expect(sinNada.store.getState().status.A1).toBe('error');
    expect(await sinNada.packs.get('A1')).toBeNull();
    expect(sinNada.log).toHaveBeenCalledWith(expect.stringContaining('A1 v2 descartado'));

    const conGuardado = armar({ guardado: a1(1), publicados: { A1: roto } });
    await conGuardado.abrir();
    expect(conGuardado.store.getState().status.A1).toBe('ready');
    expect(await conGuardado.packs.get('A1')).toEqual(a1(1));
  });

  it('un paquete de otro nivel tampoco se guarda', async () => {
    const [, A2] = buildTestLevelPacks();
    const { store, packs, abrir } = armar({ publicados: { A1: { version: 2, content: A2 } } });
    await abrir();
    expect(store.getState().status.A1).toBe('error');
    expect(await packs.get('A1')).toBeNull();
  });

  it('lo guardado que ya no valida cuenta como faltante y se vuelve a bajar', async () => {
    const { store, servidor, abrir } = armar({ guardado: { version: 1, content: { roto: true } } });
    await store.getState().load();
    expect(store.getState().status.A1).toBe('missing');
    await abrir();
    expect(servidor.descargas).toEqual(['A1']);
    expect(store.getState().status.A1).toBe('ready');
  });

  it('ahorro de datos: no baja solo; al tocar «Descargar» sí', async () => {
    const { store, servidor, abrir } = armar({ saveData: true });
    await abrir();
    expect(store.getState().status.A1).toBe('missing');
    expect(servidor.descargas).toEqual([]);
    await store.getState().download('A1');
    expect(store.getState().status.A1).toBe('ready');
  });

  it('ahorro de datos con versión nueva: marca la actualización y «Actualizar» la baja', async () => {
    const { store, servidor, packs, abrir } = armar({
      guardado: a1(1),
      publicados: { A1: a1(3) },
      saveData: true,
    });
    await abrir();
    expect(store.getState().status.A1).toBe('ready');
    expect(store.getState().updates.A1).toBe(true);
    expect(servidor.descargas).toEqual([]);
    await store.getState().download('A1');
    expect(await packs.get('A1')).toEqual(a1(3));
    expect(store.getState().updates.A1).toBe(false);
  });

  it('una actualización pendiente se salda si el servidor ya no tiene versión más nueva', async () => {
    const { store, servidor, abrir } = armar({
      guardado: a1(1),
      publicados: { A1: a1(3) },
      saveData: true,
    });
    await abrir();
    expect(store.getState().updates.A1).toBe(true);
    servidor.publicados = { A1: a1(1) };
    await store.getState().refresh();
    expect(store.getState().updates.A1).toBe(false);
  });

  it('si falla la descarga de «Actualizar», la actualización sigue pendiente', async () => {
    const { store, servidor, abrir } = armar({
      guardado: a1(1),
      publicados: { A1: a1(3) },
      saveData: true,
    });
    await abrir();
    servidor.publicados = 'sin-red';
    await store.getState().download('A1');
    expect(store.getState().status.A1).toBe('ready');
    expect(store.getState().updates.A1).toBe(true);
    expect(store.getState().packs.A1).toBeDefined();
  });

  it('un nivel cerrado no se baja ni con el botón', async () => {
    const { store, servidor } = armar({ publicados: { A2: a1(2) } });
    await store.getState().download('A2');
    expect(servidor.descargas).toEqual([]);
    expect(store.getState().status.A2).toBe('locked');
  });

  it('setLevels abre los niveles nuevos (cerrado → faltante) y cierra los que dejan de estar', async () => {
    const [, A2] = buildTestLevelPacks();
    const { store, servidor, abrir } = armar({
      publicados: { A1: a1(1), A2: { version: 2, content: A2 } },
    });
    await abrir();
    expect(store.getState().setLevels(['A1', 'A2'])).toBe(true);
    expect(store.getState().status.A2).toBe('missing');
    expect(store.getState().status.A1).toBe('ready');
    expect(store.getState().setLevels(['A2', 'A1'])).toBe(false);
    await store.getState().refresh();
    expect(servidor.descargas).toEqual(['A1', 'A2']);
    expect(store.getState().status.A2).toBe('ready');
    expect(store.getState().setLevels(['A1'])).toBe(true);
    expect(store.getState().status.A2).toBe('locked');
    expect(store.getState().packs.A2).toBeUndefined();
  });

  it('dos descargas a la vez del mismo nivel bajan una sola vez', async () => {
    const { store, servidor } = armar();
    await Promise.all([store.getState().download('A1'), store.getState().download('A1')]);
    expect(servidor.descargas).toEqual(['A1']);
  });

  it('sin servidor no consulta nada', async () => {
    const store = createLevelPacksStore({
      packs: createMemoryPackStore(),
      remote: unavailableLevelPackRemote,
      persist: async () => true,
    });
    await store.getState().refresh();
    await store.getState().download('A1');
    expect(store.getState().status.A1).toBe('missing');
  });
});

function ventanaFingida(onLine: boolean) {
  const oyentes = new Map<string, Set<() => void>>();
  const win: ConnectivityWindow & { emitir(tipo: 'online' | 'offline'): void } = {
    navigator: { onLine },
    addEventListener: (tipo, l) => {
      if (!oyentes.has(tipo)) oyentes.set(tipo, new Set());
      oyentes.get(tipo)!.add(l);
    },
    removeEventListener: (tipo, l) => void oyentes.get(tipo)?.delete(l),
    emitir: (tipo) => {
      win.navigator.onLine = tipo === 'online';
      oyentes.get(tipo)?.forEach((l) => l());
    },
  };
  return win;
}

describe('arranque detrás del interruptor', () => {
  const esperar = () => new Promise((r) => setTimeout(r, 0));

  it('apagado no lee ni consulta nada; al encenderse arranca', async () => {
    let encendido = false;
    const flag = createCurriculumFlagStore(createLocalStore(memoria().storage), {
      available: () => true,
      enabled: async () => encendido,
    });
    const servidor = paquetesFingidos({ A1: a1(1) });
    const get = vi.fn(async () => null);
    const persist = vi.fn(async () => true);
    const packs = createLevelPacksStore({
      packs: { get, put: async () => undefined },
      remote: servidor.remoto,
      persist,
    });
    startLevelPacks(flag, packs);
    await flag.getState().refresh();
    await esperar();
    expect(get).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    expect(servidor.versiones).toBe(0);

    encendido = true;
    await flag.getState().refresh();
    await esperar();
    await esperar();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(servidor.versiones).toBe(1);
  });

  it('encendido y luego apagado: al volver la red no consulta nada', async () => {
    let encendido = true;
    const flag = createCurriculumFlagStore(createLocalStore(memoria().storage), {
      available: () => true,
      enabled: async () => encendido,
    });
    await flag.getState().refresh();
    const servidor = paquetesFingidos('sin-red');
    const get = vi.fn(async () => null);
    const packs = createLevelPacksStore({
      packs: { get, put: async () => undefined },
      remote: servidor.remoto,
      persist: async () => true,
    });
    const win = ventanaFingida(false);
    const connectivity = createConnectivityStore(win);
    const parar = startLevelPacks(flag, packs, connectivity);
    await esperar();
    await esperar();
    encendido = false;
    await flag.getState().refresh();
    const consultas = servidor.versiones;
    const lecturas = get.mock.calls.length;
    servidor.publicados = { A1: a1(1) };
    win.emitir('online');
    await esperar();
    await esperar();
    expect(servidor.versiones).toBe(consultas);
    expect(servidor.descargas).toEqual([]);
    expect(get).toHaveBeenCalledTimes(lecturas);
    parar();
    connectivity.stop();
  });

  it('sigue al progreso: con A1 aprobado baja A1 y A2; apagado no baja nada', async () => {
    const [, A2] = buildTestLevelPacks();
    let encendido = false;
    const flag = createCurriculumFlagStore(createLocalStore(memoria().storage), {
      available: () => true,
      enabled: async () => encendido,
    });
    await flag.getState().refresh();
    const servidor = paquetesFingidos({ A1: a1(1), A2: { version: 2, content: A2 } });
    const packs = createLevelPacksStore({
      packs: createMemoryPackStore(),
      remote: servidor.remoto,
      persist: async () => true,
    });
    const progreso = createStore<{ progress: { levelsPassed: ('A1' | 'A2')[] } }>(() => ({
      progress: { levelsPassed: [] },
    }));
    const parar = startLevelPacks(flag, packs, undefined, progreso);
    progreso.setState({ progress: { levelsPassed: ['A1'] } });
    await esperar();
    expect(packs.getState().status.A2).toBe('missing');
    expect(servidor.versiones).toBe(0);

    encendido = true;
    await flag.getState().refresh();
    await esperar();
    await esperar();
    await esperar();
    expect(servidor.descargas.sort()).toEqual(['A1', 'A2']);
    expect(packs.getState().status.A2).toBe('ready');

    // Borrar el progreso vuelve a cerrar A2.
    progreso.setState({ progress: { levelsPassed: [] } });
    expect(packs.getState().status.A2).toBe('locked');
    parar();
  });

  it('un nivel aprobado después de arrancar se baja sin esperar', async () => {
    const [, A2] = buildTestLevelPacks();
    const flag = createCurriculumFlagStore(createLocalStore(memoria().storage), {
      available: () => true,
      enabled: async () => true,
    });
    await flag.getState().refresh();
    const servidor = paquetesFingidos({ A1: a1(1), A2: { version: 2, content: A2 } });
    const packs = createLevelPacksStore({
      packs: createMemoryPackStore(),
      remote: servidor.remoto,
      persist: async () => true,
    });
    const progreso = createStore<{ progress: { levelsPassed: 'A1'[] } }>(() => ({
      progress: { levelsPassed: [] },
    }));
    const parar = startLevelPacks(flag, packs, undefined, progreso);
    await esperar();
    await esperar();
    expect(servidor.descargas).toEqual(['A1']);
    progreso.setState({ progress: { levelsPassed: ['A1'] } });
    await esperar();
    await esperar();
    await esperar();
    expect(servidor.descargas).toEqual(['A1', 'A2']);
    expect(packs.getState().status.A2).toBe('ready');
    parar();
  });

  it('interruptor primero y progreso después: `loaded` no llega antes de leer A2 guardado', async () => {
    const [, A2] = buildTestLevelPacks();
    const flag = createCurriculumFlagStore(createLocalStore(memoria().storage), {
      available: () => true,
      enabled: async () => true,
    });
    await flag.getState().refresh();
    const guardados = createMemoryPackStore();
    await guardados.put('A1', a1(1));
    await guardados.put('A2', { version: 2, content: A2 });
    let soltar!: () => void;
    const puerta = new Promise<void>((r) => (soltar = r));
    let soltarA2!: () => void;
    const puertaA2 = new Promise<void>((r) => (soltarA2 = r));
    const packs = createLevelPacksStore({
      packs: {
        // A2 se lee más despacio que A1: la primera lectura (solo A1) termina antes.
        get: async (l) => (await (l === 'A2' ? puertaA2 : puerta), guardados.get(l)),
        put: guardados.put,
      },
      remote: paquetesFingidos('sin-red').remoto,
      persist: async () => true,
    });
    const vistos: string[] = [];
    packs.subscribe((s) => vistos.push(`${s.loaded}:${s.status.A2}`));
    const progreso = createStore<{ progress: { levelsPassed: 'A1'[] } }>(() => ({
      progress: { levelsPassed: [] },
    }));
    const parar = startLevelPacks(flag, packs, undefined, progreso);
    // La lectura de A1 sigue en curso cuando llega el progreso con A1 aprobado.
    progreso.setState({ progress: { levelsPassed: ['A1'] } });
    soltar();
    await esperar();
    await esperar();
    soltarA2();
    await esperar();
    await esperar();
    expect(packs.getState().loaded).toBe(true);
    expect(packs.getState().status.A2).toBe('ready');
    expect(vistos).not.toContain('true:missing');
    parar();
  });

  it('cada paquete listo pasa sus unidades al pliegue del progreso, sin repetir', async () => {
    const flag = createCurriculumFlagStore(createLocalStore(memoria().storage), {
      available: () => true,
      enabled: async () => true,
    });
    await flag.getState().refresh();
    const packs = createLevelPacksStore({
      packs: createMemoryPackStore(),
      remote: paquetesFingidos({ A1: a1(1) }).remoto,
      persist: async () => true,
    });
    const setLevelUnits = vi.fn();
    const progreso = createStore<{
      progress: { levelsPassed: 'A1'[] };
      setLevelUnits: typeof setLevelUnits;
    }>(() => ({ progress: { levelsPassed: [] }, setLevelUnits }));
    const parar = startLevelPacks(flag, packs, undefined, progreso);
    expect(setLevelUnits).toHaveBeenLastCalledWith({});
    await esperar();
    await esperar();
    expect(packs.getState().status.A1).toBe('ready');
    const ultimo = setLevelUnits.mock.lastCall![0] as Record<string, unknown>;
    expect(ultimo.A1).toEqual(
      A1!.units.map((u) => ({ id: u.id, lessonIds: u.lessons.map((l) => l.id) })),
    );
    // Mismo paquete: mismas unidades (misma referencia), así el progreso no se repliega en vano.
    packs.setState({ updates: { A1: true } });
    packs.setState({ packs: { ...packs.getState().packs } });
    expect((setLevelUnits.mock.lastCall![0] as Record<string, unknown>).A1).toBe(ultimo.A1);
    parar();
  });

  it('al volver la conexión vuelve a consultar', async () => {
    const flag = createCurriculumFlagStore(createLocalStore(memoria().storage), {
      available: () => true,
      enabled: async () => true,
    });
    await flag.getState().refresh();
    const servidor = paquetesFingidos('sin-red');
    const packs = createLevelPacksStore({
      packs: createMemoryPackStore(),
      remote: servidor.remoto,
      persist: async () => true,
    });
    const win = ventanaFingida(false);
    const connectivity = createConnectivityStore(win);
    const parar = startLevelPacks(flag, packs, connectivity);
    await esperar();
    expect(packs.getState().status.A1).toBe('missing');
    servidor.publicados = { A1: a1(1) };
    win.emitir('online');
    await esperar();
    await esperar();
    expect(packs.getState().status.A1).toBe('ready');
    parar();
    connectivity.stop();
  });
});
