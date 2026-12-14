import { LEVELS, type Level } from '@linguapop/content';
import {
  ExamError,
  type ExamAttemptStatus,
  type ExamFailure,
  type ExamListen,
  type ExamQuestion,
  type ExamRemote,
  type ExamScores,
  type ExamSkill,
  type ExamStatus,
} from '@linguapop/domain';

type InvokeError = { name?: string; context?: unknown };

/** Lo que el adaptador usa de supabase-js; las pruebas lo reemplazan por uno falso. */
export type ExamFunctionsClientLike = {
  functions: {
    invoke(
      name: 'examen',
      options: { body: Record<string, unknown> },
    ): PromiseLike<{ data: unknown; error: InvokeError | null }>;
  };
};

/** Sin servidor configurado no hay examen. */
export const unavailableExam: ExamRemote = {
  available: () => false,
  status: () => Promise.reject(new ExamError('unavailable')),
  start: () => Promise.reject(new ExamError('unavailable')),
  answer: () => Promise.reject(new ExamError('unavailable')),
  answerText: () => Promise.reject(new ExamError('unavailable')),
  listen: () => Promise.reject(new ExamError('unavailable')),
  submit: () => Promise.reject(new ExamError('unavailable')),
};

/** Traduce el error de `functions.invoke` (cuerpo `{ error, detalle?, reopens_at? }`) a un `ExamError`. */
export async function failureFrom(error: InvokeError): Promise<ExamError> {
  if (error.name === 'FunctionsFetchError') return new ExamError('network');
  const res = error.context as Partial<Pick<Response, 'status' | 'json'>> | undefined;
  if (error.name !== 'FunctionsHttpError' || typeof res?.status !== 'number') {
    return new ExamError('unavailable');
  }
  const body = ((await Promise.resolve()
    .then(() => res.json?.())
    .catch(() => null)) ?? {}) as { error?: unknown; detalle?: unknown; reopens_at?: unknown };
  const detail = typeof body.detalle === 'string' ? body.detalle : null;
  const reopensAt = typeof body.reopens_at === 'string' ? body.reopens_at : null;
  let reason: ExamFailure;
  switch (res.status) {
    case 401:
      reason = 'signed-out';
      break;
    case 403:
      reason =
        body.error === 'flag_off'
          ? 'flag-off'
          : body.error === 'forbidden'
            ? 'forbidden'
            : 'unavailable';
      break;
    case 409:
      reason =
        body.error === 'attempt_used'
          ? 'attempt-used'
          : body.error === 'attempt_open'
            ? 'attempt-open'
            : 'unavailable';
      break;
    case 422:
      reason = 'not-eligible';
      break;
    case 400:
      reason = 'invalid';
      break;
    default:
      reason = 'unavailable';
  }
  return new ExamError(reason, { reopensAt, detail });
}

type Raw = Record<string, unknown>;
const SKILLS: readonly ExamSkill[] = ['read', 'write', 'listen', 'speak'];
const STATUSES: readonly ExamAttemptStatus[] = [
  'abierto',
  'enviado',
  'vencido',
  'calificando',
  'calificado',
  'pendiente_ia',
];
const isLevel = (x: unknown): x is Level => (LEVELS as readonly unknown[]).includes(x);
const isSkill = (x: unknown): x is ExamSkill => SKILLS.includes(x as ExamSkill);
const int = (x: unknown): number | null =>
  typeof x === 'number' && Number.isInteger(x) ? x : null;
const str = (x: unknown): string | null => (typeof x === 'string' ? x : null);
const obj = (x: unknown): Raw | null =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Raw) : null;

function parseQuestion(raw: unknown): ExamQuestion | null {
  const q = obj(raw);
  const slot = int(q?.slot);
  const question = str(q?.question);
  if (!q || slot === null || !isSkill(q.skill) || question === null || !Array.isArray(q.options)) {
    return null;
  }
  return {
    slot,
    skill: q.skill,
    passage: str(q.passage),
    question,
    options: q.options.map((o) => str(o) ?? ''),
    answer: int(q.answer),
    text: str(q.text),
    ...(q.skill === 'listen' ? { plays: int(q.plays) ?? 0 } : {}),
  };
}

