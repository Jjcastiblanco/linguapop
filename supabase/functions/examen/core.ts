// Lógica de la función `examen` (épica examen de nivel, historia 2; AD-38, AD-39, AD-41, AD-42), sin Deno ni
// Supabase: la base llega inyectada y las pruebas corren con Vitest. Las transiciones del intento las hacen las
// funciones SQL `exam_*` bajo el candado de la persona; aquí se valida la entrada, se comprueba el interruptor,
// se califica con la regla de `_shared` y se arma la respuesta. Ninguna respuesta lleva la clave ni ids de
// preguntas u opciones: el estado se copia campo por campo.
import {
  SKILLS,
  computeScores,
  isPassed,
  type Counts,
  type Scores,
  type Skill,
} from '../_shared/regla.ts';

/** Cuerpo máximo de la petición. */
export const MAX_BODY_BYTES = 2048;

export const FLAG_KEY = 'curriculo_nuevo';

export const OPERATIONS = ['estado', 'empezar', 'responder', 'enviar'] as const;
export type Operation = (typeof OPERATIONS)[number];

type Row = Record<string, unknown>;

/** Las funciones SQL que usa la función, con `service_role`. Fallan (rechazan) si la base no responde. */
export type ExamDb = {
  flagEnabled(userId: string): Promise<boolean>;
  status(userId: string): Promise<Row>;
  start(userId: string): Promise<Row>;
  answer(userId: string, attemptId: string, slot: number, choice: number): Promise<Row>;
  submit(userId: string, attemptId: string): Promise<Row>;
  claim(attemptId: string): Promise<Row>;
  finalize(attemptId: string, scores: Scores, passed: boolean, lease: string): Promise<Row>;
};

export type ExamDeps = {
  /** La persona de la sesión, o `null` sin sesión, con un JWT inválido, con el rol anónimo o anónima. */
  getUser(): Promise<{ id: string } | null>;
  db: ExamDb;
};

export type ExamResponse = { status: number; body: Record<string, unknown> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Input =
  | { op: 'estado' | 'empezar' }
  | { op: 'responder'; attemptId: string; slot: number; choice: number }
  | { op: 'enviar'; attemptId: string };

function validate(body: unknown): Input | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.modo !== undefined && b.modo !== 'examen') return null;
  const op = b.op;
  if (op === 'estado' || op === 'empezar') return { op };
  const attemptId = b.attempt_id;
  if (typeof attemptId !== 'string' || !UUID.test(attemptId)) return null;
  if (op === 'enviar') return { op, attemptId };
  if (op !== 'responder') return null;
  const { slot, opcion } = b;
  if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > 100) return null;
  if (typeof opcion !== 'number' || !Number.isInteger(opcion) || opcion < 0 || opcion > 9)
    return null;
  return { op, attemptId, slot, choice: opcion };
}

/** Error de la base `{ error, detalle?, reopens_at? }` → respuesta HTTP con el estilo de `nova`. */
function failure(row: Row): ExamResponse {
  const code = typeof row.error === 'string' ? row.error : 'unavailable';
  const status =
    code === 'flag_off'
      ? 403
      : code === 'attempt_open' || code === 'attempt_used'
        ? 409
        : code === 'not_eligible'
          ? 422
          : code === 'invalid'
            ? 400
            : code === 'quota'
              ? 429
              : 503;
  const body: Record<string, unknown> = { error: status === 503 ? 'unavailable' : code };
  if (typeof row.detalle === 'string') body.detalle = row.detalle;
  if (typeof row.reopens_at === 'string') body.reopens_at = row.reopens_at;
  return { status, body };
}

const str = (x: unknown): string | null => (typeof x === 'string' ? x : null);
const int = (x: unknown): number | null =>
  typeof x === 'number' && Number.isInteger(x) ? x : null;
const isSkill = (x: unknown): x is Skill => SKILLS.includes(x as Skill);

/** Cantidades por habilidad de los ajustes copiados al intento (`{ read: { count } … }`). */
export function countsFrom(settings: unknown): Counts {
  const s = (settings && typeof settings === 'object' ? settings : {}) as Record<string, unknown>;
  const count = (k: Skill) => {
    const v = s[k] && typeof s[k] === 'object' ? (s[k] as Row).count : 0;
    return int(v) ?? 0;
  };
  return {
    read: count('read'),
    write: count('write'),
    listen: count('listen'),
    speak: count('speak'),
  };
}

