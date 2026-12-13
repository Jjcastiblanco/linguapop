// Función `examen` (épica examen de nivel, historia 2; AD-38): estado, empezar, responder y enviar el examen de
// nivel. Exige una persona con sesión (la clave anónima sola recibe 401) y llama a las funciones SQL `exam_*`
// con `service_role`. Nunca escribe preguntas, respuestas ni claves en los registros.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { CORS_HEADERS, FLAG_KEY, MAX_BODY_BYTES, handleExam, type ExamDb } from './core.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

const service = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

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

const db: ExamDb = {
  flagEnabled: async (userId) => {
    const { data, error } = await service.rpc('feature_enabled_for', {
      p_key: FLAG_KEY,
      p_user_id: userId,
    });
    if (error) throw new Error('feature_enabled_for');
    return data === true;
  },
  status: (userId) => rpc('exam_status', { p_user: userId, p_mode: 'examen' }),
  start: (userId) => rpc('exam_start', { p_user: userId, p_mode: 'examen' }),
  answer: (userId, attemptId, slot, choice) =>
    rpc('exam_answer', { p_user: userId, p_attempt: attemptId, p_slot: slot, p_choice: choice }),
  submit: (userId, attemptId) => rpc('exam_submit', { p_user: userId, p_attempt: attemptId }),
  claim: (attemptId) => rpc('exam_claim', { p_attempt: attemptId }),
  finalize: (attemptId, scores, passed, lease) =>
    rpc('exam_finalize', {
      p_attempt: attemptId,
      p_scores: scores,
      p_passed: passed,
      p_lease: lease,
    }),
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json(405, { error: 'method' });

  let body: unknown = null;
  const raw = await req.text().catch(() => '');
  if (raw.length <= MAX_BODY_BYTES) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
  }

  const result = await handleExam(body, { getUser: () => userFrom(req), db });
  return json(result.status, result.body);
});
