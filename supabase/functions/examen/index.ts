// Función `examen` (épica examen de nivel, historias 2, 3, 5 a 8 y 10; AD-38, AD-43, AD-44, AD-48): estado, empezar, responder,
// escuchar, url_voz, seccion y enviar el examen de nivel o su simulacro, apelar su nota, y calibrar (solo publicadores). Exige una persona con sesión (la clave
// anónima sola recibe 401), salvo `limpiar`, que llama la base cada hora y solo borra voz vencida. Usa las funciones SQL
// `exam_*` con `service_role`. El habla se transcribe con Whisper y, como la escritura, se califica con `EXAM_MODEL` por
// el módulo común de IA. Nunca escribe preguntas, respuestas, textos, transcripciones ni claves en los registros.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { modelFromEnv, providerFromEnv, usageJson } from '../_shared/ia.ts';
import {
  CORS_HEADERS,
  FLAG_KEY,
  MAX_BODY_BYTES,
  bodyLimit,
  handleExam,
  type ExamAi,
  type ExamAudio,
  type ExamDb,
  type ExamVoice,
} from './core.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

const service = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const env = (name: string) => Deno.env.get(name);
const ai: ExamAi = {
  provider: providerFromEnv(env, 'EXAM_MODEL'),
  model: modelFromEnv(env, 'EXAM_MODEL'),
};

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
  });
}

/** La persona de la sesión según Auth; `null` con la clave anónima, un JWT inválido o una cuenta anónima. */
async function userFrom(req: Request): Promise<{ id: string } | null> {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) return null;
  const client = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${match[1]}` } },
  });
  const { data, error } = await client.auth.getUser(match[1]);
  const user = data?.user;
  if (error || !user || user.is_anonymous || user.role !== 'authenticated') return null;
  return { id: user.id };
}

/** Llama a una función SQL y devuelve su objeto; falla si la base responde con error. */
async function rpc(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data, error } = await service.rpc(name, args);
  if (error) throw new Error(name);
  return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
}

/** Llama a una función SQL que devuelve un booleano. */
async function rpcBool(name: string, args: Record<string, unknown>): Promise<boolean> {
  const { data, error } = await service.rpc(name, args);
  if (error) throw new Error(name);
  return data === true;
}

const db: ExamDb = {
  flagEnabled: (userId) => rpcBool('feature_enabled_for', { p_key: FLAG_KEY, p_user_id: userId }),
  status: (userId, mode, grader) =>
    rpc('exam_status', { p_user: userId, p_mode: mode, p_grader: grader }),
  start: (userId, mode, grader) =>
    rpc('exam_start', { p_user: userId, p_mode: mode, p_grader: grader }),
  answer: (userId, attemptId, slot, choice) =>
    rpc('exam_answer', { p_user: userId, p_attempt: attemptId, p_slot: slot, p_choice: choice }),
  answerText: (userId, attemptId, slot, text) =>
    rpc('exam_answer_text', { p_user: userId, p_attempt: attemptId, p_slot: slot, p_text: text }),
  submit: (userId, attemptId) => rpc('exam_submit', { p_user: userId, p_attempt: attemptId }),
  listen: (userId, attemptId, slot, retry) =>
    rpc('exam_listen', { p_user: userId, p_attempt: attemptId, p_slot: slot, p_retry: retry }),
  voiceTake: (userId, attemptId, slot, rerecord) =>
    rpc('exam_voice_take', {
      p_user: userId,
      p_attempt: attemptId,
      p_slot: slot,
      p_rerecord: rerecord,
    }),
  section: (userId, attemptId, skill, step) =>
    rpc('exam_section', { p_user: userId, p_attempt: attemptId, p_skill: skill, p_step: step }),
  saveTranscript: (attemptId, slot, transcript, usage, lease) =>
    rpc('exam_save_transcript', {
      p_attempt: attemptId,
      p_slot: slot,
      p_transcript: transcript,
      p_usage: usage,
      p_lease: lease,
    }),
  voiceExpired: async () => {
    const { paths } = await rpc('exam_voice_expired', {});
    return Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : [];
  },
  claim: (attemptId) => rpc('exam_claim', { p_attempt: attemptId }),
  gradeAnswer: (attemptId, slot, score, detail, usage, lease) =>
    rpc('exam_grade_answer', {
      p_attempt: attemptId,
      p_slot: slot,
      p_score: score,
      p_detail: detail,
      p_usage: usage,
      p_lease: lease,
    }),
  release: (attemptId, lease) => rpc('exam_release', { p_attempt: attemptId, p_lease: lease }),
  markPendingAi: (attemptId, lease, usage) =>
    rpc('exam_mark_pending_ai', { p_attempt: attemptId, p_lease: lease, p_usage: usage }),
  aiRoom: (attemptId) => rpcBool('exam_ai_room', { p_attempt: attemptId }),
  finalize: (attemptId, scores, passed, lease) =>
    rpc('exam_finalize', {
      p_attempt: attemptId,
      p_scores: scores,
      p_passed: passed,
      p_lease: lease,
    }),
  appeal: (userId, attemptId, skills, reason) =>
    rpc('exam_appeal', {
      p_user: userId,
      p_attempt: attemptId,
      p_skills: skills,
      p_reason: reason,
    }),
  appealApply: (attemptId, slotScores, scores, passed) =>
    rpc('exam_appeal_apply', {
      p_attempt: attemptId,
      p_slot_scores: slotScores,
      p_scores: scores,
      p_passed: passed,
    }),
  isPublisher: (userId) => rpcBool('exam_is_publisher', { p_user: userId }),
  aiTasks: async (level, skill) => {
    const { data, error } = await service.rpc('exam_ai_tasks', { p_level: level, p_skill: skill });
    if (error) throw new Error('exam_ai_tasks');
    return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
  },
  calibrationRecord: (r) =>
    rpc('exam_calibration_record', {
      p_user: r.userId,
      p_run: r.run,
      p_level: r.level,
      p_skill: r.skill,
      p_model: r.model,
      p_version: r.version,
      p_slot: r.slot,
      p_item_key: r.itemKey,
      p_answer: r.answer,
      p_marks: r.marks,
      p_reference: r.reference,
      p_ai_score: r.aiScore,
      p_detail: r.detail,
    }),
  calibrationClose: (userId, run) => rpc('exam_calibration_close', { p_user: userId, p_run: run }),
  aiHold: async (userId, estimate) => {
    const r = await rpc('ai_hold', {
      p_user: userId,
      p_use: 'calibrar',
      p_estimate: usageJson(estimate),
    });
    return r.ok === true && typeof r.hold_id === 'string'
      ? { ok: true, holdId: r.hold_id }
      : { ok: false };
  },
  aiSettle: async (userId, holdId, usage) => {
    await rpc('ai_settle', { p_user: userId, p_hold: holdId, p_usage: usageJson(usage) });
  },
};

/**
 * Una URL firmada, relativa al proyecto: en local el cliente ve el host interno (`http://kong:8000`), así que la app
 * le antepone su propia dirección de Supabase.
 */
