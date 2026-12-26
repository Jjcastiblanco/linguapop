import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ProgressEventSchema,
  currentLevel,
  foldEvents,
  parseKnownEvents,
} from '../../../packages/domain/src';
import { TEST_CONTEXT } from '../../../packages/domain/src/progress/test-support';
// @ts-expect-error módulos .mjs de herramienta, sin tipos
import { cargarBanco, leerBanco, sintetizarJuguete } from '../../../scripts/lib/banco.mjs';
// @ts-expect-error módulos .mjs de herramienta, sin tipos
import { createApi } from '../../../scripts/lib/supabase-http.mjs';

// El examen de punta a punta contra Supabase local, con la función `examen` servida por el edge runtime: se corre
// con `pnpm db:test:auth` (y en el CI, job database). Sin las variables se omite. La clave de servicio solo sirve
// aquí para dar a las cuentas de prueba su rol y su interruptor, lo que en staging hace a mano quien administra la
// base, y para llamar a `exam_level_from_events` en la prueba de paridad.
const url = process.env.SUPABASE_TEST_URL;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_KEY;

const RAIZ = join(import.meta.dirname, '../../..');
const JUGUETE = join(RAIZ, 'scripts/fixtures/banco-juguete.json');
/** Namespace UUID v5 de los eventos del examen (migración 20261214). */
const NAMESPACE = '6f1c9a52-3d7e-4b8a-9e21-5c0d4f7a8b13';

