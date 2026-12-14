// Lógica de la función `examen` (épica examen de nivel, historias 2, 3 y 5; AD-38, AD-39, AD-41..AD-43, AD-45), sin
// Deno ni Supabase: la base y la IA llegan inyectadas y las pruebas corren con Vitest. Las transiciones del
// intento las hacen las funciones SQL `exam_*` bajo el candado de la persona; aquí se valida la entrada, se
// comprueba el interruptor, se califica la escritura con la IA y la nota con la regla de `_shared`, y se arma la
// respuesta. Ninguna respuesta lleva la clave, ids de preguntas u opciones, la frase de la escucha, la ruta de su
// audio ni el detalle de la IA: el estado se copia campo por campo y `escuchar` solo devuelve la URL firmada.
import {
  CALIBRATION_SIZE,
  GRADE_MAX_TOKENS,
  MAX_ANSWER_CHARS,
  PROMPT_VERSION,
  PROPOSAL_REQUESTS,
  checklistScore,
  gradeWriting,
  proposeAnswer,
  proposalMessages,
  withinBand,
  writingMessages,
} from '../_shared/calificar.ts';
import { estimateInput, usageJson, type AiProvider, type Usage } from '../_shared/ia.ts';
import {
  SKILLS,
  computeScores,
  isPassed,
  type Counts,
  type Scores,
  type Skill,
} from '../_shared/regla.ts';

/** Cuerpo máximo que se lee; cada operación tiene su límite (`bodyLimit`). */
export const MAX_BODY_BYTES = 8192;

/** Límite del cuerpo por operación, en bytes: el texto de la escritura y la calibración piden más. */
export function bodyLimit(body: unknown): number {
  const op = body && typeof body === 'object' ? (body as Record<string, unknown>).op : undefined;
  return op === 'calibrar' ? 8192 : op === 'responder' ? 4096 : 2048;
}

export const FLAG_KEY = 'curriculo_nuevo';

export const OPERATIONS = [
  'estado',
  'empezar',
  'responder',
  'escuchar',
  'enviar',
  'calibrar',
] as const;
export type Operation = (typeof OPERATIONS)[number];

/**
 * Tope para empezar llamadas de calificación en una petición; lo que falte vuelve a `enviado`. Con la peor llamada
 * (20 s + reintento) queda por debajo del arriendo de 120 s (`exam_claim`) y de los 150 s de Edge Functions.
 */
export const GRADING_BUDGET_MS = 70_000;

/** Vida de la URL firmada del audio de una escucha, en segundos. */
export const LISTEN_URL_SECONDS = 180;

/** Nombre del objeto del audio de una escucha en `examen-audio`: hash opaco. */
const AUDIO_PATH = /^[0-9a-f]{64}\.mp3$/;

type Row = Record<string, unknown>;

/** La combinación con que se califica: modelo y versión del prompt por habilidad con IA. */
export type Grader = { write: { model: string; version: string } };

