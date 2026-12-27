import type { RemoteAudio } from '@linguapop/content';
import { describe, expect, it, vi } from 'vitest';
import { createRemoteClips, type ClipCache } from './remote-clips';

const BASE = 'https://proyecto.supabase.co/storage/v1/object/public/audio/';
const A = '0123456789abcd';
const B = 'abcdef0123456a';

function cacheEnMemoria(): ClipCache & { datos: Map<string, Response> } {
  const datos = new Map<string, Response>();
  return {
    datos,
    match: async (url) => datos.get(url)?.clone(),
    put: async (url, response) => void datos.set(url, response.clone()),
    keys: async () => [...datos.keys()],
    delete: async (url) => datos.delete(url),
  };
}

const clip = (bytes = 100, type = 'audio/mpeg') =>
  new Response(new Blob([new Uint8Array(bytes)], { type }), { status: 200 });

function montar(
  opciones: {
    fetchClip?: typeof fetch;
    cache?: ClipCache | null;
    saveData?: boolean | (() => boolean);
    storedAudio?: () => Promise<RemoteAudio[]>;
  } = {},
) {
  const revokeUrl = vi.fn();
  const objectUrl = vi.fn((blob: Blob) => `blob:${blob.size}`);
  const cache = opciones.cache === undefined ? cacheEnMemoria() : opciones.cache;
  const fetchClip = opciones.fetchClip ?? vi.fn(async () => clip());
  const log = vi.fn();
  const clips = createRemoteClips({
    openCache: async () => cache,
    fetchClip: fetchClip as typeof fetch,
    objectUrl,
    storedAudio: opciones.storedAudio,
    revokeUrl,
    saveData: () =>
      typeof opciones.saveData === 'function' ? opciones.saveData() : (opciones.saveData ?? false),
    log,
  });
  return {
    clips,
    cache,
    fetchClip: fetchClip as ReturnType<typeof vi.fn>,
    log,
    revokeUrl,
    objectUrl,
  };
}

