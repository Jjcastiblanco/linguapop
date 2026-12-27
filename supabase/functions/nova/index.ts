// Función `nova` (épica 14, historia 14.2): un turno de conversación libre con Nova. Exige una persona con
// sesión (la clave anónima sola recibe 401) y que haya aceptado el aviso (historia 14.4; si no, 403), aparta las neuronas del turno en la base con `service_role`
// (`ai_hold`, épica examen de nivel, historia 4), llama a Workers AI con instrucciones fijas y ajusta a lo real
// (`ai_settle`). Nunca escribe el texto ni las claves en los registros.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { providerFromEnv, usageJson } from '../_shared/ia.ts';
import {
  CEFR_GUIDE,
  CORS_HEADERS,
  FLAG_KEY,
  MAX_BODY_BYTES,
  handleTurn,
  type CefrLevel,
  type HoldResult,
} from './core.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

const service = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const provider = providerFromEnv((name) => Deno.env.get(name), 'NOVA_MODEL');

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

/** La versión del aviso de Nova que la cuenta tiene aceptada; `null` si ninguna. Falla si la base falla. */
async function consentOf(userId: string): Promise<number | null> {
  const { data, error } = await service.rpc('nova_consent_of', { p_user: userId });
  if (error) throw new Error('consentimiento');
  return typeof data === 'number' ? data : null;
}

/** TU NIVEL según el servidor si la cuenta tiene el currículo nuevo; `null` si no. Falla si la base falla. */
async function levelOf(userId: string): Promise<CefrLevel | null> {
  const flag = await service.rpc('feature_enabled_for', { p_key: FLAG_KEY, p_user_id: userId });
  if (flag.error) throw new Error('interruptor');
  if (flag.data !== true) return null;
  const level = await service.rpc('exam_current_level', { p_user: userId });
  if (level.error || typeof level.data !== 'string' || !Object.hasOwn(CEFR_GUIDE, level.data)) {
    throw new Error('nivel');
  }
  return level.data as CefrLevel;
}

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

  const result = await handleTurn(body, {
    getUser: () => userFrom(req),
    getConsent: consentOf,
    getLevel: levelOf,
    hold: async (userId, estimate) => {
      const { data, error } = await service.rpc('ai_hold', {
        p_user: userId,
        p_use: 'nova',
        p_estimate: usageJson(estimate),
      });
      if (error) throw new Error('aparte');
      const r = data as Partial<{
        ok: boolean;
        hold_id: string;
        remaining: number;
        reason: string;
      }> | null;
      if (r?.ok === true && typeof r.hold_id === 'string' && typeof r.remaining === 'number') {
        return { ok: true, holdId: r.hold_id, remaining: r.remaining } satisfies HoldResult;
      }
      if (r?.ok === false && (r.reason === 'user' || r.reason === 'global')) {
        return { ok: false, reason: r.reason } satisfies HoldResult;
      }
      throw new Error('aparte');
    },
    settle: async (userId, holdId, usage) => {
      const { data, error } = await service.rpc('ai_settle', {
        p_user: userId,
        p_hold: holdId,
        p_usage: usageJson(usage),
      });
      const remaining = (data as { remaining?: unknown } | null)?.remaining;
      if (error || typeof remaining !== 'number') throw new Error('ajuste');
      return remaining;
    },
    provider,
  });
  return json(result.status, result.body);
});
