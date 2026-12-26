import { LEVELS, type Level } from '@linguapop/content';
import {
  ExamError,
  type ExamAiSkill,
  type ExamAppeal,
  type ExamAttemptStatus,
  type ExamFailure,
  type ExamListen,
  type ExamMode,
  type ExamQuestion,
  type ExamRemote,
  type ExamScores,
  type ExamSection,
  type ExamSkill,
  type ExamStatus,
  type ExamVoiceClip,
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
  uploadVoice: () => Promise.reject(new ExamError('unavailable')),
  voiceSettled: () => Promise.resolve(),
  closeSection: () => Promise.reject(new ExamError('unavailable')),
  startSection: () => Promise.reject(new ExamError('unavailable')),
  submit: () => Promise.reject(new ExamError('unavailable')),
  appeal: () => Promise.reject(new ExamError('unavailable')),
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
    case 429:
      reason = body.error === 'quota' ? 'quota' : 'unavailable';
      break;
    default:
      reason = 'unavailable';
  }
  return new ExamError(reason, { reopensAt, detail });
}

type Raw = Record<string, unknown>;
/** El modo solo se manda en el simulacro: el examen pide igual que siempre, también a una función anterior. */
const inMode = (mode: ExamMode | undefined) => (mode === 'simulacro' ? { modo: mode } : {});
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
    ...(q.skill === 'speak' ? { takes: int(q.takes) ?? 0 } : {}),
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