function relative(signedUrl: string): string {
  const url = new URL(signedUrl);
  return `${url.pathname}${url.search}`;
}

/** El audio de la escucha se firma con el cliente de servicio: el bucket no tiene lectura para estudiantes. */
const audio: ExamAudio = {
  async sign(path, expiresIn) {
    const { data, error } = await service.storage
      .from('examen-audio')
      .createSignedUrl(path, expiresIn);
    if (error || !data?.signedUrl) throw new Error('createSignedUrl');
    return relative(data.signedUrl);
  },
};

/** La voz del examen: subir una vez (sin reemplazar), bajar y borrar, todo con el cliente de servicio. */
const voiceBucket = service.storage.from('examen-voz');
const voice: ExamVoice = {
  async signUpload(path) {
    const { data, error } = await voiceBucket.createSignedUploadUrl(path, { upsert: false });
    if (error || !data?.signedUrl) throw new Error('createSignedUploadUrl');
    return relative(data.signedUrl);
  },
  async download(path) {
    const { data, error } = await voiceBucket.download(path);
    if (error || !data) throw new Error('download');
    return new Uint8Array(await data.arrayBuffer());
  },
  async remove(paths) {
    const { error } = await voiceBucket.remove(paths);
    if (error) throw new Error('remove');
  },
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json(405, { error: 'method' });

  // Se lee hasta el límite mayor y luego se aplica el de la operación (`bodyLimit`): 4 KB para responder y apelar, 8 KB
  // para calibrar, 2 KB para lo demás.
  let body: unknown = null;
  const raw = await req.text().catch(() => '');
  const bytes = new TextEncoder().encode(raw).length;
  if (bytes <= MAX_BODY_BYTES) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    if (bytes > bodyLimit(body)) body = null;
  }

  const result = await handleExam(body, { getUser: () => userFrom(req), db, ai, audio, voice });
  return json(result.status, result.body);
});
