import { createStore, type StoreApi } from 'zustand/vanilla';

export type ConnectivityState = { online: boolean };
export type ConnectivityStore = StoreApi<ConnectivityState> & { stop: () => void };

/** Lo que se usa de `window`; las pruebas lo reemplazan. */
export type ConnectivityWindow = {
  navigator: { onLine: boolean };
  addEventListener(type: 'online' | 'offline', listener: () => void): void;
  removeEventListener(type: 'online' | 'offline', listener: () => void): void;
};

/**
 * ¿Hay conexión? Según `navigator.onLine` y los eventos `online` y `offline`. Sin `window` (fuera
 * del navegador) siempre en línea.
 */
export function createConnectivityStore(
  win: ConnectivityWindow | undefined = typeof window === 'undefined' ? undefined : window,
): ConnectivityStore {
  const store = createStore<ConnectivityState>(() => ({
    online: win ? win.navigator.onLine !== false : true,
  }));
  if (!win) return Object.assign(store, { stop: () => undefined });
  const onOnline = () => store.setState({ online: true });
  const onOffline = () => store.setState({ online: false });
  win.addEventListener('online', onOnline);
  win.addEventListener('offline', onOffline);
  return Object.assign(store, {
    stop: () => {
      win.removeEventListener('online', onOnline);
      win.removeEventListener('offline', onOffline);
    },
  });
}