/** Las funciones SQL que usa la función, con `service_role`. Fallan (rechazan) si la base no responde. */
export type ExamDb = {
  flagEnabled(userId: string): Promise<boolean>;
  status(userId: string, grader: Grader | null): Promise<Row>;
  start(userId: string, grader: Grader | null): Promise<Row>;
  answer(userId: string, attemptId: string, slot: number, choice: number): Promise<Row>;
  answerText(userId: string, attemptId: string, slot: number, text: string): Promise<Row>;
  submit(userId: string, attemptId: string): Promise<Row>;
  /**
   * Cuenta una reproducción de un slot de escucha (`exam_listen`) y devuelve `{ path, plays }`, o
   * `{ error, detalle? }`. Con `retry`, dentro de los 30 s del último conteo devuelve la ruta sin contar.
   */
  listen(userId: string, attemptId: string, slot: number, retry: boolean): Promise<Row>;
  claim(attemptId: string): Promise<Row>;
  gradeAnswer(
    attemptId: string,
    slot: number,
    score: number,
    detail: Row | null,
    usage: Row | null,
    lease: string,
  ): Promise<Row>;
  release(attemptId: string, lease: string): Promise<Row>;
  markPendingAi(attemptId: string, lease: string, usage: Row | null): Promise<Row>;
  aiRoom(attemptId: string): Promise<boolean>;
  finalize(attemptId: string, scores: Scores, passed: boolean, lease: string): Promise<Row>;
  isPublisher(userId: string): Promise<boolean>;
  /** Tareas vigentes de escritura del examen de un nivel: `[{ id, question, passage? }]`. */
  aiTasks(level: string, skill: 'write'): Promise<Row[]>;
  calibrationRecord(row: {
    userId: string;
    run: string;
    level: string;
    skill: 'write';
    model: string;
    version: string;
    slot: number;
    itemKey: string;
    answer: string;
    marks: string;
    reference: number;
    aiScore: number;
    detail: Row;
  }): Promise<Row>;
  calibrationClose(userId: string, run: string): Promise<Row>;
  /** Aparta del fondo del examen para una llamada de calibración (`ai_hold`, uso `calibrar`). */
  aiHold(userId: string, estimate: Usage): Promise<{ ok: true; holdId: string } | { ok: false }>;
  aiSettle(userId: string, holdId: string, usage: Usage): Promise<void>;
};

/** El proveedor de IA del examen (`EXAM_MODEL`) y el nombre de su modelo; sin claves, `provider` es null. */
export type ExamAi = { provider: AiProvider | null; model: string };

/** El bucket privado del audio del examen, con el cliente de servicio. */
export type ExamAudio = {
  /**
   * URL firmada de lectura de `path` por `expiresIn` segundos, relativa al proyecto
   * (`/storage/v1/object/sign/…?token=…`); falla si no se pudo firmar.
   */
  sign(path: string, expiresIn: number): Promise<string>;
};

export type ExamDeps = {
  /** La persona de la sesión, o `null` sin sesión, con un JWT inválido, con el rol anónimo o anónima. */
  getUser(): Promise<{ id: string } | null>;
  db: ExamDb;
  ai: ExamAi;
  audio: ExamAudio;
  /** Reloj en ms (para las pruebas del tope de tiempo). */
  now?: () => number;
};

