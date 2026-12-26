import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import {
  PACK_DB_NAME,
  PACK_STORE_NAME,
  createIndexedDbPackStore,
  createMemoryPackStore,
} from './indexeddb-pack-store';

describe('paquetes por nivel en IndexedDB', () => {
  it('guarda y lee por nivel; guardar de nuevo reemplaza', async () => {
    const store = createIndexedDbPackStore(new IDBFactory());
    expect(await store.get('A1')).toBeNull();
    await store.put('A1', { version: 1, content: { level: 'A1' } });
    await store.put('A2', { version: 2, content: { level: 'A2' } });
    expect(await store.get('A1')).toEqual({ version: 1, content: { level: 'A1' } });
    await store.put('A1', { version: 3, content: { level: 'A1', nuevo: true } });
    expect(await store.get('A1')).toEqual({ version: 3, content: { level: 'A1', nuevo: true } });
    expect(await store.get('A2')).toEqual({ version: 2, content: { level: 'A2' } });
  });

  it('lo guardado sobrevive a otra apertura de la app', async () => {
    const factory = new IDBFactory();
    await createIndexedDbPackStore(factory).put('A1', { version: 1, content: { a: 1 } });
    expect(await createIndexedDbPackStore(factory).get('A1')).toEqual({
      version: 1,
      content: { a: 1 },
    });
  });

  it('si el sistema borra la base, el paquete falta', async () => {
    const factory = new IDBFactory();
    const store = createIndexedDbPackStore(factory);
    await store.put('A1', { version: 1, content: {} });
    // Simula al navegador liberando espacio: se borra la base entera.
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = factory.open(PACK_DB_NAME);
      r.onsuccess = () => resolve(r.result);
    });
    db.close();
    await new Promise((resolve) => {
      const r = factory.deleteDatabase(PACK_DB_NAME);
      r.onsuccess = resolve;
    });
    expect(await createIndexedDbPackStore(factory).get('A1')).toBeNull();
  });

  it('lee todos los guardados de una vez, y lanza si no se puede leer', async () => {
    const store = createIndexedDbPackStore(new IDBFactory());
    expect(await store.all()).toEqual([]);
    await store.put('A2', { version: 2, content: { b: 1 } });
    await store.put('A1', { version: 1, content: { a: 1 } });
    expect(await store.all()).toEqual([
      { version: 1, content: { a: 1 } },
      { version: 2, content: { b: 1 } },
    ]);
    const roto = {
      open: () => {
        throw new Error('sin acceso');
      },
    } as unknown as IDBFactory;
    expect(await createIndexedDbPackStore(roto).get('A1')).toBeNull();
    await expect(createIndexedDbPackStore(roto).all()).rejects.toThrow('sin acceso');
  });

  it('una entrada dañada cuenta como faltante', async () => {
    const factory = new IDBFactory();
    const store = createIndexedDbPackStore(factory);
    await store.put('A1', { version: 1, content: {} });
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = factory.open(PACK_DB_NAME);
      r.onsuccess = () => resolve(r.result);
    });
    await new Promise((resolve) => {
      const tx = db.transaction(PACK_STORE_NAME, 'readwrite');
      tx.objectStore(PACK_STORE_NAME).put({ version: 'uno' }, 'A1');
      tx.oncomplete = resolve;
    });
    db.close();
    expect(await createIndexedDbPackStore(factory).get('A1')).toBeNull();
  });

  it('sin IndexedDB usa la memoria', async () => {
    const store = createIndexedDbPackStore(undefined);
    await store.put('A1', { version: 1, content: {} });
    expect(await store.get('A1')).toEqual({ version: 1, content: {} });
    expect(await createMemoryPackStore().get('A1')).toBeNull();
  });
});
