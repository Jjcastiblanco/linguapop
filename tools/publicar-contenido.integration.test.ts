import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { seedCourse, seedPairs, seedReadings, summarizeChange } from '../packages/content/src';
// @ts-expect-error módulos .mjs de herramienta, sin tipos
import {
  ContenidoInvalido,
  crearBorrador,
  preparar,
  publicar,
  revisar,
} from '../scripts/lib/publicar.mjs';
// @ts-expect-error módulos .mjs de herramienta, sin tipos
import { ApiError, createApi } from '../scripts/lib/supabase-http.mjs';

// `pnpm contenido` contra una base de Supabase real y local, con su bucket de audio: se corre con
// `pnpm db:test:auth` (y en el CI, job database). La clave de servicio local solo sirve aquí para
// dar a las cuentas de prueba su rol, lo que en producción hace a mano quien administra la base; la
// herramienta sigue usando solo la clave anónima y la sesión. Sin las variables se omite.
const url = process.env.SUPABASE_TEST_URL;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_KEY;

const RAIZ = join(import.meta.dirname, '..');
const SCHEMA = 1;
const copia = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const fuente = () => ({
  course: copia(seedCourse),
  readings: copia(seedReadings),
  pairs: copia(seedPairs),
});
/** Palabras propias de esta corrida: sus clips nunca están en el bucket, así que siempre se suben. */
const CORRIDA = crypto.randomUUID().slice(0, 8);
/** La semilla con un par nuevo: sus clips no están empaquetados y van al bucket. */
const fuenteConParNuevo = () => {
  const f = fuente();
  f.pairs.push({
    id: 'pair-wolf-woof',
    a: { en: `wolf ${CORRIDA}`, es: `lobo ${CORRIDA}` },
    b: { en: `woof ${CORRIDA}`, es: `guau ${CORRIDA}` },
    contrast: 'i-ih',
  });
  return f;
};
const bundledKeys = new Set<string>(
  JSON.parse(readFileSync(join(RAIZ, 'apps/app/public/audio/manifest.json'), 'utf8')).keys,
);
/** Audio falso: la prueba no necesita Kokoro, solo bytes que el bucket acepte como mp3. */
const generar = () => vi.fn(async () => Buffer.from('ID3 audio de prueba'));

type Api = ReturnType<typeof createApi>;