/** UUID v5 (RFC 4122) para comparar con el que calcula la base. */
function uuidV5(namespace: string, name: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(ns).update(name, 'utf8').digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

type Banco = {
  items: {
    skill: string;
    question: string;
    transcript?: string;
    options?: { id: string; text: string }[];
    answer?: string;
  }[];
};
type Pregunta = {
  slot: number;
  skill: string;
  question: string;
  options: string[];
  plays?: number;
  takes?: number;
};

describe.skipIf(!url || !anonKey || !serviceKey)(
  'examen de lectura, escucha, escritura y habla contra Supabase local',
  () => {
    /** Una petición a la API local con la clave de servicio o la sesión de una persona. */
    async function api(
      ruta: string,
      init: RequestInit & { token?: string; servicio?: boolean } = {},
    ) {
      const clave = init.servicio ? serviceKey! : anonKey!;
      const res = await fetch(`${url}${ruta}`, {
        ...init,
        headers: {
          apikey: clave,
          authorization: `Bearer ${init.token ?? clave}`,
          'content-type': 'application/json',
          ...init.headers,
        },
      });
      const texto = await res.text();
      return {
        ok: res.ok,
        status: res.status,
        data: texto ? (JSON.parse(texto) as unknown) : null,
      };
    }

    async function cuenta(opciones: { publicador?: boolean; interruptor?: boolean } = {}) {
      const alta = await api('/auth/v1/signup', {
        method: 'POST',
        body: JSON.stringify({
          email: `examen-${crypto.randomUUID()}@prueba.test`,
          password: 'secreto-123',
        }),
      });
      expect(alta.ok).toBe(true);
      const sesion = alta.data as { access_token: string; user: { id: string } };
      const id = sesion.user.id;
      const token = sesion.access_token;
      if (opciones.publicador) {
        const r = await api(`/rest/v1/profiles?id=eq.${id}`, {
          method: 'PATCH',
          servicio: true,
          body: JSON.stringify({ role: 'publisher' }),
        });
        expect(r.ok).toBe(true);
      }
      if (opciones.interruptor) {
        const r = await api('/rest/v1/feature_flag_accounts', {
          method: 'POST',
          servicio: true,
          body: JSON.stringify({ key: 'curriculo_nuevo', user_id: id }),
        });
        expect(r.ok).toBe(true);
      }
      return { id, token };
    }

    /** Llama a la función `examen` como la app, con la sesión de la persona (o solo la clave anónima). */
    async function examen(token: string | null, body: Record<string, unknown>) {
      const res = await fetch(`${url}/functions/v1/examen`, {
        method: 'POST',
        headers: {
          apikey: anonKey!,
          authorization: `Bearer ${token ?? anonKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    }

    it('solo con la clave anónima responde 401; sin interruptor, 403', async () => {
      expect((await examen(null, { op: 'estado' })).status).toBe(401);
      const sin = await cuenta();
      expect(await examen(sin.token, { op: 'estado' })).toMatchObject({
        status: 403,
        body: { error: 'flag_off' },
      });
    });

    /**
     * Carga el juguete (el publicador sube el MP3 de juguete de cada escucha, como `pnpm examen:cargar
     * --audio-juguete`) y calibra la escritura y el habla A1 con el proveedor falso, como `pnpm examen:calibrar`.
     */
    let preparado: Promise<Banco> | null = null;
    /** Una sola vez por archivo: el banco y la calibración son de todos, y cada calibración gasta del aparte del día. */
    const cargarYCalibrar = () => (preparado ??= prepararExamen());

    async function prepararExamen() {
      const publicador = await cuenta({ publicador: true });
      const banco = leerBanco(JUGUETE) as Banco;
      const carga = await cargarBanco({
        api: createApi({ url, anonKey, token: publicador.token }),
        banco,
        sintetizar: sintetizarJuguete(),
      });
      expect(carga.nuevas + carga.sin_cambios).toBe(120);

      for (const habilidad of ['write', 'speak']) {
        const corrida = crypto.randomUUID();
        for (let indice = 1; indice <= 10; indice++) {
          const propuesta = await examen(publicador.token, {
            op: 'calibrar',
            paso: 'proponer',
            nivel: 'A1',
            habilidad,
            indice,
          });
          expect(propuesta.status).toBe(200);
          expect(propuesta.body.tarea_id).toMatch(new RegExp(`^juguete-a1-${habilidad}-`));
          // Lista de chequeo de Jhon: tema sí, todos los datos, sin español, frases completas, se entiende (85).
          const calificada = await examen(publicador.token, {
            op: 'calibrar',
            paso: 'calificar',
            corrida,
            nivel: 'A1',
            habilidad,
            indice,
            tarea_id: propuesta.body.tarea_id,
            texto: propuesta.body.texto,
            marcas: 's t n s s',
          });
          expect(calificada).toEqual({
            status: 200,
            body: { indice, referencia: 85, nota_ia: 80, en_banda: true },
          });
        }
        const cierre = await examen(publicador.token, {
          op: 'calibrar',
          paso: 'cerrar',
          corrida,
          habilidad,
        });
        expect(cierre.body).toMatchObject({
          aciertos: 10,
          total: 10,
          calibrado: true,
          vigente: true,
        });
      }
      return banco;
    }

    /** Un simulacro aprobado de A1, como el guion `simulacro-aprobado-de-prueba`: sin él el examen no empieza. */
    async function aprobarSimulacro(persona: string) {
      const r = await api('/rest/v1/rpc/insert_server_event', {
        method: 'POST',
        servicio: true,
        body: JSON.stringify({
          p_user_id: persona,
          p_type: 'server.mock_passed@1',
          p_payload: { attempt_id: crypto.randomUUID(), level: 'A1' },
        }),
      });
      expect(r.ok).toBe(true);
    }

    /** Los tipos de los eventos de una persona, como los baja la app. */
    async function tiposDeEventos(token: string): Promise<string[]> {
      const r = await api('/rest/v1/progress_events?select=type', { token });
      expect(r.ok).toBe(true);
      return (r.data as { type: string }[]).map((f) => f.type).sort();
    }

    /** Sube como la app: `PUT` con el cuerpo crudo a la URL firmada, sin sesión ni clave. */
    const subirVoz = (ruta: string, cuerpo: string, tipo = 'audio/webm') =>
      fetch(`${url}${ruta}`, { method: 'PUT', headers: { 'content-type': tipo }, body: cuerpo });

    /** Lo que hay en el bucket de voz de un intento (con la clave de servicio): `<slot>-<toma>`. */
    async function tomas(persona: string, intento: string): Promise<string[]> {
      const r = await api('/storage/v1/object/list/examen-voz', {
        method: 'POST',
        servicio: true,
        body: JSON.stringify({ prefix: `${persona}/${intento}`, limit: 100 }),
      });
      expect(r.ok).toBe(true);
      return (r.data as { name: string }[]).map((o) => o.name);
    }

    /** Termina las secciones que falten hasta `destino`, la empieza como la app y devuelve sus preguntas. */
    async function pasarA(
      token: string,
      id: string,
      destino: string,
      modo?: string,
    ): Promise<Pregunta[]> {
      const enModo = modo ? { modo } : {};
      type Intento = {
        questions: Pregunta[];
        section: { skill: string; open: boolean; next: { skill: string } | null };
      };
      let intento = (await examen(token, { op: 'estado', ...enModo })).body.attempt as Intento;
      while (intento.section.skill !== destino) {
        const { skill, next } = intento.section;
        const cerrada = await examen(token, {
          op: 'seccion',
          ...enModo,
          attempt_id: id,
          habilidad: skill,
          paso: 'cerrar',
        });
        expect(cerrada.status).toBe(200);
        expect(cerrada.body.attempt).toMatchObject({ questions: [], section: { open: false } });
        const abierta = await examen(token, {
          op: 'seccion',
          ...enModo,
          attempt_id: id,
          habilidad: next!.skill,
          paso: 'empezar',
        });
        expect(abierta.status).toBe(200);
        intento = abierta.body.attempt as Intento;
        expect(intento.section).toMatchObject({ skill: next!.skill, open: true });
      }
      return intento.questions;
    }

    it('calibrar: una cuenta que no es publicadora recibe 403', async () => {
      const ana = await cuenta({ interruptor: true });
      expect(
        await examen(ana.token, {
          op: 'calibrar',
          paso: 'proponer',
          nivel: 'A1',
          habilidad: 'write',
          indice: 1,
        }),
      ).toEqual({ status: 403, body: { error: 'forbidden' } });
    });

    it('calibra, lee, escucha, escribe y habla, envía y queda calificado; el segundo empezar da attempt_used', async () => {
      const banco = await cargarYCalibrar();

      const ana = await cuenta({ interruptor: true });
      await aprobarSimulacro(ana.id);
      const respuestas: unknown[] = [];
      const llamar = async (body: Record<string, unknown>) => {
        const r = await examen(ana.token, body);
        respuestas.push(r.body);
        return r;
      };

      const estado = await llamar({ op: 'estado' });
      expect(estado.status).toBe(200);
      expect(estado.body).toMatchObject({ level: 'A1', can_start: true, attempt: null });
      expect(estado.body.sections).toEqual([
        { skill: 'read', count: 8, minutes: 20 },
        { skill: 'listen', count: 8, minutes: 20 },
        { skill: 'write', count: 2, minutes: 25 },
        { skill: 'speak', count: 2, minutes: 15 },
      ]);

      const empezado = await llamar({ op: 'empezar' });
      expect(empezado.status).toBe(200);
      const intento = empezado.body.attempt as {
        id: string;
        status: string;
        questions: Pregunta[];
      };
      expect(intento.status).toBe('abierto');
      // Solo la sección abierta, con los segundos que cuenta el servidor (cerca de la medianoche, menos de 20 min).
      expect(intento.questions.map((q) => q.skill)).toEqual(Array(8).fill('read'));
      const { section } = empezado.body.attempt as { section: Record<string, unknown> };
      expect(section).toMatchObject({ skill: 'read', open: true, next: { skill: 'listen' } });
      expect(section.remaining_s).toBeLessThanOrEqual(1200);
      expect(await llamar({ op: 'enviar', attempt_id: intento.id })).toEqual({
        status: 400,
        body: { error: 'invalid', detalle: 'faltan_secciones' },
      });

      // La prueba conoce la clave del juguete; la función no la manda nunca.
      const responder = async (q: Pregunta, acertar: boolean) => {
        const item = banco.items.find((i) => i.question === q.question)!;
        const elegida = item.options!.find((o) =>
          acertar ? o.id === item.answer : o.id !== item.answer,
        )!.text;
        return llamar({
          op: 'responder',
          attempt_id: intento.id,
          slot: q.slot,
          opcion: q.options.indexOf(elegida),
        });
      };
      for (const q of intento.questions) {
        expect(await responder(q, true)).toEqual({ status: 200, body: { ok: true } });
      }

      const escuchas = await pasarA(ana.token, intento.id, 'listen');
      // La lectura terminada no se vuelve a responder.
      expect(await responder(intento.questions[0]!, false)).toEqual({
        status: 400,
        body: { error: 'invalid', detalle: 'seccion_cerrada' },
      });
      expect(escuchas.map((q) => q.plays)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);

      // Escuchar: cuenta y firma; la repetición también; la tercera, listen_used. La URL firmada (relativa) da el
      // MP3 a cualquiera que la tenga mientras dure, sin sesión.
      const primera = escuchas[0]!;
      const oir = (reintento?: boolean) =>
        llamar({
          op: 'escuchar',
          attempt_id: intento.id,
          slot: primera.slot,
          ...(reintento ? { reintento } : {}),
        });
      const una = await oir();
      expect(una.status).toBe(200);
      expect(una.body.plays).toBe(1);
      expect(una.body.url).toMatch(
        /^\/storage\/v1\/object\/sign\/examen-audio\/[0-9a-f]{64}\.mp3\?token=/,
      );
      const audio = await fetch(`${url}${una.body.url as string}`);
      expect(audio.status).toBe(200);
      expect(audio.headers.get('content-type')).toBe('audio/mpeg');
      expect(Buffer.from(await audio.arrayBuffer()).length).toBeGreaterThan(0);
      expect((await oir(true)).body.plays).toBe(1);
      expect((await oir()).body.plays).toBe(2);
      expect(await oir()).toEqual({
        status: 400,
        body: { error: 'invalid', detalle: 'listen_used' },
      });
      // Un slot de lectura no se escucha; y el bucket no se lee sin firma, ni con la sesión de la estudiante.
      expect((await llamar({ op: 'escuchar', attempt_id: intento.id, slot: 1 })).status).toBe(400);
      const nombre = /examen-audio\/([0-9a-f]{64}\.mp3)/.exec(una.body.url as string)![1]!;
      expect((await fetch(`${url}/storage/v1/object/public/examen-audio/${nombre}`)).ok).toBe(
        false,
      );
      const conSesion = await fetch(
        `${url}/storage/v1/object/authenticated/examen-audio/${nombre}`,
        {
          headers: { apikey: anonKey!, authorization: `Bearer ${ana.token}` },
        },
      );
      expect(conSesion.ok).toBe(false);
      // Recargar: estado restaura lo escuchado.
      const recargado = (await llamar({ op: 'estado' })).body.attempt as { questions: Pregunta[] };
      expect(recargado.questions.find((q) => q.slot === primera.slot)!.plays).toBe(2);

      // En escucha acierta 6 de 8.
      for (const [i, q] of escuchas.entries()) {
        expect(await responder(q, i < 6)).toEqual({ status: 200, body: { ok: true } });
      }

      const texto = 'My favourite toy is a red ball. I play with it every day.';
      for (const q of await pasarA(ana.token, intento.id, 'write')) {
        expect(q.options).toEqual([]);
        expect(
          await llamar({ op: 'responder', attempt_id: intento.id, slot: q.slot, texto }),
        ).toEqual({ status: 200, body: { ok: true } });
      }
      // El texto queda guardado en el servidor y `estado` lo devuelve.
      const retomado = (await llamar({ op: 'estado' })).body.attempt as {
        questions: (Pregunta & { text: string | null })[];
      };
      expect(retomado.questions.map((q) => q.text)).toEqual([texto, texto]);

      // Habla: sube la primera toma, se pierde la respuesta, regraba una vez y la tercera se rechaza.
      const [habla1, habla2] = await pasarA(ana.token, intento.id, 'speak');
      expect([habla1!.takes, habla2!.takes]).toEqual([0, 0]);
      const pedirVoz = (slot: number, regrabar?: boolean) =>
        llamar({
          op: 'url_voz',
          attempt_id: intento.id,
          slot,
          ...(regrabar ? { regrabar } : {}),
        });
      const toma1 = await pedirVoz(habla1!.slot);
      expect(toma1).toMatchObject({ status: 200, body: { takes: 0 } });
      expect(toma1.body.url).toContain(
        `/storage/v1/object/upload/sign/examen-voz/${ana.id}/${intento.id}/${habla1!.slot}-1?token=`,
      );
      // Pedirla otra vez sin subir da la misma ruta: no gasta la regrabación.
      expect((await pedirVoz(habla1!.slot, true)).body.url).toContain(`/${habla1!.slot}-1?token=`);
      // El bucket solo acepta webm o mp4; la URL sirve una vez.
      expect((await subirVoz(toma1.body.url as string, 'x', 'text/plain')).ok).toBe(false);
      expect((await subirVoz(toma1.body.url as string, 'toma uno')).ok).toBe(true);
      const repetida = await subirVoz(toma1.body.url as string, 'otra');
      expect(repetida.ok).toBe(false);
      expect(await repetida.text()).toMatch(/Duplicate|already exists/);
      expect((await pedirVoz(habla1!.slot)).body).toEqual({ subida: true, takes: 1 });
      const toma2 = await pedirVoz(habla1!.slot, true);
      expect(toma2.body.url).toContain(`/${habla1!.slot}-2?token=`);
      expect((await subirVoz(toma2.body.url as string, 'toma dos', 'audio/mp4')).ok).toBe(true);
      expect(await pedirVoz(habla1!.slot, true)).toEqual({
        status: 400,
        body: { error: 'invalid', detalle: 'takes_used' },
      });
      const vozTardia = await pedirVoz(habla2!.slot);
      expect((await subirVoz(vozTardia.body.url as string, 'segunda tarea')).ok).toBe(true);
      const conVoz = (await llamar({ op: 'estado' })).body.attempt as { questions: Pregunta[] };
      expect(conVoz.questions.filter((q) => q.skill === 'speak').map((q) => q.takes)).toEqual([
        2, 1,
      ]);
      expect((await tomas(ana.id, intento.id)).sort()).toEqual(
        [`${habla1!.slot}-1`, `${habla1!.slot}-2`, `${habla2!.slot}-1`].sort(),
      );
      // La voz no se lee ni con la sesión de su dueña, y un slot ajeno al habla no graba.
      const leer = await fetch(
        `${url}/storage/v1/object/authenticated/examen-voz/${ana.id}/${intento.id}/${habla1!.slot}-1`,
        { headers: { apikey: anonKey!, authorization: `Bearer ${ana.token}` } },
      );
      expect(leer.ok).toBe(false);
      expect((await pedirVoz(1)).status).toBe(400);

      const enviado = await llamar({ op: 'enviar', attempt_id: intento.id });
      expect(enviado.status).toBe(200);
      // Lectura 100, escucha 75 (6 de 8), escritura y habla 80 (rúbrica del proveedor falso): total 84.
      expect(enviado.body.result).toEqual({
        attempt_id: intento.id,
        level: 'A1',
        passed: true,
        scores: { read: 100, write: 80, listen: 75, speak: 80, total: 84 },
      });
      // Calificada, la voz ya no está; y después de enviar no hay URL.
      expect(await tomas(ana.id, intento.id)).toEqual([]);
      expect((await pedirVoz(habla1!.slot)).body).toEqual({ error: 'invalid', detalle: 'cerrado' });
      // Después de enviar no se escucha.
      expect((await oir()).body).toEqual({ error: 'invalid', detalle: 'cerrado' });
      expect(enviado.body.level).toBe('A2');
      // Doble envío (otra pestaña): devuelve el mismo estado sin recalificar.
      expect((await llamar({ op: 'enviar', attempt_id: intento.id })).body.result).toEqual(
        enviado.body.result,
      );

      // Los eventos, como los baja la app: level_passed con id v5 de cuenta y nivel, válido para el esquema.
      const lectura = await api(
        '/rest/v1/progress_events?select=id,type,payload,occurred_at,content_version',
        { token: ana.token },
      );
      expect(lectura.ok).toBe(true);
      const filas = lectura.data as Record<string, unknown>[];
      expect(filas.map((f) => f.type).sort()).toEqual([
        'server.exam_attempt@1',
        'server.level_passed@1',
        'server.mock_passed@1',
      ]);
      const eventos = filas.map((f) =>
        ProgressEventSchema.parse({
          id: f.id,
          type: f.type,
          occurredAt: new Date(f.occurred_at as string).toISOString(),
          contentVersion: Number(f.content_version),
          payload: f.payload,
        }),
      );
      const nivel = eventos.find((e) => e.type === 'server.level_passed@1')!;
      expect(nivel.id).toBe(uuidV5(NAMESPACE, `${ana.id}:server.level_passed@1:A1`));
      expect(nivel.payload).toEqual({ level: 'A1', attempt_id: intento.id });
      expect(eventos.find((e) => e.type === 'server.exam_attempt@1')!.id).toBe(
        uuidV5(NAMESPACE, `${intento.id}:server.exam_attempt@1:1`),
      );

      const otraVez = await llamar({ op: 'empezar' });
      expect(otraVez.status).toBe(409);
      expect(otraVez.body.error).toBe('attempt_used');
      expect(Date.parse(otraVez.body.reopens_at as string)).toBeGreaterThan(Date.now());

      // Ninguna respuesta lleva la clave, ids de preguntas u opciones, ni la frase o la ruta de la escucha.
      // La ruta de la voz solo va dentro de la URL de `url_voz`.
      const todo = JSON.stringify(respuestas.map((r) => ({ ...(r as object), url: undefined })));
      expect(todo).not.toMatch(
        /correct|option_order|item_id|item_key|juguete-|lease|"answer":"|criteria|comment|grader|transcript|audio_path|voice|I live in Bogota|dogs at home/,
      );
    });

    it('simulacro: sin él el examen se niega; aprobado, abre el examen y no da nivel', async () => {
      const banco = await cargarYCalibrar();
      const eva = await cuenta({ interruptor: true });
      const cerrado = { status: 422, body: { error: 'not_eligible', detalle: 'sin_simulacro' } };
      expect(await examen(eva.token, { op: 'empezar' })).toEqual(cerrado);

      const modo = 'simulacro';
      const empezado = await examen(eva.token, { op: 'empezar', modo });
      expect(empezado.status).toBe(200);
      expect(empezado.body.mocks).toEqual({ used: 1, limit: 2, passed: false });
      const intento = empezado.body.attempt as { id: string; questions: Pregunta[] };
      // Con el simulacro abierto, el examen sigue pidiendo aprobarlo y no lo muestra como suyo.
      expect(await examen(eva.token, { op: 'empezar' })).toEqual(cerrado);
      expect((await examen(eva.token, { op: 'estado' })).body.attempt).toBeNull();

      const vistas: string[] = [];
      const acertar = async (preguntas: Pregunta[]) => {
        for (const q of preguntas) {
          vistas.push(q.question);
          const item = banco.items.find((i) => i.question === q.question)!;
          const r = await examen(eva.token, {
            op: 'responder',
            attempt_id: intento.id,
            slot: q.slot,
            opcion: q.options.indexOf(item.options!.find((o) => o.id === item.answer)!.text),
          });
          expect(r.status).toBe(200);
        }
      };
      await acertar(intento.questions);
      await acertar(await pasarA(eva.token, intento.id, 'listen', modo));
      for (const q of await pasarA(eva.token, intento.id, 'write', modo)) {
        vistas.push(q.question);
        const texto = 'My best friend is Ana. She is funny.';
        await examen(eva.token, { op: 'responder', attempt_id: intento.id, slot: q.slot, texto });
      }
      for (const q of await pasarA(eva.token, intento.id, 'speak', modo)) {
        vistas.push(q.question);
        const r = await examen(eva.token, { op: 'url_voz', attempt_id: intento.id, slot: q.slot });
        expect((await subirVoz(r.body.url as string, 'hola')).ok).toBe(true);
      }
      expect(vistas).toHaveLength(20);
      const kind = (question: string) =>
        (banco.items.find((i) => i.question === question) as { kind?: string }).kind;
      expect(new Set(vistas.map(kind))).toEqual(new Set(['simulacro']));

      const enviado = await examen(eva.token, { op: 'enviar', attempt_id: intento.id, modo });
      expect(enviado.status).toBe(200);
      expect(enviado.body).toMatchObject({
        level: 'A1',
        mocks: { used: 1, limit: 2, passed: true },
        result: { attempt_id: intento.id, passed: true, scores: { total: 90 } },
      });
      expect(await tomas(eva.id, intento.id)).toEqual([]);
      expect(await tiposDeEventos(eva.token)).toEqual([
        'server.exam_attempt@1',
        'server.mock_passed@1',
      ]);
      // El mismo día: el examen empieza.
      const abierto = await examen(eva.token, { op: 'empezar' });
      expect(abierto.status).toBe(200);
      const { questions } = abierto.body.attempt as { questions: Pregunta[] };
      expect(new Set(questions.map((q) => kind(q.question)))).toEqual(new Set(['examen']));
    });

    it('dos simulacros a la vez con reserva para uno: el otro da quota y no cuenta', async () => {
      await cargarYCalibrar();
      const personas = await Promise.all([
        cuenta({ interruptor: true }),
        cuenta({ interruptor: true }),
      ]);
      const leer = async <T>(ruta: string) => (await api(ruta, { servicio: true })).data as T[];
      const [ajustes] = await leer<{ ai_reserve: number; ai_hold_neurons: number }>(
        '/rest/v1/exam_settings?select=ai_reserve,ai_hold_neurons',
      );
      const hoy = new Date().toISOString().slice(0, 10);
      const usos = await leer<{ held: number; used: number; settled_at: string | null }>(
        `/rest/v1/ai_usage?select=held,used,settled_at&day_utc=eq.${hoy}&use=in.(examen,calibrar)`,
      );
      const gastado = usos.reduce(
        (n, u) => n + (u.settled_at === null ? Math.max(u.held, u.used) : u.used),
        0,
      );
      const reservar = async (ai_reserve: number) => {
        const r = await api('/rest/v1/exam_settings?singleton=is.true', {
          method: 'PATCH',
          servicio: true,
          body: JSON.stringify({ ai_reserve }),
        });
        expect(r.ok).toBe(true);
      };
      // Justo lo que pide un simulacro: lo suyo y lo que debe quedar para un examen.
      await reservar(gastado + 2 * ajustes!.ai_hold_neurons);
      try {
        const r = await Promise.all(
          personas.map((p) => examen(p.token, { op: 'empezar', modo: 'simulacro' })),
        );
        expect(r.map((x) => x.status).sort()).toEqual([200, 429]);
        const negado = r.findIndex((x) => x.status === 429);
        expect(r[negado]!.body).toEqual({ error: 'quota' });
        const estado = await examen(personas[negado]!.token, { op: 'estado', modo: 'simulacro' });
        expect(estado.body).toMatchObject({ can_start: true, mocks: { used: 0 } });
      } finally {
        await reservar(ajustes!.ai_reserve);
      }
    });

    it('con la IA fallando, el intento queda pendiente_ia y no deja empezar otro', async () => {
      await cargarYCalibrar();
      const bea = await cuenta({ interruptor: true });
      await aprobarSimulacro(bea.id);
      const intento = (await examen(bea.token, { op: 'empezar' })).body.attempt as {
        id: string;
        questions: Pregunta[];
      };
      const tarea = (await pasarA(bea.token, intento.id, 'write'))[0]!;
      expect(
        await examen(bea.token, {
          op: 'responder',
          attempt_id: intento.id,
          slot: tarea.slot,
          texto: 'Hello [[falla-ia]]',
        }),
      ).toMatchObject({ status: 200 });
      await pasarA(bea.token, intento.id, 'speak');
      const enviado = await examen(bea.token, { op: 'enviar', attempt_id: intento.id });
      expect(enviado.status).toBe(200);
      expect(enviado.body.result).toBeNull();
      expect(enviado.body.attempt).toMatchObject({ id: intento.id, status: 'pendiente_ia' });
      expect(await examen(bea.token, { op: 'empezar' })).toMatchObject({
        status: 409,
        body: { error: 'attempt_open' },
      });
    });

    it('habla: silencio vale 0; una falla de Whisper deja pendiente y conserva el audio', async () => {
      await cargarYCalibrar();
      const cata = await cuenta({ interruptor: true });
      await aprobarSimulacro(cata.id);
      const intento = (await examen(cata.token, { op: 'empezar' })).body.attempt as {
        id: string;
        questions: Pregunta[];
      };
      const [uno, dos] = await pasarA(cata.token, intento.id, 'speak');
      for (const [q, audio] of [
        [uno!, 'webm [[vacio]]'],
        [dos!, 'webm [[falla-ia]]'],
      ] as const) {
        const r = await examen(cata.token, { op: 'url_voz', attempt_id: intento.id, slot: q.slot });
        expect((await subirVoz(r.body.url as string, audio)).ok).toBe(true);
      }
      const enviado = await examen(cata.token, { op: 'enviar', attempt_id: intento.id });
      expect(enviado.body.attempt).toMatchObject({ id: intento.id, status: 'pendiente_ia' });
      // La primera ya tiene nota (0) y su audio se borró; la segunda espera con el suyo.
      expect(await tomas(cata.id, intento.id)).toEqual([`${dos!.slot}-1`]);
    });

    it('limpiar corre sin sesión y borra la voz de una cuenta borrada', async () => {
      await cargarYCalibrar();
      const dora = await cuenta({ interruptor: true });
      await aprobarSimulacro(dora.id);
      const intento = (await examen(dora.token, { op: 'empezar' })).body.attempt as {
        id: string;
        questions: Pregunta[];
      };
      const tarea = (await pasarA(dora.token, intento.id, 'speak'))[0]!;
      const r = await examen(dora.token, {
        op: 'url_voz',
        attempt_id: intento.id,
        slot: tarea.slot,
      });
      expect((await subirVoz(r.body.url as string, 'hola')).ok).toBe(true);
      // Reciente y con cuenta: la limpieza no la toca.
      expect(await examen(null, { op: 'limpiar' })).toMatchObject({
        status: 200,
        body: { ok: true, fallidos: 0 },
      });
      expect(await tomas(dora.id, intento.id)).toEqual([`${tarea.slot}-1`]);
      const borrada = await api('/rest/v1/rpc/delete_my_account', {
        method: 'POST',
        token: dora.token,
        body: '{}',
      });
      expect(borrada.ok).toBe(true);
      const limpieza = await examen(null, { op: 'limpiar' });
      expect(limpieza.body).toEqual({
        ok: true,
        borrados: expect.any(Number) as number,
        fallidos: 0,
      });
      expect(limpieza.body.borrados).toBeGreaterThanOrEqual(1);
      expect(await tomas(dora.id, intento.id)).toEqual([]);
    });

    it('apelar: en revisión, y resuelta con marcas que aprueban corrige la nota y abre A2 una sola vez', async () => {
      const banco = await cargarYCalibrar();
      const fede = await cuenta({ interruptor: true });
      await aprobarSimulacro(fede.id);
      const intento = (await examen(fede.token, { op: 'empezar' })).body.attempt as {
        id: string;
        questions: Pregunta[];
      };
      const acertar = async (preguntas: Pregunta[]) => {
        for (const q of preguntas) {
          const item = banco.items.find((i) => i.question === q.question)!;
          const opcion = q.options.indexOf(item.options!.find((o) => o.id === item.answer)!.text);
          await examen(fede.token, {
            op: 'responder',
            attempt_id: intento.id,
            slot: q.slot,
            opcion,
          });
        }
      };
      await acertar(intento.questions);
      await acertar(await pasarA(fede.token, intento.id, 'listen'));
      // Una escritura sin respuesta (0) y la otra en 80; el habla, sin grabar.
      const [escrita, vacia] = await pasarA(fede.token, intento.id, 'write');
      const texto = 'My best friend is Ana. She is funny.';
      await examen(fede.token, {
        op: 'responder',
        attempt_id: intento.id,
        slot: escrita!.slot,
        texto,
      });
      await pasarA(fede.token, intento.id, 'speak');
      const enviado = await examen(fede.token, { op: 'enviar', attempt_id: intento.id });
      expect(enviado.body).toMatchObject({
        appeals: [],
        result: { passed: false, scores: { write: 40, speak: 0, total: 60 } },
      });

      const apelar = (habilidades: string[]) =>
        examen(fede.token, {
          op: 'apelar',
          attempt_id: intento.id,
          habilidades,
          razon: 'Creo que mi texto estaba bien',
        });
      const no = { status: 400, body: { error: 'invalid', detalle: 'no_apelable' } };
      expect(await apelar(['speak'])).toEqual(no);
      expect(await apelar(['read'])).toEqual(no);
      const enRevision = {
        attempt_id: intento.id,
        level: 'A1',
        skills: ['write'],
        status: 'en_revision',
        revision: 1,
      };
      expect((await apelar(['write'])).body.appeals).toEqual([enRevision]);
      expect((await apelar(['write', 'speak'])).body.appeals).toEqual([enRevision]);

      // Lo que hace el guion. `exam_appeal_resolve` está cerrada hasta para la clave de servicio, y con dos tareas en
      // blanco no alcanza para aprobar: las notas de la IA se suben aquí para llegar al caso de la nota aprobada.
      const cambiar = async (ruta: string, cuerpo: Record<string, unknown>) => {
        const r = await api(`/rest/v1/${ruta}`, {
          method: 'PATCH',
          servicio: true,
          body: JSON.stringify(cuerpo),
        });
        expect(r.ok).toBe(true);
      };
      const cerrada = await api('/rest/v1/rpc/exam_appeal_resolve', {
        method: 'POST',
        servicio: true,
        body: JSON.stringify({ p_attempt: intento.id, p_marks: [], p_reason: 'x' }),
      });
      expect(cerrada.ok).toBe(false);
      await cambiar(`exam_answers?attempt_id=eq.${intento.id}&skill=eq.speak`, { score: 70 });
      await cambiar(`exam_answers?attempt_id=eq.${intento.id}&slot=eq.${vacia!.slot}`, {
        score: 60,
      });
      await cambiar(`exam_appeals?attempt_id=eq.${intento.id}`, {
        status: 'resuelta',
        marks: { [escrita!.slot]: 's t n s s' },
        answer: 'Sí se entiende',
        resolved_at: new Date().toISOString(),
      });

      // Dos a la vez: se aplica una sola.
      await Promise.all([
        examen(fede.token, { op: 'estado' }),
        examen(fede.token, { op: 'estado', modo: 'simulacro' }),
      ]);
      const estado = await examen(fede.token, { op: 'estado' });
      const scores = { read: 100, write: 73, listen: 100, speak: 70, total: 86 };
      expect(estado.body).toMatchObject({ level: 'A2', result: { passed: true, scores } });
      expect(estado.body.appeals).toEqual([
        {
          ...enRevision,
          status: 'aplicada',
          revision: 2,
          answer: 'Sí se entiende',
          previous_scores: { read: 100, write: 40, listen: 100, speak: 0, total: 60 },
          scores,
          passed: true,
        },
      ]);
      expect(JSON.stringify(estado.body)).not.toMatch(/marks|s t n s s|appeals_ready|best friend/);
      expect(await tiposDeEventos(fede.token)).toEqual([
        'server.exam_attempt@1',
        'server.exam_attempt@1',
        'server.level_passed@1',
        'server.mock_passed@1',
      ]);
    });

    it('una sesión no llama a las funciones del examen por su cuenta', async () => {
      const ana = await cuenta({ interruptor: true });
      const empezar = await api('/rest/v1/rpc/exam_start', {
        method: 'POST',
        token: ana.token,
        body: JSON.stringify({ p_user: ana.id, p_mode: 'examen', p_grader: null }),
      });
      expect(empezar.ok).toBe(false);
      const claves = await api('/rest/v1/exam_item_keys?select=*', { token: ana.token });
      expect(claves.ok).toBe(false);
    });

    it('paridad: exam_level_from_events y currentLevel sobre levels-casos.json', async () => {
      const { casos } = JSON.parse(
        readFileSync(join(RAIZ, 'packages/domain/src/progress/levels-casos.json'), 'utf8'),
      ) as {
        casos: {
          nombre: string;
          epoca?: number;
          reinicio?: string | null;
          eventos: {
            id: string;
            level: string;
            status: string;
            data_epoch: number;
            occurred_at: string;
          }[];
          esperado: string;
        }[];
      };
      for (const c of casos) {
        const { ok, data } = await api('/rest/v1/rpc/exam_level_from_events', {
          method: 'POST',
          servicio: true,
          body: JSON.stringify({
            p_events: c.eventos,
            p_epoch: c.epoca ?? 1,
            p_reset_at: c.reinicio ?? null,
          }),
        });
        expect(ok, c.nombre).toBe(true);
        const resetMs = c.reinicio ? Date.parse(c.reinicio) : Number.NaN;
        const app = currentLevel(
          foldEvents(
            parseKnownEvents(
              c.eventos
                .filter((e) => e.data_epoch === (c.epoca ?? 1))
                .filter((e) => !(Date.parse(e.occurred_at) <= resetMs))
                .map((e) => ({
                  id: e.id,
                  type: 'server.level_passed@1',
                  occurredAt: e.occurred_at,
                  contentVersion: 0,
                  payload: { level: e.level },
                })),
            ),
            TEST_CONTEXT,
            {
              rejectedIds: new Set(
                c.eventos.filter((e) => e.status === 'rejected').map((e) => e.id),
              ),
            },
          ),
        );
        expect(data, c.nombre).toBe(c.esperado);
        expect(app, c.nombre).toBe(data);
      }
    });
  },
);