describe('clips de audio remotos', () => {
  it('sin audio registrado no conoce ninguna clave', async () => {
    const { clips } = montar();
    expect(clips.has(A)).toBe(false);
    await expect(clips.urlOf(A)).rejects.toThrow('clip desconocido');
  });

  it('al registrar el audio guarda por adelantado lo que falta, una sola vez cada clip', async () => {
    const { clips, fetchClip, cache } = montar();
    await clips.use({ baseUrl: BASE, keys: [A, B] });
    expect(fetchClip).toHaveBeenCalledTimes(2);
    expect(fetchClip).toHaveBeenCalledWith(
      `${BASE}${A}.mp3`,
      expect.objectContaining({ credentials: 'omit' }),
    );
    expect([...(cache as ReturnType<typeof cacheEnMemoria>).datos.keys()].sort()).toEqual(
      [`${BASE}${A}.mp3`, `${BASE}${B}.mp3`].sort(),
    );
    await clips.use({ baseUrl: BASE, keys: [A, B] });
    expect(fetchClip).toHaveBeenCalledTimes(2); // ya guardados: no se vuelve a pedir
  });

  it('un clip guardado suena sin red', async () => {
    const { clips, fetchClip } = montar();
    await clips.use({ baseUrl: BASE, keys: [A] });
    fetchClip.mockRejectedValue(new Error('sin red'));
    expect(await clips.urlOf(A)).toBe('blob:100');
  });

  it('retira de la caché lo que el snapshot ya no menciona', async () => {
    const { clips, cache } = montar();
    await clips.use({ baseUrl: BASE, keys: [A, B] });
    await clips.use({ baseUrl: BASE, keys: [A] });
    expect([...(cache as ReturnType<typeof cacheEnMemoria>).datos.keys()]).toEqual([
      `${BASE}${A}.mp3`,
    ]);
    expect(clips.has(B)).toBe(false);
  });

  it('un clip que falla al guardar por adelantado se registra y se reintenta al reproducirlo', async () => {
    const fetchClip = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('sin red'));
    fetchClip.mockImplementation(async () => clip());
    const { clips, log } = montar({ fetchClip });
    await clips.use({ baseUrl: BASE, keys: [A] });
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`Clip ${A} sin guardar: sin red`));
    expect(await clips.urlOf(A)).toBe('blob:100');
  });

  it('rechaza respuestas con error, vacías, enormes o que no son audio', async () => {
    for (const respuesta of [
      new Response('no', { status: 404 }),
      clip(0),
      clip(2 * 1024 * 1024),
      clip(50, 'text/html'),
    ]) {
      const { clips, cache } = montar({ fetchClip: vi.fn(async () => respuesta) as never });
      await clips.use({ baseUrl: BASE, keys: [A] });
      await expect(clips.urlOf(A)).rejects.toThrow();
      expect((cache as ReturnType<typeof cacheEnMemoria>).datos.size).toBe(0);
    }
  });

  it('sin caché del navegador igual suena (no se guarda, solo se descarga)', async () => {
    const { clips, fetchClip } = montar({ cache: null });
    await clips.use({ baseUrl: BASE, keys: [A] });
    expect(await clips.urlOf(A)).toBe('blob:100');
    expect(fetchClip).toHaveBeenCalledTimes(1);
  });

  it('una caché que falla al guardar no impide reproducir', async () => {
    const cache = cacheEnMemoria();
    cache.put = async () => Promise.reject(new Error('cuota'));
    const { clips } = montar({ cache });
    await clips.use({ baseUrl: BASE, keys: [A] });
    expect(await clips.urlOf(A)).toBe('blob:100');
  });

  it('un clip pedido mientras se guarda por adelantado comparte esa descarga', async () => {
    const { clips, fetchClip } = montar();
    const guardando = clips.use({ baseUrl: BASE, keys: [A] });
    const [url] = await Promise.all([clips.urlOf(A), guardando]);
    expect(url).toBe('blob:100');
    expect(fetchClip).toHaveBeenCalledTimes(1);
  });

  it('cambiar de snapshot cambia la dirección de los clips y descarta lo guardado de la anterior', async () => {
    const { clips, cache } = montar();
    await clips.use({ baseUrl: BASE, keys: [A] });
    const OTRA = 'https://cdn.ejemplo.dev/audio/';
    await clips.use({ baseUrl: OTRA, keys: [A] });
    expect([...(cache as ReturnType<typeof cacheEnMemoria>).datos.keys()]).toEqual([
      `${OTRA}${A}.mp3`,
    ]);
  });

  it('ignora claves del snapshot que no son huellas', async () => {
    const { clips, fetchClip } = montar();
    await clips.use({ baseUrl: BASE, keys: ['../../secreto', A] });
    expect(clips.has('../../secreto')).toBe(false);
    expect(fetchClip).toHaveBeenCalledTimes(1);
  });

  it('cada descarga lleva un tiempo máximo y no manda credenciales', async () => {
    const { clips, fetchClip } = montar();
    await clips.use({ baseUrl: BASE, keys: [A] });
    const opciones = fetchClip.mock.calls[0]![1] as RequestInit;
    expect(opciones.credentials).toBe('omit');
    expect(opciones.signal).toBeInstanceOf(AbortSignal);
  });

  it('rechaza por Content-Length un clip que pasa del tope sin bajarlo', async () => {
    const grande = () =>
      new Response('x', {
        headers: { 'content-length': String(5 * 1024 * 1024), 'content-type': 'audio/mpeg' },
      });
    const { clips } = montar({ fetchClip: vi.fn(async () => grande()) as never });
    await clips.use({ baseUrl: BASE, keys: [A] });
    await expect(clips.urlOf(A)).rejects.toThrow('tamaño');
  });

  it('con ahorro de datos no guarda por adelantado, pero sí al reproducir', async () => {
    const { clips, fetchClip } = montar({ saveData: true });
    await clips.use({ baseUrl: BASE, keys: [A] });
    expect(fetchClip).not.toHaveBeenCalled();
    expect(await clips.urlOf(A)).toBe('blob:100');
    expect(fetchClip).toHaveBeenCalledTimes(1);
  });

  it('un snapshot sin audio vacía la caché y revoca las direcciones creadas', async () => {
    const { clips, cache, revokeUrl } = montar();
    await clips.use({ baseUrl: BASE, keys: [A] });
    await clips.urlOf(A);
    await clips.use(undefined);
    expect((cache as ReturnType<typeof cacheEnMemoria>).datos.size).toBe(0);
    expect(revokeUrl).toHaveBeenCalledWith('blob:100');
    expect(clips.has(A)).toBe(false);
  });

  it('si el snapshot cambia mientras baja un clip, no se queda con su dirección', async () => {
    let soltar!: () => void;
    const lenta = new Promise<void>((r) => (soltar = r));
    const fetchClip = vi.fn(async () => {
      await lenta;
      return clip();
    });
    const { clips, objectUrl } = montar({ fetchClip: fetchClip as never, saveData: true });
    await clips.use({ baseUrl: BASE, keys: [A] });
    const pedido = clips.urlOf(A);
    const rechazado = expect(pedido).rejects.toThrow('cambió');
    await clips.use({ baseUrl: 'https://cdn.ejemplo.dev/audio/', keys: [B] });
    soltar();
    await rechazado;
    expect(objectUrl).not.toHaveBeenCalled(); // no queda ninguna dirección por soltar
  });
});

