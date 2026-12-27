import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildTestLevelPacks,
  seedCourse,
  seedPairs,
  seedReadings,
  summarizeChange,
  type LevelPack,
} from '../packages/content/src';
// @ts-expect-error módulos .mjs de herramienta, sin tipos
import {
  ContenidoInvalido,
  crearBorrador,
  crearBorradorNivel,
  preparar,
  publicar,
  publicarNivel,
  revisar,
  revisarNivel,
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
    expect(o.generar).toHaveBeenCalledTimes(10 + listo.planGb.toGenerate.length);

    const draft = await autor.draft(SCHEMA);
    expect(draft.version).toBe(r.version);
    expect(draft.content).toEqual(listo.content);
    // El listado real del bucket trae los clips subidos (o los de una corrida anterior).
    const nombres = await autor.audioNames();
    for (const clave of [...listo.plan.remote, ...listo.planGb.remote]) {
      expect(nombres.has(`${clave}.mp3`)).toBe(true);
    }
    // La segunda vez ya están todos en el bucket: no se genera nada.
    const otra = opciones();
    await crearBorrador({ api: autor, ...otra });
    expect(otra.generar).not.toHaveBeenCalled();
    // En una base nueva sube también las más de 600 grabaciones británicas.
  }, 60_000);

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

