// Lógica de la función `examen` (épica examen de nivel, historias 2, 3, 5 a 8 y 10; AD-38, AD-39, AD-41..AD-45, AD-48), sin
// Deno ni Supabase: la base y la IA llegan inyectadas y las pruebas corren con Vitest. Las transiciones del
// intento las hacen las funciones SQL `exam_*` bajo el candado de la persona; aquí se valida la entrada, se
// comprueba el interruptor, se transcribe el habla, se califican la escritura y el habla con la IA y la nota con la
// regla de `_shared`, y se arma la respuesta. Ninguna respuesta lleva la clave, ids de preguntas u opciones, la frase
// de la escucha, la transcripción del habla, la ruta de un audio, el detalle de la IA ni las marcas de una apelación: el estado se copia campo por
// campo; `escuchar` y `url_voz` solo devuelven la URL firmada.
import {
  CALIBRATION_SIZE,
  GRADE_MAX_TOKENS,
  MAX_ANSWER_CHARS,
  PROMPT_VERSIONS,
  checklistScore,
  gradeAnswer,
  messagesFor,
  proposalRequest,
  proposeAnswer,
  proposalMessages,
  withinBand,
  type AiSkill,
} from '../_shared/calificar.ts';
import {
  estimateInput,
  transcribe,
  usageJson,
  type AiProvider,
  type Usage,
} from '../_shared/ia.ts';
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

/** Límite del cuerpo por operación, en bytes: el texto de la escritura, la razón de una apelación y la calibración piden más. */
export function bodyLimit(body: unknown): number {
  const op = body && typeof body === 'object' ? (body as Record<string, unknown>).op : undefined;
  return op === 'calibrar' ? 8192 : op === 'responder' || op === 'apelar' ? 4096 : 2048;
}

export const FLAG_KEY = 'curriculo_nuevo';

export const OPERATIONS = [
  'estado',
  'empezar',
  'responder',
  'escuchar',
  'url_voz',
  'seccion',
  'enviar',
  'apelar',
  'calibrar',
  'limpiar',
] as const;
export type Operation = (typeof OPERATIONS)[number];

/**
 * Tope para empezar llamadas de IA en una petición; lo que falte vuelve a `enviado`. Se mira antes de transcribir
 * (30 s, más la descarga) y otra vez antes de calificar (20 s + reintento): la peor queda por debajo del arriendo de 120 s (`exam_claim`) y de los 150 s de Edge Functions.
 */
export const GRADING_BUDGET_MS = 70_000;

/** Vida de la URL firmada del audio de una escucha, en segundos. */
export const LISTEN_URL_SECONDS = 180;

/** Tope de Whisper por respuesta (AD-45): 60 s de audio tardaron hasta 16,7 s en el spike 2.1. */
export const TRANSCRIBE_TIMEOUT_MS = 30_000;
/** Largo máximo de una transcripción guardada, en caracteres (como `exam_answers.transcript`). */
export const MAX_TRANSCRIPT_CHARS = 2000;
/** Topes cortos por petición a Storage: bajar el audio y borrarlo (también en `limpiar`). */
export const VOICE_DOWNLOAD_MS = 10_000;
export const VOICE_REMOVE_MS = 5_000;
/** `limpiar`: rutas por petición a Storage y tope total, por debajo de los 60 s que espera `pg_net`. */
const CLEAN_CHUNK = 50;
export const CLEAN_BUDGET_MS = 45_000;

/** Ruta de una toma de voz en `examen-voz`: `<persona>/<intento>/<slot>-<toma>`. */
const VOICE_PATH = /^([0-9a-f-]{36}\/[0-9a-f-]{36}\/\d{1,3})-[12]$/;

/** Nombre del objeto del audio de una escucha en `examen-audio`: hash opaco. */
const AUDIO_PATH = /^[0-9a-f]{64}\.mp3$/;

type Row = Record<string, unknown>;