export type ExamResponse = { status: number; body: Record<string, unknown> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEVEL = /^(A1|A2|B1|B2|C1|C2)$/;
const MARKS = /^[sn] [tan] [sn] [sn] [smn]$/;
const ITEM_KEY = /^[a-z0-9][a-z0-9-]{0,79}$/;

type Calibrate =
  | { paso: 'proponer'; level: string; index: number }
  | {
      paso: 'calificar';
      run: string;
      level: string;
      index: number;
      itemKey: string;
      text: string;
      marks: string;
    }
  | { paso: 'cerrar'; run: string };

type Input =
  | { op: 'estado' | 'empezar' }
  | { op: 'responder'; attemptId: string; slot: number; choice: number }
  | { op: 'responder'; attemptId: string; slot: number; text: string }
  | { op: 'escuchar'; attemptId: string; slot: number; retry: boolean }
  | { op: 'enviar'; attemptId: string }
  | ({ op: 'calibrar' } & Calibrate);

const chars = (s: string) => [...s].length;
const isIndex = (x: unknown): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= CALIBRATION_SIZE;

function validateCalibrate(b: Record<string, unknown>): Input | null {
  // Solo escritura por ahora (la historia 6 agrega habla).
  if (b.habilidad !== 'write') return null;
  if (b.paso === 'cerrar') {
    return typeof b.corrida === 'string' && UUID.test(b.corrida)
      ? { op: 'calibrar', paso: 'cerrar', run: b.corrida }
      : null;
  }
  if (typeof b.nivel !== 'string' || !LEVEL.test(b.nivel) || !isIndex(b.indice)) return null;
  if (b.paso === 'proponer')
    return { op: 'calibrar', paso: 'proponer', level: b.nivel, index: b.indice };
  if (b.paso !== 'calificar') return null;
  const { corrida, tarea_id, texto, marcas } = b;
  if (typeof corrida !== 'string' || !UUID.test(corrida)) return null;
  if (typeof tarea_id !== 'string' || !ITEM_KEY.test(tarea_id)) return null;
  if (typeof texto !== 'string' || texto.trim() === '' || chars(texto) > MAX_ANSWER_CHARS)
    return null;
  if (typeof marcas !== 'string' || !MARKS.test(marcas)) return null;
  return {
    op: 'calibrar',
    paso: 'calificar',
    run: corrida,
    level: b.nivel,
    index: b.indice,
    itemKey: tarea_id,
    text: texto,
    marks: marcas,
  };
}

function validate(body: unknown): Input | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.modo !== undefined && b.modo !== 'examen') return null;
  const op = b.op;
  if (op === 'estado' || op === 'empezar') return { op };
  if (op === 'calibrar') return validateCalibrate(b);
  const attemptId = b.attempt_id;
  if (typeof attemptId !== 'string' || !UUID.test(attemptId)) return null;
  if (op === 'enviar') return { op, attemptId };
  if (op !== 'responder' && op !== 'escuchar') return null;
  const { slot, opcion, texto } = b;
  if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > 100) return null;
  if (op === 'escuchar') {
    const { reintento } = b;
    if (reintento !== undefined && typeof reintento !== 'boolean') return null;
    return { op, attemptId, slot, retry: reintento === true };
  }
  if (texto !== undefined) {
    if (opcion !== undefined || typeof texto !== 'string' || chars(texto) > MAX_ANSWER_CHARS)
      return null;
    return { op, attemptId, slot, text: texto };
  }
  if (typeof opcion !== 'number' || !Number.isInteger(opcion) || opcion < 0 || opcion > 9)
    return null;
  return { op, attemptId, slot, choice: opcion };
}

/** Error de la base `{ error, detalle?, reopens_at? }` → respuesta HTTP con el estilo de `nova`. */
function failure(row: Row): ExamResponse {
  const code = typeof row.error === 'string' ? row.error : 'unavailable';
  const status =
    code === 'flag_off' || code === 'forbidden'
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
  const body: Record<string, unknown> = {
    error: status === 503 && code !== 'ai_unavailable' ? 'unavailable' : code,
  };
  if (typeof row.detalle === 'string') body.detalle = row.detalle;
  if (typeof row.reopens_at === 'string') body.reopens_at = row.reopens_at;
  return { status, body };
}

const str = (x: unknown): string | null => (typeof x === 'string' ? x : null);
const int = (x: unknown): number | null =>
  typeof x === 'number' && Number.isInteger(x) ? x : null;
const isSkill = (x: unknown): x is Skill => SKILLS.includes(x as Skill);
const obj = (x: unknown): Row | null =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Row) : null;

/** Cantidades por habilidad de los ajustes copiados al intento (`{ read: { count } … }`). */
export function countsFrom(settings: unknown): Counts {
  const s = obj(settings) ?? {};
  const count = (k: Skill) => int(obj(s[k])?.count) ?? 0;
  return {
    read: count('read'),
    write: count('write'),
    listen: count('listen'),
    speak: count('speak'),
  };
}

/** La combinación actual: el modelo de `EXAM_MODEL` y la versión del prompt. Sin proveedor no hay. */
export function currentGrader(ai: ExamAi): Grader | null {
  return ai.provider ? { write: { model: ai.model, version: PROMPT_VERSION } } : null;
}

/** ¿Es `stored` (la del intento) la misma combinación que `current` para la escritura? */
export function sameGrader(stored: unknown, current: Grader | null): boolean {
  const w = obj(obj(stored)?.write);
  return (
    current !== null &&
    w !== null &&
    w.model === current.write.model &&
    w.version === current.write.version
  );
}