describe.skipIf(!url || !anonKey || !serviceKey)(
  'pnpm contenido --nivel contra Supabase local',
  () => {
    let autor: Api;
    let publicador: Api;
    let anonimo: Api;

    /** Los paquetes de prueba con una frase propia de esta corrida en A1: su audio va al bucket. */
    const paquetes = (): LevelPack[] => {
      const [a1, a2] = copia(buildTestLevelPacks());
      // Sin videos: publicarlos pide además preguntar a YouTube, y aquí no hay clave.
      for (const u of [...a1!.units, ...a2!.units]) delete u.videos;
      a1!.units[0]!.lessons[0]!.teach!.push({ en: `Howdy ${CORRIDA}`, es: `Hola ${CORRIDA}` });
      return [a1!, a2!];
    };
    const opciones = (nivel: 'A1' | 'A2', pack: LevelPack) => ({
      nivel,
      pack,
      bundledKeys,
      log: () => undefined,
      generar: generar(),
    });

    /** Lo que lee alguien sin sesión de una tabla, con la clave anónima. */
    async function leerSinSesion(ruta: string): Promise<Record<string, unknown>[]> {
      const respuesta = await fetch(`${url}/rest/v1/${ruta}`, { headers: { apikey: anonKey! } });
      expect(respuesta.ok).toBe(true);
      return (await respuesta.json()) as Record<string, unknown>[];
    }

    /** Borra los punteros de los paquetes (con la clave de servicio): parte sin ningún nivel publicado. */
    async function sinNivelesPublicados(): Promise<void> {
      const respuesta = await fetch(`${url}/rest/v1/content_pack_latest?level=neq.__`, {
        method: 'DELETE',
        headers: comoServicio,
      });
      expect(respuesta.ok).toBe(true);
    }

    /** Revisa y publica, como publicador, el borrador abierto del nivel. */
    async function revisarYPublicar(nivel: 'A1' | 'A2') {
      const r = await revisarNivel({ api: publicador, nivel, bundledKeys });
      expect(r.problems).toEqual([]);
      const hecho = await publicarNivel({
        api: publicador,
        nivel,
        bundledKeys,
        confirmar: true,
        version: r.version,
        revision: r.updatedAt,
      });
      expect(hecho.publicado).toBe(true);
      return r.version as number;
    }

    let v1Antes: unknown;

    beforeAll(async () => {
      await sinNivelesPublicados();
      [autor, publicador] = await Promise.all([cuenta('author'), cuenta('publisher')]);
      // Un borrador que dejó otra corrida conserva su versión (vieja) al reemplazarse: se descarta.
      for (const nivel of ['A1', 'A2']) await autor.rpc('discard_pack_draft', { p_level: nivel });
      anonimo = createApi({ url, anonKey });
      v1Antes = await anonimo.published(SCHEMA);
    });

    afterAll(async () => {
      // Publicar por nivel no toca la versión 1.
      if (anonimo) expect(await anonimo.published(SCHEMA)).toEqual(v1Antes);
    });

    it('A2 sin A1 publicado: una palabra enseñada solo en A1 se reporta y no se guarda nada', async () => {
      const [a1, a2] = paquetes();
      const unidad = a2!.units[0]!;
      const leccion = unidad.lessons.find((l) => l.teach)!;
      unidad.exercises.push({
        id: `${unidad.id}-x1`,
        type: 'write',
        es: 'x',
        en: a1!.units[0]!.lessons[0]!.teach![4]!.en,
        alternatives: [],
        skill: 'write',
      });
      leccion.exerciseIds.push(`${unidad.id}-x1`);
      const antes = await autor.draftPack('A2');
      const error = await crearBorradorNivel({ api: autor, ...opciones('A2', a2!) }).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(ContenidoInvalido);
      expect((error as { problems: { code: string }[] }).problems.map((p) => p.code)).toEqual([
        'untaught-term',
      ]);
      expect(await autor.draftPack('A2')).toEqual(antes);
    });

    it('un paquete inválido no genera audio ni cambia el borrador ni el bucket', async () => {
      const [a1] = paquetes();
      delete (a1!.units[0]!.exercises[0] as { skill?: string }).skill;
      const antes = { draft: await autor.draftPack('A1'), nombres: await autor.audioNames() };
      const o = opciones('A1', a1!);
      await expect(crearBorradorNivel({ api: autor, ...o })).rejects.toBeInstanceOf(
        ContenidoInvalido,
      );
      expect(o.generar).not.toHaveBeenCalled();
      expect(await autor.draftPack('A1')).toEqual(antes.draft);
      expect(await autor.audioNames()).toEqual(antes.nombres);
    });

    it('el rol manda: un autor no publica un nivel llamando a la base', async () => {
      const [a1] = paquetes();
      const o = opciones('A1', a1!);
      await crearBorradorNivel({ api: autor, ...o });
      // Los clips de la frase de esta corrida no estaban en el bucket.
      expect(o.generar).toHaveBeenCalled();
      const r = await revisarNivel({ api: autor, nivel: 'A1', bundledKeys });
      expect(r.problems).toEqual([]);
      const directo = autor.rpc('publish_pack', {
        p_level: 'A1',
        p_version: r.version,
        p_updated_at: r.updatedAt,
      });
      await expect(directo).rejects.toMatchObject({ code: '42501' });
      expect(await autor.publishedPack('A1')).toBeNull();
    });

    it('publica A1 y luego A2 con versiones globales crecientes, y re-publicar A1 solo mueve A1', async () => {
      const vA1 = await revisarYPublicar('A1');
      expect((await anonimo.publishedPack('A1')).version).toBe(vA1);
      expect(await publicador.draftPack('A1')).toBeNull();

      const [, a2] = paquetes();
      await crearBorradorNivel({ api: autor, ...opciones('A2', a2!) });
      const vA2 = await revisarYPublicar('A2');
      expect(vA2).toBeGreaterThan(vA1);
      expect((await anonimo.publishedPack('A1')).version).toBe(vA1);

      // Segundo borrador de A1: la fila vieja sigue publicada y sin cambios, A2 intacto.
      const ruta = `content_pack?version=eq.${vA1}&select=status,content,published_at,updated_at`;
      const vieja = await leerSinSesion(ruta);
      const [a1] = paquetes();
      a1!.units[0]!.lessons[0]!.teach!.push({ en: 'See you soon', es: 'Hasta pronto' });
      await crearBorradorNivel({ api: autor, ...opciones('A1', a1!) });
      const vA1b = await revisarYPublicar('A1');
      expect(vA1b).toBeGreaterThan(vA2);
      expect((await anonimo.publishedPack('A1')).version).toBe(vA1b);
      expect((await anonimo.publishedPack('A2')).version).toBe(vA2);
      expect(await leerSinSesion(ruta)).toEqual(vieja);
      expect(vieja[0]?.status).toBe('published');
    });

    it('sin sesión se lee solo lo publicado', async () => {
      const [, a2] = paquetes();
      await crearBorradorNivel({ api: autor, ...opciones('A2', a2!) });
      expect(await autor.draftPack('A2')).not.toBeNull();
      expect(await leerSinSesion('content_pack?status=eq.draft&select=id')).toEqual([]);
      expect(await anonimo.draftPack('A2')).toBeNull();
      const punteros = await leerSinSesion('content_pack_latest?select=level&order=level');
      expect(punteros).toEqual([{ level: 'A1' }, { level: 'A2' }]);
      expect(await autor.rpc('discard_pack_draft', { p_level: 'A2' })).toBe(true);
    });
  },
);