/** El examen de nivel o su simulacro: el mismo motor con otras preguntas (AD-38). */
export const MODES = ['examen', 'simulacro'] as const;
export type Mode = (typeof MODES)[number];

/** Paso de sección: terminar la actual o empezar la siguiente. */
export type SectionStep = 'cerrar' | 'empezar';

/** La combinación con que se califica: modelo y versión del prompt por habilidad con IA. */
export type Grader = Record<AiSkill, { model: string; version: string }>;

/** Tareas marcadas de una apelación: por slot, la nota final y sus marcas. */
export type SlotScores = Record<string, { marks: string; score: number }>;

/** Las funciones SQL que usa la función, con `service_role`. Fallan (rechazan) si la base no responde. */
export type ExamDb = {
  flagEnabled(userId: string): Promise<boolean>;
  status(userId: string, mode: Mode, grader: Grader | null): Promise<Row>;
  start(userId: string, mode: Mode, grader: Grader | null): Promise<Row>;
  answer(userId: string, attemptId: string, slot: number, choice: number): Promise<Row>;
  answerText(userId: string, attemptId: string, slot: number, text: string): Promise<Row>;
  submit(userId: string, attemptId: string): Promise<Row>;
  /**
   * Cuenta una reproducción de un slot de escucha (`exam_listen`) y devuelve `{ path, plays }`, o
   * `{ error, detalle? }`. Con `retry`, dentro de los 30 s del último conteo devuelve la ruta sin contar.
   */
  listen(userId: string, attemptId: string, slot: number, retry: boolean): Promise<Row>;
  /**
   * La toma que toca subir de un slot de habla (`exam_voice_take`): `{ path, takes }`, `{ subida: true, takes }` si
   * ya hay una y no se pidió regrabar, o `{ error, detalle? }`.
   */
  voiceTake(userId: string, attemptId: string, slot: number, rerecord: boolean): Promise<Row>;
  /**
   * Un paso de sección (`exam_section`): `cerrar` la actual o `empezar` la siguiente. Repetirlo no cambia nada.
   * Devuelve `{ ok }` o `{ error, detalle? }`.
   */
  section(userId: string, attemptId: string, skill: Skill, step: SectionStep): Promise<Row>;
  claim(attemptId: string): Promise<Row>;
  /** Guarda la transcripción de un slot de habla, una vez, y cobra Whisper (`exam_save_transcript`). */
  saveTranscript(
    attemptId: string,
    slot: number,
    transcript: string,
    usage: Row,
    lease: string,
  ): Promise<Row>;
  /** Rutas de voz que hay que borrar ya (`exam_voice_expired`); anula antes lo que no se pudo calificar. */
  voiceExpired(): Promise<string[]>;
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
  /**
   * Pide que una persona revise la nota de un intento (`exam_appeal`). Repetirla no cambia nada. Devuelve `{ ok }` o
   * `{ error, detalle? }`.
   */
  appeal(userId: string, attemptId: string, skills: Skill[], reason: string): Promise<Row>;
  /**
   * Guarda la nota recalculada de una apelación resuelta (`exam_appeal_apply`), una sola vez. `slotScores` lleva por
   * tarea la nota final y las marcas de que salió.
   */
  appealApply(
    attemptId: string,
    slotScores: SlotScores,
    scores: Scores,
    passed: boolean,
  ): Promise<Row>;
  isPublisher(userId: string): Promise<boolean>;
  /** Tareas vigentes de escritura o habla del examen de un nivel: `[{ id, question, passage? }]`. */
  aiTasks(level: string, skill: AiSkill): Promise<Row[]>;
  calibrationRecord(row: {
    userId: string;
    run: string;
    level: string;
    skill: AiSkill;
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

/** El bucket privado de la voz (`examen-voz`), con el cliente de servicio. Todo falla (rechaza) si Storage falla. */
export type ExamVoice = {
  /** URL firmada para subir una vez a `path`, relativa al proyecto (`/storage/v1/object/upload/sign/…?token=…`). */
  signUpload(path: string): Promise<string>;
  download(path: string): Promise<Uint8Array>;
  /** Borra con la API de Storage (no por SQL: quedaría el archivo). Una ruta que no existe no es un error. */
  remove(paths: string[]): Promise<void>;
};

export type ExamDeps = {
  /** La persona de la sesión, o `null` sin sesión, con un JWT inválido, con el rol anónimo o anónima. */
  getUser(): Promise<{ id: string } | null>;
  db: ExamDb;
  ai: ExamAi;
  audio: ExamAudio;
  voice: ExamVoice;
  /** Reloj en ms (para las pruebas del tope de tiempo). */
  now?: () => number;
};

export type ExamResponse = { status: number; body: Record<string, unknown> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEVEL = /^(A1|A2|B1|B2|C1|C2)$/;
const MARKS = /^[sn] [tan] [sn] [sn] [smn]$/;
const ITEM_KEY = /^[a-z0-9][a-z0-9-]{0,79}$/;

type Calibrate =
  | { paso: 'proponer'; skill: AiSkill; level: string; index: number }
  | {
      paso: 'calificar';
      skill: AiSkill;
      run: string;
      level: string;
      index: number;
      itemKey: string;
      text: string;
      marks: string;
    }
  | { paso: 'cerrar'; run: string };

type Input =
  | { op: 'estado' | 'empezar'; mode: Mode }
  | { op: 'responder'; attemptId: string; slot: number; choice: number }
  | { op: 'responder'; attemptId: string; slot: number; text: string }
  | { op: 'escuchar'; attemptId: string; slot: number; retry: boolean }
  | { op: 'url_voz'; attemptId: string; slot: number; rerecord: boolean }
  | { op: 'seccion'; attemptId: string; skill: Skill; step: SectionStep; mode: Mode }
  | { op: 'enviar'; attemptId: string; mode: Mode }
  | { op: 'apelar'; attemptId: string; skills: Skill[]; reason: string }
  | ({ op: 'calibrar' } & Calibrate);

/** Largo de la razón de una apelación, en caracteres (como `exam_appeals.reason`). */
export const MIN_REASON_CHARS = 10;
export const MAX_REASON_CHARS = 500;

const chars = (s: string) => [...s].length;
const isIndex = (x: unknown): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= CALIBRATION_SIZE;

function validateCalibrate(b: Record<string, unknown>): Input | null {
  const skill = b.habilidad;
  if (skill !== 'write' && skill !== 'speak') return null;
  if (b.paso === 'cerrar') {
    return typeof b.corrida === 'string' && UUID.test(b.corrida)
      ? { op: 'calibrar', paso: 'cerrar', run: b.corrida }
      : null;
  }
  if (typeof b.nivel !== 'string' || !LEVEL.test(b.nivel) || !isIndex(b.indice)) return null;
  if (b.paso === 'proponer')
    return { op: 'calibrar', paso: 'proponer', skill, level: b.nivel, index: b.indice };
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
    skill,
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
  const mode = b.modo === undefined ? 'examen' : MODES.find((m) => m === b.modo);
  if (!mode) return null;
  const op = b.op;
  if (op === 'estado' || op === 'empezar') return { op, mode };
  if (op === 'calibrar') return validateCalibrate(b);
  const attemptId = b.attempt_id;
  if (typeof attemptId !== 'string' || !UUID.test(attemptId)) return null;
  if (op === 'enviar') return { op, attemptId, mode };
  if (op === 'apelar') {
    const { habilidades, razon } = b;
    // Una habilidad sin IA pasa: la base responde `no_apelable`.
    if (!Array.isArray(habilidades) || habilidades.length === 0 || !habilidades.every(isSkill))
      return null;
    if (typeof razon !== 'string') return null;
    const reason = razon.trim();
    if (chars(reason) < MIN_REASON_CHARS || chars(reason) > MAX_REASON_CHARS) return null;
    return { op, attemptId, skills: [...new Set(habilidades)], reason };
  }
  if (op === 'seccion') {
    const { habilidad, paso } = b;
    if (!isSkill(habilidad) || (paso !== 'cerrar' && paso !== 'empezar')) return null;
    return { op, attemptId, skill: habilidad, step: paso, mode };
  }
  if (op !== 'responder' && op !== 'escuchar' && op !== 'url_voz') return null;
  const { slot, opcion, texto } = b;
  if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > 100) return null;
  if (op === 'escuchar') {
    const { reintento } = b;
    if (reintento !== undefined && typeof reintento !== 'boolean') return null;
    return { op, attemptId, slot, retry: reintento === true };
  }
  if (op === 'url_voz') {
    const { regrabar } = b;
    if (regrabar !== undefined && typeof regrabar !== 'boolean') return null;
    return { op, attemptId, slot, rerecord: regrabar === true };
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

/** La combinación actual: el modelo de `EXAM_MODEL` y la versión de cada prompt. Sin proveedor no hay. */
export function currentGrader(ai: ExamAi): Grader | null {
  if (!ai.provider) return null;
  const { model } = ai;
  return {
    write: { model, version: PROMPT_VERSIONS.write },
    speak: { model, version: PROMPT_VERSIONS.speak },
  };
}

/**
 * ¿Es `stored` (la del intento) la misma combinación que `current` para esa habilidad? Solo mira la suya: un intento
 * de antes del habla (`grader` solo con `write`) se sigue calificando.
 */
export function sameGrader(stored: unknown, current: Grader | null, skill: AiSkill): boolean {
  const s = obj(obj(stored)?.[skill]);
  return (
    current !== null &&
    s !== null &&
    s.model === current[skill].model &&
    s.version === current[skill].version
  );
}

/** La sección actual de un intento abierto, campo por campo: la hora la cuenta el servidor en segundos que quedan. */
function publicSection(raw: unknown): Record<string, unknown> | null {
  const section = obj(raw);
  if (!section) return null;
  const next = obj(section.next);
  return {
    skill: isSkill(section.skill) ? section.skill : null,
    open: section.open === true,
    remaining_s: int(section.remaining_s) ?? 0,
    next: next
      ? { skill: isSkill(next.skill) ? next.skill : null, seconds: int(next.seconds) ?? 0 }
      : null,
  };
}

/** Las notas campo por campo; `null` si no vienen. */
function publicScores(raw: unknown): Record<string, unknown> | null {
  const scores = obj(raw);
  if (!scores) return null;
  return {
    read: int(scores.read),
    write: int(scores.write),
    listen: int(scores.listen),
    speak: int(scores.speak),
    total: int(scores.total),
  };
}

/** Una apelación como la ve la persona: sin marcas, sin su texto y sin notas por tarea. */
function publicAppeal(a: Row): Record<string, unknown> {
  const applied = a.status === 'aplicada';
  return {
    attempt_id: str(a.attempt_id),
    level: str(a.level),
    skills: Array.isArray(a.skills) ? a.skills.filter(isSkill) : [],
    status: applied ? 'aplicada' : 'en_revision',
    revision: int(a.revision),
    ...(applied
      ? {
          answer: str(a.answer),
          previous_scores: publicScores(a.previous_scores),
          scores: publicScores(a.scores),
          passed: a.passed === true,
        }
      : {}),
  };
}

/** El estado como lo ve la persona: solo los campos conocidos, copiados uno a uno. */
export function publicStatus(row: Row): Record<string, unknown> {
  const attempt = obj(row.attempt);
  const result = obj(row.result);
  const annulled = obj(row.annulled);
  const mocks = obj(row.mocks);
  const questions = Array.isArray(attempt?.questions) ? (attempt.questions as Row[]) : [];
  const sections = Array.isArray(row.sections) ? (row.sections as Row[]) : [];
  const appeals = Array.isArray(row.appeals) ? (row.appeals as Row[]) : [];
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
          section: publicSection(attempt.section),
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
            // Habla: solo cuántas tomas se subieron; ni ruta ni transcripción.
            ...(q.skill === 'speak' ? { takes: int(q.takes) ?? 0 } : {}),
          })),
        }
      : null,
    result: result
      ? {
          attempt_id: str(result.attempt_id),
          level: str(result.level),
          passed: result.passed === true,
          scores: publicScores(result.scores),
        }
      : null,
    // El último intento, si se anuló porque su audio venció sin calificarse.
    annulled: annulled
      ? { attempt_id: str(annulled.attempt_id), level: str(annulled.level) }
      : null,
    // Simulacros: usados hoy, los que caben por día y si ya aprobó uno de su nivel.
    mocks: mocks
      ? {
          used: int(mocks.used) ?? 0,
          limit: int(mocks.limit) ?? 0,
          passed: mocks.passed === true,
        }
      : null,
    sections: sections
      .filter((s) => isSkill(s.skill))
      .map((s) => ({ skill: s.skill, count: int(s.count), minutes: int(s.minutes) })),
    // Apelaciones: las que esperan y las aplicadas. Vacía con una base anterior a ellas.
    appeals: appeals.map(publicAppeal),
  };
}