/** El estado como lo ve la persona: solo los campos conocidos, copiados uno a uno. */
export function publicStatus(row: Row): Record<string, unknown> {
  const attempt = obj(row.attempt);
  const result = obj(row.result);
  const questions = Array.isArray(attempt?.questions) ? (attempt.questions as Row[]) : [];
  const sections = Array.isArray(row.sections) ? (row.sections as Row[]) : [];
  const scores = obj(result?.scores);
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
            text: str(q.text),
            // Escucha: solo cuántas veces se oyó; la URL sale únicamente de `escuchar`.
            ...(q.skill === 'listen' ? { plays: int(q.plays) ?? 0 } : {}),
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

export type GradeOptions = { ai?: ExamAi; deadline?: number; now?: () => number };
export type GradeOutcome = 'graded' | 'skipped' | 'pending' | 'released';

const NO_AI: ExamAi = { provider: null, model: '' };

/**
 * Califica un intento enviado o vencido (o con el arriendo vencido, o `pendiente_ia` con el plazo cumplido): toma
 * el arriendo, califica con la IA cada escritura sin nota (una vez, cobrada al aparte), calcula la nota con la
 * regla de `_shared` y la guarda con los eventos. Una escritura vacía vale 0 sin llamar a la IA. Falla de la IA,
 * otra combinación que la del intento o el aparte agotado → `pendiente_ia` (AD-45); sin tiempo → vuelve a
 * `enviado`. Si otro tiene el arriendo, no hace nada.
 */
export async function grade(
  db: ExamDb,
  attemptId: string,
  options: GradeOptions = {},
): Promise<GradeOutcome> {
  const ai = options.ai ?? NO_AI;
  const now = options.now ?? Date.now;
  const deadline = options.deadline ?? Number.POSITIVE_INFINITY;

  const claim = await db.claim(attemptId);
  const lease = str(claim.lease);
  if (!lease) return 'skipped';
  const level = str(claim.level) ?? 'A1';
  const slots = (Array.isArray(claim.answers) ? (claim.answers as Row[]) : [])
    .filter((a) => isSkill(a.skill) && int(a.slot) !== null)
    .map((a) => ({
      slot: int(a.slot)!,
      skill: a.skill as Skill,
      score: int(a.score),
      text: str(a.text) ?? '',
      question: str(a.question) ?? '',
      passage: str(a.passage),
    }));

  const pending = async (usage: Usage | null): Promise<GradeOutcome> => {
    await db.markPendingAi(attemptId, lease, usage ? usageJson(usage) : null);
    return 'pending';
  };

  for (const s of slots) {
    if (s.skill !== 'write' || s.score !== null) continue;
    let score: number;
    let detail: Row;
    let usage: Row | null = null;
    if (s.text.trim() === '') {
      score = 0;
      detail = { empty: true };
    } else {
      if (!ai.provider || !sameGrader(claim.grader, currentGrader(ai))) return pending(null);
      if (now() >= deadline) {
        await db.release(attemptId, lease);
        return 'released';
      }
      if (!(await db.aiRoom(attemptId))) return pending(null);
      const r = await gradeWriting(ai.provider, ai.model, {
        level,
        task: s.question,
        text: s.text,
        passage: s.passage,
      });
      if (!r.ok) return pending(r.usage);
      score = r.score;
      detail = r.detail;
      usage = usageJson(r.usage);
    }
    const saved = await db.gradeAnswer(attemptId, s.slot, score, detail, usage, lease);
    if (saved.ok !== true) return 'skipped';
    s.score = score;
  }

  const counts = countsFrom(claim.settings);
  const scores = computeScores(slots, counts);
  const result = await db.finalize(attemptId, scores, isPassed(scores, counts), lease);
  return result.ok === true ? 'graded' : 'skipped';
}

/** Califica lo pendiente de la persona (con un tope de tiempo) y devuelve el estado ya al día. */
async function settledStatus(deps: ExamDeps, userId: string): Promise<Row> {
  const { db, ai } = deps;
  const grader = currentGrader(ai);
  const now = deps.now ?? Date.now;
  let row = await db.status(userId, grader);
  const pending = Array.isArray(row.pending)
    ? row.pending.filter((x) => typeof x === 'string')
    : [];
  if (pending.length > 0) {
    const deadline = now() + GRADING_BUDGET_MS;
    for (const id of pending) await grade(db, id, { ai, deadline, now });
    row = await db.status(userId, grader);
  }
  return row;
}

/** Lo más que puede costar una llamada de calibración (con el reintento de formato). */
function calibrationEstimate(messages: Parameters<typeof estimateInput>[0]): Usage {
  return {
    inputTokens: 2 * estimateInput(messages),
    outputTokens: 2 * GRADE_MAX_TOKENS,
    audioSeconds: 0,
  };
}

const AI_UNAVAILABLE: ExamResponse = { status: 503, body: { error: 'ai_unavailable' } };

/**
 * `calibrar` (AD-43), solo para publicadores, de a una respuesta por petición:
 * - `proponer`: la IA escribe la respuesta `indice` (1–10) para la tarea de escritura del banco que le toca.
 * - `calificar`: la IA califica una respuesta con la combinación actual; se guarda con la nota de la lista de
 *   chequeo (`marcas`) en la corrida.
 * - `cerrar`: con las 10 guardadas, la corrida queda como la vigente y dice si quedó calibrada.
 * Cada llamada a la IA se aparta y se cobra al fondo del examen (uso `calibrar`).
 */
async function calibrate(
  deps: ExamDeps,
  userId: string,
  input: { op: 'calibrar' } & Calibrate,
): Promise<ExamResponse> {
  const { db, ai } = deps;
  if (!(await db.isPublisher(userId))) return { status: 403, body: { error: 'forbidden' } };

  if (input.paso === 'cerrar') {
    const r = await db.calibrationClose(userId, input.run);
    if (typeof r.error === 'string') return failure(r);
    return {
      status: 200,
      body: {
        nivel: str(r.level),
        habilidad: str(r.skill),
        modelo: str(r.model),
        version: str(r.version),
        aciertos: int(r.matches),
        total: int(r.total),
        calibrado: r.calibrated === true,
        vigente: r.vigente === true,
      },
    };
  }

  const tasks = (await db.aiTasks(input.level, 'write')).filter(
    (t) => typeof t.id === 'string' && typeof t.question === 'string',
  );
  if (tasks.length === 0)
    return { status: 422, body: { error: 'not_eligible', detalle: 'sin_banco' } };
  if (!ai.provider) return AI_UNAVAILABLE;
  const provider = ai.provider;

  /** Aparta, llama y ajusta a lo real (aunque falle). */
  async function withHold<T extends { usage: Usage }>(
    estimate: Usage,
    work: () => Promise<T>,
  ): Promise<T | 'quota'> {
    const hold = await db.aiHold(userId, estimate);
    if (!hold.ok) return 'quota';
    const r = await work();
    await db.aiSettle(userId, hold.holdId, r.usage).catch(() => undefined);
    return r;
  }

  if (input.paso === 'proponer') {
    const task = tasks[(input.index - 1) % tasks.length]!;
    const request = PROPOSAL_REQUESTS[input.index - 1]!;
    const question = task.question as string;
    const passage = str(task.passage);
    const r = await withHold(
      calibrationEstimate(proposalMessages(input.level, question, request, passage)),
      () => proposeAnswer(provider, { level: input.level, task: question, request, passage }),
    );
    if (r === 'quota') return { status: 429, body: { error: 'quota' } };
    if (!r.ok) return AI_UNAVAILABLE;
    return {
      status: 200,
      body: {
        indice: input.index,
        tarea_id: task.id,
        tarea: question,
        pedido: request,
        texto: r.text,
      },
    };
  }

  const task = tasks.find((t) => t.id === input.itemKey);
  if (!task) return { status: 400, body: { error: 'invalid', detalle: 'tarea' } };
  const reference = checklistScore(input.marks)!;
  const question = task.question as string;
  const passage = str(task.passage);
  const r = await withHold(
    calibrationEstimate(writingMessages(input.level, question, input.text, passage)),
    () =>
      gradeWriting(provider, ai.model, {
        level: input.level,
        task: question,
        text: input.text,
        passage,
      }),
  );
  if (r === 'quota') return { status: 429, body: { error: 'quota' } };
  if (!r.ok) return AI_UNAVAILABLE;
  const saved = await db.calibrationRecord({
    userId,
    run: input.run,
    level: input.level,
    skill: 'write',
    model: ai.model,
    version: PROMPT_VERSION,
    slot: input.index,
    itemKey: input.itemKey,
    answer: input.text,
    marks: input.marks,
    reference,
    aiScore: r.score,
    detail: r.detail,
  });
  if (typeof saved.error === 'string') return failure(saved);
  return {
    status: 200,
    body: {
      indice: input.index,
      referencia: reference,
      nota_ia: r.score,
      en_banda: withinBand(reference, r.score),
    },
  };
}

/**
 * Una operación del examen. Orden: sesión (401), entrada (400), y luego `calibrar` (rol publicador, 403
 * `forbidden`) o el interruptor (403) y la operación. Toda pantalla se arma con `estado`; `empezar` y `enviar`
 * devuelven el estado nuevo, `responder` solo confirma y `escuchar` devuelve `{ url, plays }`: la URL firmada
 * (relativa al proyecto, 180 s) del audio de un slot de escucha. La tercera vez responde 400 `invalid` con
 * `detalle: 'listen_used'`.
 */
export async function handleExam(body: unknown, deps: ExamDeps): Promise<ExamResponse> {
  const user = await deps.getUser().catch(() => null);
  if (!user) return { status: 401, body: { error: 'unauthorized' } };

  const input = validate(body);
  if (!input) return { status: 400, body: { error: 'invalid' } };

  const { db } = deps;
  try {
    if (input.op === 'calibrar') return await calibrate(deps, user.id, input);
    if (!(await db.flagEnabled(user.id))) return { status: 403, body: { error: 'flag_off' } };
    switch (input.op) {
      case 'estado':
        return { status: 200, body: publicStatus(await settledStatus(deps, user.id)) };
      case 'empezar': {
        // Lo vencido de días anteriores se califica antes, así no bloquea el intento de hoy.
        await settledStatus(deps, user.id);
        const grader = currentGrader(deps.ai);
        const started = await db.start(user.id, grader);
        if (typeof started.error === 'string') return failure(started);
        return { status: 200, body: publicStatus(await db.status(user.id, grader)) };
      }
      case 'responder': {
        const r =
          'text' in input
            ? await db.answerText(user.id, input.attemptId, input.slot, input.text)
            : await db.answer(user.id, input.attemptId, input.slot, input.choice);
        if (typeof r.error === 'string') return failure(r);
        return { status: 200, body: { ok: true } };
      }
      case 'escuchar': {
        // Primero cuenta (o reconoce un reintento en la gracia) y solo entonces firma.
        const r = await db.listen(user.id, input.attemptId, input.slot, input.retry);
        if (typeof r.error === 'string') return failure(r);
        const path = str(r.path);
        const plays = int(r.plays);
        if (!path || !AUDIO_PATH.test(path) || plays === null) {
          return { status: 503, body: { error: 'unavailable' } };
        }
        const url = await deps.audio.sign(path, LISTEN_URL_SECONDS);
        if (!url.startsWith('/storage/v1/object/sign/examen-audio/')) {
          return { status: 503, body: { error: 'unavailable' } };
        }
        return { status: 200, body: { url, plays } };
      }
      case 'enviar': {
        const r = await db.submit(user.id, input.attemptId);
        if (typeof r.error === 'string') return failure(r);
        return { status: 200, body: publicStatus(await settledStatus(deps, user.id)) };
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