describe('audio del curso y de los paquetes juntos', () => {
  const C = 'cccccccccccccc';
  const urlDe = (key: string) => `${BASE}${key}.mp3`;
  const guardado = (cache: ClipCache | null) =>
    [...(cache as ReturnType<typeof cacheEnMemoria>).datos.keys()].sort();

  it('dos niveles y el curso conviven: ninguno borra lo de otro', async () => {
    const { clips, cache } = montar();
    await clips.use({ baseUrl: BASE, keys: [A] });
    await clips.useLevel('A1', { baseUrl: BASE, keys: [B] });
    await clips.useLevel('A2', { baseUrl: BASE, keys: [C] });
    expect(guardado(cache)).toEqual([A, B, C].map(urlDe).sort());
    expect(await clips.saved([A, B, C])).toBe(true);
    // Una versión nueva de A2 retira solo lo suyo.
    await clips.useLevel('A2', { baseUrl: BASE, keys: [] });
    expect(guardado(cache)).toEqual([A, B].map(urlDe).sort());
  });

  it('al arrancar, el curso no borra el audio de un paquete guardado que aún no se ha leído', async () => {
    const cache = cacheEnMemoria();
    await cache.put(urlDe(B), clip());
    await cache.put(urlDe(C), clip());
    const { clips } = montar({ cache, storedAudio: async () => [{ baseUrl: BASE, keys: [B] }] });
    await clips.use({ baseUrl: BASE, keys: [A] });
    expect(guardado(cache)).toEqual([A, B].map(urlDe).sort()); // C no lo menciona nadie
    await clips.use(undefined);
    expect(guardado(cache)).toEqual([urlDe(B)]);
  });

  it('si no se sabe qué paquetes hay guardados, no retira nada', async () => {
    const cache = cacheEnMemoria();
    await cache.put(urlDe(B), clip());
    const { clips } = montar({ cache, storedAudio: () => Promise.reject(new Error('IndexedDB')) });
    await clips.use({ baseUrl: BASE, keys: [A] });
    expect(guardado(cache)).toEqual([A, B].map(urlDe).sort());
  });

  it('un paquete que se registra mientras se retira lo viejo no pierde lo suyo', async () => {
    let soltar!: (audio: RemoteAudio[]) => void;
    const cache = cacheEnMemoria();
    await cache.put(urlDe(B), clip());
    const { clips } = montar({
      cache,
      storedAudio: vi
        .fn<() => Promise<RemoteAudio[]>>()
        .mockImplementationOnce(() => new Promise((r) => (soltar = r)))
        .mockResolvedValue([]),
    });
    const curso = clips.use({ baseUrl: BASE, keys: [A] });
    await vi.waitFor(() => expect(soltar).toBeDefined());
    const nivel = clips.useLevel('A1', { baseUrl: BASE, keys: [B] });
    soltar([]);
    await Promise.all([curso, nivel]);
    expect(guardado(cache)).toEqual([A, B].map(urlDe).sort());
  });

  it('registrar un nivel no suelta la dirección de lo que está sonando', async () => {
    const { clips, revokeUrl } = montar();
    await clips.use({ baseUrl: BASE, keys: [A] });
    const url = await clips.urlOf(A);
    await clips.useLevel('A1', { baseUrl: BASE, keys: [B] });
    expect(revokeUrl).not.toHaveBeenCalled();
    expect(await clips.urlOf(A)).toBe(url);
  });

  it('guarda hasta seis a la vez entre todas las fuentes, y una lenta no frena a las demás', async () => {
    const claves = (de: number, n: number) =>
      Array.from({ length: n }, (_, i) => (de + i).toString(16).padStart(14, '0'));
    const curso = claves(1, 10);
    const nivel = claves(100, 10);
    let activas = 0;
    let maximo = 0;
    let soltar = () => undefined as void;
    const lenta = new Promise<void>((r) => (soltar = r));
    const fetchClip = vi.fn(async (url: string) => {
      maximo = Math.max(maximo, ++activas);
      await (url.includes(curso[0]!) ? lenta : new Promise((r) => setTimeout(r, 1)));
      activas--;
      return clip();
    });
    const { clips, cache } = montar({ fetchClip: fetchClip as unknown as typeof fetch });
    const todo = Promise.all([
      clips.use({ baseUrl: BASE, keys: curso }),
      clips.useLevel('A1', { baseUrl: BASE, keys: nivel }),
    ]);
    const { datos } = cache as ReturnType<typeof cacheEnMemoria>;
    await vi.waitFor(() => expect(datos.size).toBe(19));
    expect(maximo).toBe(6);
    soltar();
    await todo;
    expect(datos.size).toBe(20);
  });

  it('un archivo que falló se reintenta al volver la red, sin repetir lo guardado', async () => {
    let sinRed = true;
    const fetchClip = vi.fn(async (url: string) => {
      if (sinRed && url === urlDe(B)) throw new Error('sin red');
      return clip();
    });
    const { clips } = montar({ fetchClip: fetchClip as never });
    await clips.useLevel('A1', { baseUrl: BASE, keys: [A, B] });
    expect(await clips.saved([A, B])).toBe(false);
    sinRed = false;
    await clips.retryLevels();
    expect(await clips.saved([A, B])).toBe(true);
    expect(fetchClip.mock.calls.map(([u]) => u)).toEqual([A, B, B].map(urlDe));
  });

  it('con ahorro de datos no baja solo ni al volver la red; «Descargar» sí', async () => {
    const { clips, fetchClip } = montar({ saveData: true });
    await clips.useLevel('A1', { baseUrl: BASE, keys: [A, B] });
    await clips.retryLevels();
    expect(fetchClip).not.toHaveBeenCalled();
    const avisos = vi.fn();
    clips.subscribe(avisos);
    expect(await clips.save([A])).toBe(true);
    expect(fetchClip).toHaveBeenCalledTimes(1);
    expect(avisos).toHaveBeenCalled();
    expect([await clips.saved([A]), await clips.saved([A, B])]).toEqual([true, false]);
  });

  it('una descarga pedida que queda a medias lo dice', async () => {
    const fetchClip = vi.fn(async (url: string) => {
      if (url === urlDe(B)) throw new Error('sin red');
      return clip();
    });
    const { clips } = montar({ fetchClip: fetchClip as never, saveData: true });
    await clips.useLevel('A1', { baseUrl: BASE, keys: [A, B] });
    expect(await clips.save([A, B])).toBe(false);
    expect(await clips.save([C])).toBe(false); // nadie la publica
    expect(await clips.saved([A])).toBe(true);
  });

  it('sin caché, lo descargado a pedido queda en memoria y suena sin red', async () => {
    const { clips, fetchClip } = montar({ cache: null });
    await clips.useLevel('A1', { baseUrl: BASE, keys: [A] });
    expect(await clips.saved([A])).toBe(false);
    expect(await clips.save([A])).toBe(true);
    fetchClip.mockRejectedValue(new Error('sin red'));
    expect(await clips.saved([A])).toBe(true);
    expect(await clips.urlOf(A)).toBe('blob:100');
  });
});