/** Ruta firmada que devuelve `url_voz`: relativa al proyecto, del bucket de la voz. */
const VOICE_PATH = /^\/storage\/v1\/object\/upload\/sign\/examen-voz\/[^?#]+\?token=[^#\s]+$/;
/** Tope de una subida (una grabación pesa unos 240 kB): pasado ese tiempo se ofrece reintentar. */
export const UPLOAD_TIMEOUT_MS = 45_000;

/** ¿Rechazó Storage la subida porque el archivo ya estaba? (según la versión: 409, o 400 con `statusCode: "409"`) */
async function alreadyUploaded(res: Response): Promise<boolean> {
  if (res.status === 409) return true;
  if (res.status !== 400) return false;
  const body = obj(await res.json().catch(() => null));
  return body?.error === 'Duplicate' || String(body?.statusCode) === '409';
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

/** La sección actual; `null` si no viene o no tiene la forma esperada (la pantalla no ofrece seguir sin ella). */
function parseSection(raw: unknown): ExamSection | null {
  const s = obj(raw);
  const remainingS = int(s?.remaining_s);
  if (!s || !isSkill(s.skill) || typeof s.open !== 'boolean' || remainingS === null) return null;
  const next = obj(s.next);
  const seconds = int(next?.seconds);
  if (next && (!isSkill(next.skill) || seconds === null)) return null;
  return {
    skill: s.skill,
    open: s.open,
    remainingS: Math.max(0, remainingS),
    next: next ? { skill: next.skill as ExamSkill, seconds: Math.max(0, seconds!) } : null,
  };
}

const isAiSkill = (x: unknown): x is ExamAiSkill => x === 'write' || x === 'speak';

/** Una apelación; `null` si no tiene la forma esperada. */
function parseAppeal(raw: unknown): ExamAppeal | null {
  const a = obj(raw);
  const revision = int(a?.revision);
  if (!a || typeof a.attempt_id !== 'string' || !isLevel(a.level) || revision === null) return null;
  const appeal = {
    attemptId: a.attempt_id,
    level: a.level,
    skills: (Array.isArray(a.skills) ? a.skills : []).filter(isAiSkill),
    revision,
  };
  if (a.status !== 'aplicada') return { ...appeal, outcome: null };
  const previous = parseScores(a.previous_scores);
  const scores = parseScores(a.scores);
  if (!previous || !scores) return null;
  return {
    ...appeal,
    outcome: { reason: str(a.answer) ?? '', previous, scores, passed: a.passed === true },
  };
}

/** El estado que devuelve la función, ya validado; falla con `unavailable` si no tiene la forma esperada. */
export function parseStatus(data: unknown): ExamStatus {
  const d = obj(data);
  if (!d || !isLevel(d.level)) throw new ExamError('unavailable');
  const a = obj(d.attempt);
  const r = obj(d.result);
  const n = obj(d.annulled);
  const m = obj(d.mocks);
  const used = int(m?.used);
  const limit = int(m?.limit);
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
          section: parseSection(a.section),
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
    annulled:
      n && typeof n.attempt_id === 'string' && isLevel(n.level)
        ? { attemptId: n.attempt_id, level: n.level }
        : null,
    mocks: m && used !== null && limit !== null ? { used, limit, passed: m.passed === true } : null,
    appeals: Array.isArray(d.appeals)
      ? d.appeals.map(parseAppeal).filter((a): a is ExamAppeal => a !== null)
      : null,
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
  {
    fetch: send = (url, init) => fetch(url, init),
    uploadTimeoutMs = UPLOAD_TIMEOUT_MS,
  }: {
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
    uploadTimeoutMs?: number;
  } = {},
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

  /** Sube el audio con la URL firmada: cuerpo crudo y tipo sin `codecs`, que el bucket no acepta. */
  async function put(path: string, clip: ExamVoiceClip, signal: AbortSignal): Promise<void> {
    let res: Response;
    try {
      const body = await clip.arrayBuffer();
      signal.throwIfAborted();
      res = await send(`${supabaseUrl.replace(/\/+$/, '')}${path}`, {
        method: 'PUT',
        headers: { 'content-type': clip.type.split(';')[0]!.trim() },
        body,
        signal,
      });
    } catch {
      throw new ExamError('network');
    }
    // Ya estaba: una subida anterior llegó y se perdió la respuesta.
    if (!res.ok && !(await alreadyUploaded(res))) throw new ExamError('unavailable');
  }

  /** Subidas de voz en curso, de cualquier pantalla. */
  const uploading = new Set<Promise<unknown>>();

  async function upload(
    attemptId: string,
    slot: number,
    clip: ExamVoiceClip,
    rerecord: boolean,
    signal: AbortSignal,
  ): Promise<{ takes: number }> {
    let data: Raw | null;
    try {
      data = obj(
        await call({
          op: 'url_voz',
          attempt_id: attemptId,
          slot,
          ...(rerecord ? { regrabar: true } : {}),
        }),
      );
    } catch (e) {
      // Las dos ya están: la regrabación había llegado y se perdió la respuesta.
      if (e instanceof ExamError && e.detail === 'takes_used') return { takes: 2 };
      throw e;
    }
    const takes = int(data?.takes);
    if (takes === null) throw new ExamError('unavailable');
    if (data?.subida === true) return { takes };
    const path = str(data?.url);
    if (!path || !VOICE_PATH.test(path)) throw new ExamError('unavailable');
    await put(path, clip, signal);
    return { takes: takes + 1 };
  }

  return {
    available: () => true,
    status: async (mode) => parseStatus(await call({ op: 'estado', ...inMode(mode) })),
    start: async (mode) => parseStatus(await call({ op: 'empezar', ...inMode(mode) })),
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
    async uploadVoice(attemptId, slot, clip, rerecord) {
      // El tope cubre todo, también pedir la URL: pasado, nada de esta subida se envía ya.
      const controller = new AbortController();
      const { signal } = controller;
      const late = new Promise<never>((_ok, fail) =>
        signal.addEventListener('abort', () => fail(new ExamError('network'))),
      );
      const timer = setTimeout(() => controller.abort(), uploadTimeoutMs);
      const job = Promise.race([upload(attemptId, slot, clip, rerecord, signal), late]);
      uploading.add(job);
      try {
        return await job;
      } finally {
        clearTimeout(timer);
        uploading.delete(job);
      }
    },
    async voiceSettled() {
      // Cada subida tiene tope, así que esto termina.
      while (uploading.size > 0) await Promise.allSettled(uploading);
    },
    closeSection: async (attemptId, skill, mode) =>
      parseStatus(
        await call({
          op: 'seccion',
          attempt_id: attemptId,
          habilidad: skill,
          paso: 'cerrar',
          ...inMode(mode),
        }),
      ),
    startSection: async (attemptId, skill, mode) =>
      parseStatus(
        await call({
          op: 'seccion',
          attempt_id: attemptId,
          habilidad: skill,
          paso: 'empezar',
          ...inMode(mode),
        }),
      ),
    submit: async (attemptId, mode) =>
      parseStatus(await call({ op: 'enviar', attempt_id: attemptId, ...inMode(mode) })),
    appeal: async (attemptId, skills, reason) =>
      parseStatus(
        await call({ op: 'apelar', attempt_id: attemptId, habilidades: skills, razon: reason }),
      ),
  };
}
