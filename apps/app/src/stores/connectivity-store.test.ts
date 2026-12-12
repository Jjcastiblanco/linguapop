import { describe, expect, it } from 'vitest';
import { createConnectivityStore, type ConnectivityWindow } from './connectivity-store';

function ventana(onLine: boolean) {
  const oyentes = new Map<string, Set<() => void>>();
  const win: ConnectivityWindow & { emitir(tipo: 'online' | 'offline'): void; total(): number } = {
    navigator: { onLine },
    addEventListener: (tipo, l) => {
      if (!oyentes.has(tipo)) oyentes.set(tipo, new Set());
      oyentes.get(tipo)!.add(l);
    },
    removeEventListener: (tipo, l) => void oyentes.get(tipo)?.delete(l),
    emitir: (tipo) => oyentes.get(tipo)?.forEach((l) => l()),
    total: () => [...oyentes.values()].reduce((n, s) => n + s.size, 0),
  };
  return win;
}

describe('conexión', () => {
  it('arranca con navigator.onLine y sigue los eventos online y offline', () => {
    const win = ventana(false);
    const store = createConnectivityStore(win);
    expect(store.getState().online).toBe(false);
    win.emitir('online');
    expect(store.getState().online).toBe(true);
    win.emitir('offline');
    expect(store.getState().online).toBe(false);
    store.stop();
    expect(win.total()).toBe(0);
  });

  it('sin ventana siempre en línea', () => {
    expect(createConnectivityStore(undefined).getState().online).toBe(true);
  });
});