describe('audio británico', () => {
  const C = 'fedcba9876543a';
  const url = (k: string) => `${BASE}${k}.mp3`;
  const us = { baseUrl: BASE, keys: [A] };
  const gb = { baseUrl: BASE, keys: [B, C] };

  it('sin elegirlo no se baja y todo suena americano; al elegirlo, se guarda y suena sin red', async () => {
    const { clips, fetchClip } = montar();
    await clips.use(us, gb);
    expect(fetchClip.mock.calls.map(([u]) => u)).toEqual([url(A)]);
    expect(clips.accent()).toBe('us');
    await clips.setAccent('gb');
    expect(clips.accent()).toBe('gb');
    expect(await clips.british()).toEqual({
      total: 2,
      saved: 2,
      downloading: false,
      courseMissing: false,
    });
    fetchClip.mockRejectedValue(new Error('sin red'));
    expect(await clips.urlOf(B)).toMatch(/^blob:/);
  });

  it('volver al americano no borra ni pide nada, y una limpieza posterior conserva lo británico', async () => {
    const { clips, fetchClip } = montar();
    await clips.use(us, gb);
    await clips.setAccent('gb');
    const antes = fetchClip.mock.calls.length;
    await clips.setAccent('us');
    expect(clips.accent()).toBe('us');
    await clips.useLevel('A1', us);
    expect((await clips.british()).saved).toBe(2);
    expect(fetchClip).toHaveBeenCalledTimes(antes);
  });

  it('volver al americano a mitad de la descarga la detiene', async () => {
    const keys = Array.from({ length: 10 }, (_, i) => `0123456789abc${i}`);
    const soltar: Array<() => void> = [];
    const fetchClip = vi.fn(() => new Promise<Response>((r) => soltar.push(() => r(clip()))));
    const { clips } = montar({ fetchClip: fetchClip as never });
    await clips.use(undefined, { baseUrl: BASE, keys });
    const bajando = clips.setAccent('gb');
    await vi.waitFor(() => expect(soltar).toHaveLength(6));
    expect((await clips.british()).downloading).toBe(true);
    await clips.setAccent('us');
    soltar.forEach((s) => s());
    await bajando;
    expect(fetchClip).toHaveBeenCalledTimes(6);
    expect((await clips.british()).downloading).toBe(false);
  });

  it('elegido sin red, se guarda al reintentar', async () => {
    const fetchClip = vi.fn(async () => {
      throw new Error('sin red');
    });
    const { clips } = montar({ fetchClip: fetchClip as never });
    await clips.use(undefined, gb);
    await clips.setAccent('gb');
    expect(clips.accent()).toBe('gb');
    expect((await clips.british()).saved).toBe(0);
    fetchClip.mockImplementation((async () => clip()) as never);
    await clips.fetchBritish();
    expect((await clips.british()).saved).toBe(2);
  });

  it('con ahorro de datos solo se baja si la persona lo pide', async () => {
    const { clips, fetchClip } = montar({ saveData: true });
    await clips.use(us, gb);
    await clips.setAccent('gb');
    await clips.fetchBritish();
    expect(fetchClip).not.toHaveBeenCalled();
    await clips.fetchBritish(true);
    expect(fetchClip.mock.calls.map(([u]) => u)).toEqual([url(B), url(C)]); // el americano, no
  });

  it('un contenido sin británico suena americano aunque se elija', async () => {
    const { clips } = montar();
    await clips.use(us);
    await clips.setAccent('gb');
    expect(clips.accent()).toBe('us');
    expect(await clips.british()).toMatchObject({ total: 0, courseMissing: false });
  });

  it('si solo un nivel trae británico, avisa que falta el del curso hasta que llega', async () => {
    const { clips } = montar();
    await clips.use(us);
    await clips.useLevel('A1', us, gb);
    await clips.setAccent('gb');
    expect(await clips.british()).toMatchObject({ total: 2, saved: 2, courseMissing: true });
    await clips.use(us, gb);
    expect((await clips.british()).courseMissing).toBe(false);
  });
});