/** Ruta firmada que devuelve `escuchar`: relativa al proyecto, del bucket del examen. */
const SIGNED_PATH = /^\/storage\/v1\/object\/sign\/examen-audio\/[^?#]+\?token=[^#\s]+$/;

/** La respuesta de `escuchar` con la URL completa (dirección de Supabase de la app + ruta firmada). */
export function parseListen(data: unknown, supabaseUrl: string): ExamListen {
  const d = obj(data);
  const path = str(d?.url);
  const plays = int(d?.plays);
  if (!path || !SIGNED_PATH.test(path) || plays === null) throw new ExamError('unavailable');
  return { url: `${supabaseUrl.replace(/\/+$/, '')}${path}`, plays };
}

function parseScores(raw: unknown): ExamScores | null {
  const s = obj(raw);
  const total = int(s?.total);
  if (!s || total === null) return null;
  return {
    read: int(s.read),
    write: int(s.write),
    listen: int(s.listen),
    speak: int(s.speak),
    total,
  };
}

/** El estado que devuelve la función, ya validado; falla con `unavailable` si no tiene la forma esperada. */
export function parseStatus(data: unknown): ExamStatus {
  const d = obj(data);
  if (!d || !isLevel(d.level)) throw new ExamError('unavailable');
  const a = obj(d.attempt);
  const r = obj(d.result);
  const blocked = d.blocked;
  const attempt =
    a &&
    typeof a.id === 'string' &&
    STATUSES.includes(a.status as ExamAttemptStatus) &&
    isLevel(a.level)
      ? {
          id: a.id,
          status: a.status as ExamAttemptStatus,
          level: a.level,
          questions: (Array.isArray(a.questions) ? a.questions : [])
            .map(parseQuestion)
            .filter((q): q is ExamQuestion => q !== null),
        }
      : null;
  const result =
    r && typeof r.attempt_id === 'string' && isLevel(r.level)
      ? {
          attemptId: r.attempt_id,
          level: r.level,
          passed: r.passed === true,
          scores: parseScores(r.scores),
        }
      : null;
  return {
    level: d.level,
    canStart: d.can_start === true,
    blocked:
      blocked === 'not_eligible' || blocked === 'attempt_open' || blocked === 'attempt_used'
        ? blocked
        : null,
    detail: str(d.detalle),
    reopensAt: str(d.reopens_at),
    attempt,
    result,
    sections: (Array.isArray(d.sections) ? d.sections : []).flatMap((raw) => {
      const s = obj(raw);
      const count = int(s?.count);
      const minutes = int(s?.minutes);
      return s && isSkill(s.skill) && count !== null && minutes !== null
        ? [{ skill: s.skill, count, minutes }]
        : [];
    }),
  };
}

/**
 * El examen de nivel por la función `examen` de Supabase (AD-38). `functions.invoke` manda el JWT de la sesión;
 * sin sesión manda solo la clave anónima y la función responde 401. `supabaseUrl` es la dirección del proyecto que
 * usa la app: la función devuelve la URL firmada del audio relativa a ella (en local, el host que ve la función
 * es interno).
 */
export function createSupabaseExam(
  client: ExamFunctionsClientLike,
  supabaseUrl: string,
): ExamRemote {
  async function call(body: Record<string, unknown>): Promise<unknown> {
    let result: { data: unknown; error: InvokeError | null };
    try {
      result = await client.functions.invoke('examen', { body });
    } catch {
      throw new ExamError('network');
    }
    if (result.error) throw await failureFrom(result.error);
    return result.data;
  }
  return {
    available: () => true,
    status: async () => parseStatus(await call({ op: 'estado' })),
    start: async () => parseStatus(await call({ op: 'empezar' })),
    async answer(attemptId, slot, choice) {
      await call({ op: 'responder', attempt_id: attemptId, slot, opcion: choice });
    },
    async answerText(attemptId, slot, text) {
      await call({ op: 'responder', attempt_id: attemptId, slot, texto: text });
    },
    listen: async (attemptId, slot, retry = false) =>
      parseListen(
        await call({
          op: 'escuchar',
          attempt_id: attemptId,
          slot,
          ...(retry ? { reintento: true } : {}),
        }),
        supabaseUrl,
      ),
    submit: async (attemptId) => parseStatus(await call({ op: 'enviar', attempt_id: attemptId })),
  };
}
