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
import { cargarBanco, leerBanco } from '../../../scripts/lib/banco.mjs';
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
  items: { question: string; options: { id: string; text: string }[]; answer: string }[];
};
type Pregunta = { slot: number; question: string; options: string[] };

describe.skipIf(!url || !anonKey || !serviceKey)('examen de lectura contra Supabase local', () => {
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
    return { ok: res.ok, status: res.status, data: texto ? (JSON.parse(texto) as unknown) : null };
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

  it('carga el juguete, aprueba A1 con 8 de 8 y el segundo empezar da attempt_used', async () => {
    // Un publicador carga el banco de juguete con su sesión, como `pnpm examen:cargar`.
    const publicador = await cuenta({ publicador: true });
    const banco = leerBanco(JUGUETE) as Banco;
    const carga = await cargarBanco({
      api: createApi({ url, anonKey, token: publicador.token }),
      banco,
    });
    expect(carga.nuevas + carga.sin_cambios).toBe(24);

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
    expect(estado.body.sections).toEqual([{ skill: 'read', count: 8, minutes: 20 }]);

    const empezado = await llamar({ op: 'empezar' });
    expect(empezado.status).toBe(200);
    const intento = empezado.body.attempt as { id: string; status: string; questions: Pregunta[] };
    expect(intento.status).toBe('abierto');
    expect(intento.questions).toHaveLength(8);

    // La prueba conoce la clave del juguete; la función no la manda nunca.
    for (const q of intento.questions) {
      const item = banco.items.find((i) => i.question === q.question)!;
      const correcta = item.options.find((o) => o.id === item.answer)!.text;
      const r = await llamar({
        op: 'responder',
        attempt_id: intento.id,
        slot: q.slot,
        opcion: q.options.indexOf(correcta),
      });
      expect(r).toMatchObject({ status: 200, body: { ok: true } });
    }

    const enviado = await llamar({ op: 'enviar', attempt_id: intento.id });
    expect(enviado.status).toBe(200);
    expect(enviado.body.result).toEqual({
      attempt_id: intento.id,
      level: 'A1',
      passed: true,
      scores: { read: 100, write: null, listen: null, speak: null, total: 100 },
    });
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

    // Ninguna respuesta lleva la clave ni ids de preguntas u opciones.
    const todo = JSON.stringify(respuestas);
    expect(todo).not.toMatch(/correct|option_order|item_id|item_key|juguete-|lease|"answer":"/);
  });

  it('una sesión no llama a las funciones del examen por su cuenta', async () => {
    const ana = await cuenta({ interruptor: true });
    const empezar = await api('/rest/v1/rpc/exam_start', {
      method: 'POST',
      token: ana.token,
      body: JSON.stringify({ p_user: ana.id, p_mode: 'examen' }),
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
            rejectedIds: new Set(c.eventos.filter((e) => e.status === 'rejected').map((e) => e.id)),
          },
        ),
      );
      expect(data, c.nombre).toBe(c.esperado);
      expect(app, c.nombre).toBe(data);
    }
  });
});