/** El estado como lo ve la persona: solo los campos conocidos, copiados uno a uno. */
export function publicStatus(row: Row): Record<string, unknown> {
  const attempt = row.attempt && typeof row.attempt === 'object' ? (row.attempt as Row) : null;
  const result = row.result && typeof row.result === 'object' ? (row.result as Row) : null;
  const questions = Array.isArray(attempt?.questions) ? (attempt.questions as Row[]) : [];
  const sections = Array.isArray(row.sections) ? (row.sections as Row[]) : [];
  const scores =
    result?.scores && typeof result.scores === 'object' ? (result.scores as Row) : null;
  return {
    level: str(row.level),
    can_start: row.can_start === true,
    blocked: str(row.blocked),
    detalle: str(row.detalle),
    reopens_at: str(row.reopens_at),
    attempt: attempt
      ? {
          id: str(attempt.id),
          status: str(attempt.status),
          level: str(attempt.level),
          started_at: str(attempt.started_at),
          questions: questions.map((q) => ({
            slot: int(q.slot),
            skill: isSkill(q.skill) ? q.skill : null,
            passage: str(q.passage),
            question: str(q.question),
            options: Array.isArray(q.options) ? q.options.map((o) => str(o) ?? '') : [],
            answer: int(q.answer),
          })),
        }
      : null,
    result: result
      ? {
          attempt_id: str(result.attempt_id),
          level: str(result.level),
          passed: result.passed === true,
          scores: scores
            ? {
                read: int(scores.read),
                write: int(scores.write),
                listen: int(scores.listen),
                speak: int(scores.speak),
                total: int(scores.total),
              }
            : null,
        }
      : null,
    sections: sections
      .filter((s) => isSkill(s.skill))
      .map((s) => ({ skill: s.skill, count: int(s.count), minutes: int(s.minutes) })),
  };
}

/**
 * Califica un intento enviado o vencido (o con el arriendo vencido): toma el arriendo, calcula la nota con la
 * regla de `_shared` sobre la nota de cada slot y la guarda con los eventos en una transacción. Si otro tiene el
 * arriendo, no hace nada.
 */
export async function grade(db: ExamDb, attemptId: string): Promise<'graded' | 'skipped'> {
  const claim = await db.claim(attemptId);
  const lease = str(claim.lease);
  if (!lease) return 'skipped';
  const counts = countsFrom(claim.settings);
  const slots = (Array.isArray(claim.answers) ? (claim.answers as Row[]) : [])
    .filter((a) => isSkill(a.skill))
    .map((a) => ({ skill: a.skill as Skill, score: int(a.score) }));
  const scores = computeScores(slots, counts);
  const result = await db.finalize(attemptId, scores, isPassed(scores, counts), lease);
  return result.ok === true ? 'graded' : 'skipped';
}

/** Califica lo pendiente de la persona y devuelve el estado ya al día. */
async function settledStatus(db: ExamDb, userId: string): Promise<Row> {
  let row = await db.status(userId);
  const pending = Array.isArray(row.pending)
    ? row.pending.filter((x) => typeof x === 'string')
    : [];
  if (pending.length > 0) {
    for (const id of pending) await grade(db, id);
    row = await db.status(userId);
  }
  return row;
}

/**
 * Una operación del examen. Orden: sesión (401), entrada (400), interruptor (403) y la operación. Toda pantalla
 * se arma con `estado`; `empezar` y `enviar` devuelven el estado nuevo, `responder` solo confirma.
 */
export async function handleExam(body: unknown, deps: ExamDeps): Promise<ExamResponse> {
  const user = await deps.getUser().catch(() => null);
  if (!user) return { status: 401, body: { error: 'unauthorized' } };

  const input = validate(body);
  if (!input) return { status: 400, body: { error: 'invalid' } };

  const { db } = deps;
  try {
    if (!(await db.flagEnabled(user.id))) return { status: 403, body: { error: 'flag_off' } };
    switch (input.op) {
      case 'estado':
        return { status: 200, body: publicStatus(await settledStatus(db, user.id)) };
      case 'empezar': {
        // Lo vencido de días anteriores se califica antes, así no bloquea el intento de hoy.
        await settledStatus(db, user.id);
        const started = await db.start(user.id);
        if (typeof started.error === 'string') return failure(started);
        return { status: 200, body: publicStatus(await db.status(user.id)) };
      }
      case 'responder': {
        const r = await db.answer(user.id, input.attemptId, input.slot, input.choice);
        if (typeof r.error === 'string') return failure(r);
        return { status: 200, body: { ok: true } };
      }
      case 'enviar': {
        const r = await db.submit(user.id, input.attemptId);
        if (typeof r.error === 'string') return failure(r);
        return { status: 200, body: publicStatus(await settledStatus(db, user.id)) };
      }
    }
  } catch {
    return { status: 503, body: { error: 'unavailable' } };
  }
}

/** CORS para la web (staging, producción, local) y el APK (origen de Capacitor). */
export const CORS_HEADERS: Readonly<Record<string, string>> = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-max-age': '86400',
};
