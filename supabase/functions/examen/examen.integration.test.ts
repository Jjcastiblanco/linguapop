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
};

describe.skipIf(!url || !anonKey || !serviceKey)(
  'examen de lectura, escucha y escritura contra Supabase local',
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
     * --audio-juguete`) y calibra la escritura A1 con el proveedor falso, como `pnpm examen:calibrar`.
     */
    async function cargarYCalibrar() {
      const publicador = await cuenta({ publicador: true });
      const banco = leerBanco(JUGUETE) as Banco;
      const carga = await cargarBanco({
        api: createApi({ url, anonKey, token: publicador.token }),
        banco,
        sintetizar: sintetizarJuguete(),
      });
      expect(carga.nuevas + carga.sin_cambios).toBe(54);

      const corrida = crypto.randomUUID();
      for (let indice = 1; indice <= 10; indice++) {
        const propuesta = await examen(publicador.token, {
          op: 'calibrar',
          paso: 'proponer',
          nivel: 'A1',
          habilidad: 'write',
          indice,
        });
        expect(propuesta.status).toBe(200);
        expect(propuesta.body.tarea_id).toMatch(/^juguete-a1-write-/);
        // Lista de chequeo de Jhon: tema sí, todos los datos, sin español, frases completas, se entiende (85).
        const calificada = await examen(publicador.token, {
          op: 'calibrar',
          paso: 'calificar',
          corrida,
          nivel: 'A1',
          habilidad: 'write',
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
        habilidad: 'write',
      });
      expect(cierre.body).toMatchObject({
        aciertos: 10,
        total: 10,
        calibrado: true,
        vigente: true,
      });
      return banco;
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

    it('calibra, lee, escucha y escribe, envía y queda calificado; el segundo empezar da attempt_used', async () => {
      const banco = await cargarYCalibrar();

      const ana = await cuenta({ interruptor: true });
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
      ]);

      const empezado = await llamar({ op: 'empezar' });
      expect(empezado.status).toBe(200);
      const intento = empezado.body.attempt as {
        id: string;
        status: string;
        questions: Pregunta[];
      };
      expect(intento.status).toBe('abierto');
      expect(intento.questions).toHaveLength(18);
      const escuchas = intento.questions.filter((q) => q.skill === 'listen');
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

      // La prueba conoce la clave del juguete; la función no la manda nunca. En escucha acierta 6 de 8.
      for (const q of intento.questions) {
        if (q.skill === 'write') {
          expect(q.options).toEqual([]);
          const r = await llamar({
            op: 'responder',
            attempt_id: intento.id,
            slot: q.slot,
            texto: 'My favourite toy is a red ball. I play with it every day.',
          });
          expect(r).toMatchObject({ status: 200, body: { ok: true } });
          continue;
        }
        const item = banco.items.find((i) => i.question === q.question)!;
        const acertar = q.skill !== 'listen' || escuchas.indexOf(q) < 6;
        const elegida = item.options!.find((o) =>
          acertar ? o.id === item.answer : o.id !== item.answer,
        )!.text;
        const r = await llamar({
          op: 'responder',
          attempt_id: intento.id,
          slot: q.slot,
          opcion: q.options.indexOf(elegida),
        });
        expect(r).toMatchObject({ status: 200, body: { ok: true } });
      }
      // El texto queda guardado en el servidor y `estado` lo devuelve.
      const retomado = (await llamar({ op: 'estado' })).body.attempt as {
        questions: (Pregunta & { text: string | null })[];
      };
      expect(retomado.questions.filter((q) => q.skill === 'write').map((q) => q.text)).toEqual([
        'My favourite toy is a red ball. I play with it every day.',
        'My favourite toy is a red ball. I play with it every day.',
      ]);

      const enviado = await llamar({ op: 'enviar', attempt_id: intento.id });
      expect(enviado.status).toBe(200);
      // Lectura 100, escucha 75 (6 de 8) y escritura 80 (rúbrica del proveedor falso): total 85.
      expect(enviado.body.result).toEqual({
        attempt_id: intento.id,
        level: 'A1',
        passed: true,
        scores: { read: 100, write: 80, listen: 75, speak: null, total: 85 },
      });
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
      const todo = JSON.stringify(respuestas);
      expect(todo).not.toMatch(
        /correct|option_order|item_id|item_key|juguete-|lease|"answer":"|criteria|comment|grader|transcript|audio_path|dogs at home/,
      );
    });

    it('con la IA fallando, el intento queda pendiente_ia y no deja empezar otro', async () => {
      await cargarYCalibrar();
      const bea = await cuenta({ interruptor: true });
      const intento = (await examen(bea.token, { op: 'empezar' })).body.attempt as {
        id: string;
        questions: Pregunta[];
      };
      const tarea = intento.questions.find((q) => q.skill === 'write')!;
      expect(
        await examen(bea.token, {
          op: 'responder',
          attempt_id: intento.id,
          slot: tarea.slot,
          texto: 'Hello [[falla-ia]]',
        }),
      ).toMatchObject({ status: 200 });
      const enviado = await examen(bea.token, { op: 'enviar', attempt_id: intento.id });
      expect(enviado.status).toBe(200);
      expect(enviado.body.result).toBeNull();
      expect(enviado.body.attempt).toMatchObject({ id: intento.id, status: 'pendiente_ia' });
      expect(await examen(bea.token, { op: 'empezar' })).toMatchObject({
        status: 409,
        body: { error: 'attempt_open' },
      });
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