/** Crea una cuenta con correo aleatorio, le pone el rol con la clave de servicio y entra. */
async function cuenta(role: 'author' | 'publisher'): Promise<Api> {
  const correo = `${role}-${crypto.randomUUID()}@prueba.test`;
  const password = 'secreto-123';
  const alta = await fetch(`${url}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: anonKey!, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: correo, password }),
  });
  expect(alta.ok).toBe(true);
  const cuerpo = (await alta.json()) as { id?: string; user?: { id: string } };
  const id = cuerpo.user?.id ?? cuerpo.id;
  expect(id).toBeTruthy();
  const rol = await fetch(`${url}/rest/v1/profiles?id=eq.${id}`, {
    method: 'PATCH',
    headers: {
      apikey: serviceKey!,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify({ role }),
  });
  expect(rol.ok).toBe(true);
  expect(await rol.json()).toEqual([expect.objectContaining({ id, role })]);
  return enHttps(await createApi({ url, anonKey }).signIn(correo, password));
}

const comoServicio = {
  apikey: serviceKey!,
  Authorization: `Bearer ${serviceKey}`,
  'Content-Type': 'application/json',
  Prefer: 'return=representation',
};

/** El id de la semilla publicada (versión 1), que es lo vigente en una base recién creada. */
async function semilla(): Promise<string> {
  const respuesta = await fetch(
    `${url}/rest/v1/content_snapshots?schema_version=eq.${SCHEMA}&version=eq.1&select=id`,
    { headers: comoServicio },
  );
  expect(respuesta.ok).toBe(true);
  const [fila] = (await respuesta.json()) as { id: string }[];
  expect(fila?.id).toBeTruthy();
  return fila!.id;
}

/** Pone `content_latest` de la versión de esquema en un snapshot, con la clave de servicio. */
async function apuntarLatest(snapshotId: string): Promise<void> {
  const respuesta = await fetch(`${url}/rest/v1/content_latest?schema_version=eq.${SCHEMA}`, {
    method: 'PATCH',
    headers: comoServicio,
    body: JSON.stringify({ snapshot_id: snapshotId }),
  });
  expect(respuesta.ok).toBe(true);
}

/**
 * El validador solo acepta un `audio.baseUrl` https y la base local es http. El cliente real se usa
 * tal cual salvo en eso: anuncia su dirección pública con https y, al comprobar que un clip se sirve,
 * la pide de vuelta por http a la base local.
 */
function enHttps(api: Api): Api {
  const real: string = api.publicBase();
  const segura = real.replace(/^http:/, 'https:');
  return {
    ...api,
    publicBase: () => segura,
    audioPublic: (baseUrl: string, clave: string) =>
      api.audioPublic(baseUrl === segura ? real : baseUrl, clave),
  };
}

describe.skipIf(!url || !anonKey || !serviceKey)('pnpm contenido contra Supabase local', () => {
  let autor: Api;
  let publicador: Api;

  let semillaId: string;

  // La base local es compartida y otras pruebas esperan la semilla como contenido vigente: se parte
  // de ella (también si una corrida interrumpida dejó publicado lo de esta prueba) y se vuelve a ella.
  beforeAll(async () => {
    semillaId = await semilla();
    await apuntarLatest(semillaId);
    [autor, publicador] = await Promise.all([cuenta('author'), cuenta('publisher')]);
  });

  afterAll(async () => {
    if (semillaId) await apuntarLatest(semillaId);
  });

  const opciones = () => ({
    fuente: fuenteConParNuevo(),
    bundledKeys,
    schemaVersion: SCHEMA,
    log: () => undefined,
    generar: generar(),
  });

  it('un autor sube los clips que faltan y guarda el borrador', async () => {
    expect(await autor.myRole()).toBe('author');
    const listo = preparar({
      fuente: fuenteConParNuevo(),
      bundledKeys,
      uploadedKeys: new Set([...(await autor.audioNames())].map((n) => n.replace(/\.mp3$/, ''))),
      baseUrl: autor.publicBase(),
    });
    expect(listo.plan.remote).toHaveLength(10);
    // Los clips del par de esta corrida no están en el bucket: se generan y se suben todos.
    expect(listo.plan.toGenerate).toHaveLength(10);
    const o = opciones();
    const r = await crearBorrador({ api: autor, ...o });
    expect(o.generar).toHaveBeenCalledTimes(10);

    const draft = await autor.draft(SCHEMA);
    expect(draft.version).toBe(r.version);
    expect(draft.content).toEqual(listo.content);
    // El listado real del bucket trae los clips subidos (o los de una corrida anterior).
    const nombres = await autor.audioNames();
    for (const clave of listo.plan.remote) expect(nombres.has(`${clave}.mp3`)).toBe(true);
    // La segunda vez ya están todos en el bucket: no se genera nada.
    const otra = opciones();
    await crearBorrador({ api: autor, ...otra });
    expect(otra.generar).not.toHaveBeenCalled();
  });

  it('con contenido inválido no genera audio ni cambia el borrador ni el bucket', async () => {
    const antes = { draft: await autor.draft(SCHEMA), nombres: await autor.audioNames() };
    const o = opciones();
    // Un par con palabras que nunca se subieron: si el contenido fuera válido habría audio por generar.
    const nunca = crypto.randomUUID().slice(0, 8);
    o.fuente.pairs.push({
      id: `pair-nunca-${nunca}`,
      a: { en: `zip${nunca}`, es: `cremallera ${nunca}` },
      b: { en: `zap${nunca}`, es: `zas ${nunca}` },
      contrast: 'i-ih',
    });
    o.fuente.readings[0]!.lines[0] = 'Hello zebra giraffe okapi';
    const plan = preparar({
      fuente: o.fuente,
      bundledKeys,
      uploadedKeys: new Set([...antes.nombres].map((n) => n.replace(/\.mp3$/, ''))),
      baseUrl: autor.publicBase(),
    });
    expect(plan.problems.length).toBeGreaterThan(0);
    expect(plan.plan.toGenerate.length).toBeGreaterThan(0);
    await expect(crearBorrador({ api: autor, ...o })).rejects.toBeInstanceOf(ContenidoInvalido);
    expect(o.generar).not.toHaveBeenCalled();
    expect(await autor.draft(SCHEMA)).toEqual(antes.draft);
    expect(await autor.audioNames()).toEqual(antes.nombres);
  });

  it('un autor no publica, ni con la herramienta ni llamando a la base', async () => {
    const antes = await autor.published(SCHEMA);
    const r = await revisar({ api: autor, bundledKeys, schemaVersion: SCHEMA });
    expect(r.problems).toEqual([]);
    await expect(
      publicar({
        api: autor,
        bundledKeys,
        schemaVersion: SCHEMA,
        confirmar: true,
        version: r.version,
        revision: r.updatedAt,
      }),
    ).rejects.toThrow(/rol «author»/);
    const directo = autor.rpc('publish_content', {
      p_schema_version: SCHEMA,
      p_version: r.version,
      p_updated_at: r.updatedAt,
    });
    await expect(directo).rejects.toBeInstanceOf(ApiError);
    await expect(directo).rejects.toMatchObject({ code: '42501' });
    expect(await autor.published(SCHEMA)).toEqual(antes);
  });

  it('un publicador revisa y publica lo que revisó', async () => {
    const r = await revisar({ api: publicador, bundledKeys, schemaVersion: SCHEMA });
    expect(r.problems).toEqual([]);
    const hecho = await publicar({
      api: publicador,
      bundledKeys,
      schemaVersion: SCHEMA,
      confirmar: true,
      version: r.version,
      revision: r.updatedAt,
    });
    expect(hecho.publicado).toBe(true);
    const publicado = await publicador.published(SCHEMA);
    expect(publicado.version).toBe(r.version);
    expect(await publicador.draft(SCHEMA)).toBeNull();

    // Lo que devuelve jsonb trae las claves en otro orden: el mismo contenido no sale como cambiado.
    const mismo = preparar({
      fuente: fuenteConParNuevo(),
      bundledKeys,
      baseUrl: publicador.publicBase(),
    });
    expect(JSON.stringify(publicado.content)).not.toBe(JSON.stringify(mismo.content));
    expect(summarizeChange(publicado.content, mismo.content)).toEqual([]);
  });
});