export type GradeOptions = {
  ai?: ExamAi;
  voice?: ExamVoice;
  deadline?: number;
  now?: () => number;
};
export type GradeOutcome = 'graded' | 'skipped' | 'pending' | 'released';

const NO_AI: ExamAi = { provider: null, model: '' };

/** Corre una operación de Storage con un tope de tiempo; `null` si falla o no alcanza. */
async function capped<T>(ms: number, work: () => Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([work(), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Todas las tomas posibles del slot de una ruta: al calificarlo se borran las dos. */
function takesOf(path: string): string[] {
  const slot = VOICE_PATH.exec(path)?.[1];
  return slot ? [`${slot}-1`, `${slot}-2`] : [];
}

/**
 * Califica un intento enviado o vencido (o con el arriendo vencido, o `pendiente_ia` con el plazo cumplido): toma
 * el arriendo, califica con la IA cada escritura y habla sin nota (una vez, cobrada al aparte), calcula la nota con
 * la regla de `_shared` y la guarda con los eventos. Una respuesta vacía vale 0 sin llamar a la IA. Falla de la IA,
 * otra combinación que la del intento o el aparte agotado → `pendiente_ia` (AD-45); sin tiempo → vuelve a
 * `enviado`. Si otro tiene el arriendo, no hace nada.
 *
 * El habla primero se transcribe y se guarda (una transcripción guardada no se paga otra vez), y con la nota puesta
 * se borra su audio; si el borrado falla, lo hace la limpieza de cada hora. Si Storage no entrega el audio, vuelve a
 * `enviado` sin llamar a Whisper.
 */
export async function grade(
  db: ExamDb,
  attemptId: string,
  options: GradeOptions = {},
): Promise<GradeOutcome> {
  const ai = options.ai ?? NO_AI;
  const { voice } = options;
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
      voice: str(a.voice),
      transcript: str(a.transcript),
    }));

  const pending = async (usage: Usage | null): Promise<GradeOutcome> => {
    await db.markPendingAi(attemptId, lease, usage ? usageJson(usage) : null);
    return 'pending';
  };

  const released = async (): Promise<GradeOutcome> => {
    await db.release(attemptId, lease);
    return 'released';
  };
  /** Lo que se mira antes de cada llamada de IA; devuelve cómo termina la calificación si no se puede llamar. */
  const blocked = async (skill: AiSkill): Promise<GradeOutcome | null> => {
    if (!sameGrader(claim.grader, currentGrader(ai), skill)) return pending(null);
    if (now() >= deadline) return released();
    if (!(await db.aiRoom(attemptId))) return pending(null);
    return null;
  };

  for (const s of slots) {
    if ((s.skill !== 'write' && s.skill !== 'speak') || s.score !== null) continue;
    const { skill } = s;
    let text = s.text;
    if (skill === 'speak') {
      if (s.transcript === null) {
        const stop = await blocked(skill);
        if (stop) return stop;
        const path = s.voice;
        const audio = path
          ? await capped(VOICE_DOWNLOAD_MS, async () => voice?.download(path))
          : null;
        if (!audio) return released();
        const heard = await transcribe(ai.provider!, audio, { timeoutMs: TRANSCRIBE_TIMEOUT_MS });
        if (!heard.ok) return pending(heard.usage);
        s.transcript = [...heard.text].slice(0, MAX_TRANSCRIPT_CHARS).join('');
        const kept = await db.saveTranscript(
          attemptId,
          s.slot,
          s.transcript,
          usageJson(heard.usage),
          lease,
        );
        if (kept.ok !== true) return 'skipped';
      }
      text = s.transcript;
    }
    let score: number;
    let detail: Row;
    let usage: Row | null = null;
    if (text.trim() === '') {
      score = 0;
      detail = { empty: true };
    } else {
      const stop = await blocked(skill);
      if (stop) return stop;
      const r = await gradeAnswer(ai.provider!, ai.model, skill, {
        level,
        task: s.question,
        text,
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
    if (s.voice) {
      const paths = takesOf(s.voice);
      await capped(VOICE_REMOVE_MS, async () => voice?.remove(paths));
    }
  }

  const counts = countsFrom(claim.settings);
  const scores = computeScores(slots, counts);
  const result = await db.finalize(attemptId, scores, isPassed(scores, counts), lease);
  return result.ok === true ? 'graded' : 'skipped';
}

/**
 * Aplica una apelación resuelta (AD-48): las marcas de Jhon dan la nota de cada tarea con la fórmula de la calibración,
 * queda la más alta entre esa y la de la IA, y el intento se recalcula con la regla de `_shared`. Devuelve si cambió
 * algo; falla si los datos no cuadran o la base no responde.
 */
async function applyAppeal(db: ExamDb, ready: Row): Promise<boolean> {
  const attemptId = str(ready.attempt_id);
  const marks = obj(ready.marks);
  if (!attemptId || !marks || !Array.isArray(ready.answers)) throw new Error('datos');
  const slotScores: SlotScores = {};
  const slots = (ready.answers as Row[]).map((a) => {
    const slot = int(a.slot);
    const score = int(a.score);
    if (slot === null || !isSkill(a.skill)) throw new Error('datos');
    const own = marks[String(slot)];
    if (own === undefined) return { skill: a.skill, score };
    const reviewed = typeof own === 'string' ? checklistScore(own) : null;
    if (reviewed === null) throw new Error('datos');
    const final = Math.max(score ?? 0, reviewed);
    slotScores[slot] = { marks: own as string, score: final };
    return { skill: a.skill, score: final };
  });
  const counts = countsFrom(ready.settings);
  const scores = computeScores(slots, counts);
  const r = await db.appealApply(attemptId, slotScores, scores, isPassed(scores, counts));
  // Otro la aplicó, empezó un examen o Jhon cambió sus marcas: se verá en el siguiente estado.
  return r.ok === true;
}

/** Aplica las apelaciones resueltas, cada una por su lado: un fallo deja esa «En revisión» y no impide responder. */
async function applyAppeals(db: ExamDb, row: Row): Promise<boolean> {
  let applied = false;
  for (const ready of Array.isArray(row.appeals_ready) ? (row.appeals_ready as unknown[]) : []) {
    try {
      applied = (await applyAppeal(db, obj(ready) ?? {})) || applied;
    } catch (e) {
      // Solo un código: ni la cuenta, ni el intento, ni las notas.
      const code = e instanceof Error && e.message === 'datos' ? 'datos' : 'base';
      console.error(`apelacion_no_aplicada: ${code}`);
    }
  }
  return applied;
}

/**
 * Califica lo pendiente de la persona en los dos modos (con un tope de tiempo) y devuelve el estado de `mode` al día. Con
 * `appeals`, además aplica las apelaciones resueltas.
 */
async function settledStatus(
  deps: ExamDeps,
  userId: string,
  mode: Mode,
  { appeals }: { appeals: boolean },
): Promise<Row> {
  const { db, ai, voice } = deps;
  const grader = currentGrader(ai);
  const now = deps.now ?? Date.now;
  let row = await db.status(userId, mode, grader);
  const pending = Array.isArray(row.pending)
    ? row.pending.filter((x) => typeof x === 'string')
    : [];
  if (pending.length > 0) {
    const deadline = now() + GRADING_BUDGET_MS;
    for (const id of pending) await grade(db, id, { ai, voice, deadline, now });
    row = await db.status(userId, mode, grader);
  }
  if (appeals && (await applyAppeals(db, row))) {
    // Si no se puede releer, vale el estado de antes: la nota nueva sale la próxima vez.
    row = await db.status(userId, mode, grader).catch(() => row);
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
 * - `proponer`: la IA escribe la respuesta `indice` (1–10), escrita o hablada, para la tarea del banco que le toca.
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

  const tasks = (await db.aiTasks(input.level, input.skill)).filter(
    (t) => typeof t.id === 'string' && typeof t.question === 'string',
  );
  if (tasks.length === 0)
    return { status: 422, body: { error: 'not_eligible', detalle: 'sin_banco' } };
  if (!ai.provider) return AI_UNAVAILABLE;
  const provider = ai.provider;
  const { skill } = input;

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
    const request = proposalRequest(skill, input.index);
    const question = task.question as string;
    const passage = str(task.passage);
    const r = await withHold(
      calibrationEstimate(proposalMessages(input.level, question, request, passage, skill)),
      () =>
        proposeAnswer(provider, { level: input.level, task: question, request, passage, skill }),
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
  const answer = { level: input.level, task: question, text: input.text, passage };
  const r = await withHold(calibrationEstimate(messagesFor(skill, answer)), () =>
    gradeAnswer(provider, ai.model, skill, answer),
  );
  if (r === 'quota') return { status: 429, body: { error: 'quota' } };
  if (!r.ok) return AI_UNAVAILABLE;
  const saved = await db.calibrationRecord({
    userId,
    run: input.run,
    level: input.level,
    skill,
    model: ai.model,
    version: PROMPT_VERSIONS[skill],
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
 * `limpiar` (AD-44): borra la voz vencida o de cuentas borradas. La llama la base cada hora, sin sesión: no recibe ni
 * devuelve datos de personas y solo borra lo que `exam_voice_expired` dice que ya venció, así que repetirla no hace
 * daño. Borra por grupos y, si un grupo falla, de a una, con un tope corto por petición: un fallo o una petición
 * colgada no impide borrar las demás; lo que quede sale en la próxima corrida.
 */
async function clean(deps: ExamDeps): Promise<ExamResponse> {
  const { db, voice } = deps;
  const now = deps.now ?? Date.now;
  const deadline = now() + CLEAN_BUDGET_MS;
  const paths = await db.voiceExpired();
  const remove = async (group: string[]) =>
    now() < deadline &&
    (await capped(Math.min(VOICE_REMOVE_MS, deadline - now()), async () => {
      await voice.remove(group);
      return true;
    })) === true;
  let borrados = 0;
  for (let i = 0; i < paths.length; i += CLEAN_CHUNK) {
    const group = paths.slice(i, i + CLEAN_CHUNK);
    if (await remove(group)) {
      borrados += group.length;
      continue;
    }
    for (const path of group) if (await remove([path])) borrados += 1;
  }
  return { status: 200, body: { ok: true, borrados, fallidos: paths.length - borrados } };
}

/**
 * Una operación del examen. `limpiar` no lleva sesión. Las demás, en orden: sesión (401), entrada (400), y luego `calibrar` (rol publicador, 403
 * `forbidden`) o el interruptor (403) y la operación. Toda pantalla se arma con `estado`; `empezar` y `enviar`
 * devuelven el estado nuevo, `responder` solo confirma y `escuchar` devuelve `{ url, plays }`: la URL firmada
 * (relativa al proyecto, 180 s) del audio de un slot de escucha. La tercera vez responde 400 `invalid` con
 * `detalle: 'listen_used'`. `url_voz` devuelve `{ url, takes }`, la URL firmada para subir la toma que
 * toca, o `{ subida: true, takes }` si ya hay una y no se pidió regrabar; la tercera es `detalle: 'takes_used'`.
 * `seccion` termina la sección actual o empieza la siguiente y devuelve el estado nuevo. Guardar fuera de la sección
 * abierta es `detalle: 'seccion_cerrada'`; `enviar` con secciones por abrir, `faltan_secciones`.
 * `apelar` pide revisar la escritura o el habla de un examen reprobado hoy y devuelve el estado con la apelación; si no
 * se puede, `detalle: 'no_apelable'`. Las resueltas se aplican en `estado` y `enviar`.
 * `modo` (`examen` si falta, o `simulacro`) dice de cuál se empieza o se devuelve el estado.
 */
export async function handleExam(body: unknown, deps: ExamDeps): Promise<ExamResponse> {
  if (obj(body)?.op === 'limpiar') {
    return clean(deps).catch(() => ({ status: 503, body: { error: 'unavailable' } }));
  }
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
        return {
          status: 200,
          body: publicStatus(await settledStatus(deps, user.id, input.mode, { appeals: true })),
        };
      case 'empezar': {
        // Lo vencido de días anteriores se califica antes, así no bloquea el intento de hoy.
        await settledStatus(deps, user.id, input.mode, { appeals: false });
        const grader = currentGrader(deps.ai);
        const started = await db.start(user.id, input.mode, grader);
        if (typeof started.error === 'string') return failure(started);
        return { status: 200, body: publicStatus(await db.status(user.id, input.mode, grader)) };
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
      case 'url_voz': {
        const r = await db.voiceTake(user.id, input.attemptId, input.slot, input.rerecord);
        if (typeof r.error === 'string') return failure(r);
        const takes = int(r.takes) ?? 0;
        if (r.subida === true) return { status: 200, body: { subida: true, takes } };
        const path = str(r.path);
        if (!path || !VOICE_PATH.test(path)) return { status: 503, body: { error: 'unavailable' } };
        const url = await deps.voice.signUpload(path);
        if (!url.startsWith(`/storage/v1/object/upload/sign/examen-voz/${path}?`)) {
          return { status: 503, body: { error: 'unavailable' } };
        }
        return { status: 200, body: { url, takes } };
      }
      case 'seccion': {
        const r = await db.section(user.id, input.attemptId, input.skill, input.step);
        if (typeof r.error === 'string') return failure(r);
        return {
          status: 200,
          body: publicStatus(await db.status(user.id, input.mode, currentGrader(deps.ai))),
        };
      }
      case 'enviar': {
        const r = await db.submit(user.id, input.attemptId);
        if (typeof r.error === 'string') return failure(r);
        return {
          status: 200,
          body: publicStatus(await settledStatus(deps, user.id, input.mode, { appeals: true })),
        };
      }
      case 'apelar': {
        const r = await db.appeal(user.id, input.attemptId, input.skills, input.reason);
        if (typeof r.error === 'string') return failure(r);
        return {
          status: 200,
          body: publicStatus(await db.status(user.id, 'examen', currentGrader(deps.ai))),
        };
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
