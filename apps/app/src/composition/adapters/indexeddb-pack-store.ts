import { LEVELS } from '@linguapop/content';
import type { PackLevel, PackStore, StoredPack } from '@linguapop/domain';

export const PACK_DB_NAME = 'linguapop';
export const PACK_DB_VERSION = 1;
export const PACK_STORE_NAME = 'level-packs';

/** El almacén de paquetes de esta plataforma: además de uno por uno, los lee todos de una vez. */
export type DevicePackStore = PackStore & {
  /** Todos los paquetes guardados; a diferencia de `get`, lanza si no se pueden leer. */
  all(): Promise<StoredPack[]>;
};

/** Sin IndexedDB (pruebas, navegadores muy viejos): los paquetes viven solo mientras la app está abierta. */
export function createMemoryPackStore(): DevicePackStore {
  const packs = new Map<PackLevel, StoredPack>();
  return {
    get: async (level) => packs.get(level) ?? null,
    put: async (level, pack) => void packs.set(level, pack),
    all: async () => [...packs.values()],
  };
}

function asPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB falló'));
  });
}

function readStored(raw: unknown): StoredPack | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { version, content } = raw as Record<string, unknown>;
  if (typeof version !== 'number' || !Number.isInteger(version) || content === undefined) {
    return null;
  }
  return { version, content };
}

/**
 * Paquetes por nivel en IndexedDB (AD-17), nunca en `localStorage`: un nivel completo no cabe en
 * su tope. Un almacén `level-packs` con el código del nivel como clave. Si el sistema borra la base,
 * `get` devuelve `null` y la app vuelve a bajar el paquete.
 */
export function createIndexedDbPackStore(
  factory: IDBFactory | undefined = typeof indexedDB === 'undefined' ? undefined : indexedDB,
): DevicePackStore {
  if (!factory) return createMemoryPackStore();
  let opening: Promise<IDBDatabase> | null = null;
  const open = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(PACK_DB_NAME, PACK_DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(PACK_STORE_NAME)) {
          request.result.createObjectStore(PACK_STORE_NAME);
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // Si otra pestaña sube la versión de la base, se cierra esta conexión y se reabre al usarla.
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error ?? new Error('IndexedDB no abrió'));
      request.onblocked = () => reject(new Error('IndexedDB bloqueada'));
    }).catch((error: unknown) => {
      opening = null;
      throw error;
    });
    return opening;
  };
  return {
    async get(level) {
      try {
        const db = await open();
        const tx = db.transaction(PACK_STORE_NAME, 'readonly');
        return readStored(await asPromise(tx.objectStore(PACK_STORE_NAME).get(level)));
      } catch {
        return null; // ilegible o sin acceso: como si faltara, y se vuelve a bajar
      }
    },
    async all() {
      const db = await open();
      const store = db.transaction(PACK_STORE_NAME, 'readonly').objectStore(PACK_STORE_NAME);
      const raw = await Promise.all(LEVELS.map((level) => asPromise(store.get(level))));
      return raw.flatMap((r) => readStored(r) ?? []);
    },
    async put(level, pack) {
      const db = await open();
      const tx = db.transaction(PACK_STORE_NAME, 'readwrite');
      tx.objectStore(PACK_STORE_NAME).put({ version: pack.version, content: pack.content }, level);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB no guardó'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB no guardó'));
      });
    },
  };
}
