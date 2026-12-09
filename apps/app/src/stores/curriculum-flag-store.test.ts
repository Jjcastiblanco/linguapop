import { describe, expect, it } from 'vitest';
import type { Account, Auth, FeatureFlags } from '@linguapop/domain';
import { createLocalStore } from '../composition/adapters/local-store';
import { unavailableFeatureFlags } from '../composition/adapters/supabase-feature-flags';
import { memoria } from '../test/helpers';
import {
  CURRICULUM_FLAG,
  CURRICULUM_FLAG_KEY,
  createCurriculumFlagStore,
  startCurriculumFlagRefresh,
} from './curriculum-flag-store';

const responde = (valor: boolean | 'sin-red'): FeatureFlags => ({
  available: () => true,
  enabled: () => (valor === 'sin-red' ? Promise.reject(new Error('red')) : Promise.resolve(valor)),
});

describe('interruptor «currículo nuevo»', () => {
  it('consulta su clave, guarda el valor y lo publica', async () => {
    const m = memoria();
    const claves: string[] = [];
    const store = createCurriculumFlagStore(createLocalStore(m.storage), {
      available: () => true,
      enabled: async (key) => (claves.push(key), true),
    });
    await store.getState().load();
    expect(store.getState().enabled).toBe(false);
    await store.getState().refresh();
    expect(claves).toEqual([CURRICULUM_FLAG]);
    expect(store.getState().enabled).toBe(true);
    expect(m.data.get(CURRICULUM_FLAG_KEY)).toBe('true');
  });

  it('sin red al abrir usa el último valor guardado y lo conserva', async () => {
    const m = memoria();
    m.data.set(CURRICULUM_FLAG_KEY, 'true');
    const store = createCurriculumFlagStore(createLocalStore(m.storage), responde('sin-red'));
    await store.getState().load();
    await store.getState().refresh();
    expect(store.getState().enabled).toBe(true);
    expect(m.data.get(CURRICULUM_FLAG_KEY)).toBe('true');
  });

  it('primera apertura sin red: apagado', async () => {
    const m = memoria();
    const store = createCurriculumFlagStore(createLocalStore(m.storage), responde('sin-red'));
    await store.getState().load();
    await store.getState().refresh();
    expect(store.getState().enabled).toBe(false);
    expect(m.data.has(CURRICULUM_FLAG_KEY)).toBe(false);
  });

  it('sin Supabase configurado usa lo guardado y no pregunta', async () => {
    const m = memoria();
    m.data.set(CURRICULUM_FLAG_KEY, 'true');
    const store = createCurriculumFlagStore(createLocalStore(m.storage), unavailableFeatureFlags);
    await store.getState().load();
    await store.getState().refresh();
    expect(store.getState().enabled).toBe(true);
  });

  it('un valor guardado dañado cuenta como apagado', async () => {
    const m = memoria();
    m.data.set(CURRICULUM_FLAG_KEY, '{roto');
    const store = createCurriculumFlagStore(createLocalStore(m.storage), unavailableFeatureFlags);
    await store.getState().load();
    expect(store.getState().enabled).toBe(false);
  });

  it('la respuesta del servidor manda aunque lo guardado se lea después', async () => {
    const m = memoria();
    m.data.set(CURRICULUM_FLAG_KEY, 'true');
    const store = createCurriculumFlagStore(createLocalStore(m.storage), responde(false));
    await store.getState().refresh();
    await store.getState().load();
    expect(store.getState().enabled).toBe(false);
  });

  it('si dos consultas se cruzan, vale la más reciente', async () => {
    const m = memoria();
    const pendientes: ((v: boolean) => void)[] = [];
    const store = createCurriculumFlagStore(createLocalStore(m.storage), {
      available: () => true,
      enabled: () => new Promise<boolean>((resolve) => pendientes.push(resolve)),
    });
    const vieja = store.getState().refresh();
    const nueva = store.getState().refresh();
    pendientes[1]!(true);
    await nueva;
    pendientes[0]!(false);
    await vieja;
    expect(store.getState().enabled).toBe(true);
    expect(m.data.get(CURRICULUM_FLAG_KEY)).toBe('true');
  });

  it('al entrar o salir una cuenta vuelve a preguntar y la pantalla puede cambiar', async () => {
    let cuenta: Account | null = null;
    const oyentes = new Set<() => void>();
    const auth = {
      account: () => cuenta,
      subscribe: (l: () => void) => (oyentes.add(l), () => void oyentes.delete(l)),
    } as unknown as Auth;
    const store = createCurriculumFlagStore(createLocalStore(memoria().storage), {
      available: () => true,
      // Solo la cuenta con anticipo lo ve encendido; el global está apagado.
      enabled: async () => cuenta?.id === 'jhon',
    });
    const parar = startCurriculumFlagRefresh(auth, store);
    await store.getState().refresh();
    expect(store.getState().enabled).toBe(false);

    cuenta = { id: 'jhon', email: null };
    oyentes.forEach((l) => l());
    await new Promise((r) => setTimeout(r, 0));
    expect(store.getState().enabled).toBe(true);

    cuenta = { id: 'otra', email: null };
    oyentes.forEach((l) => l());
    await new Promise((r) => setTimeout(r, 0));
    expect(store.getState().enabled).toBe(false);
    parar();
    expect(oyentes.size).toBe(0);
  });
});
