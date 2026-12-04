// Función `nova` (épica 14, historia 14.2): un turno de conversación libre con Nova. Exige una persona con
// sesión (la clave anónima sola recibe 401), consume el turno en la base con `service_role` y llama a Workers
// AI con instrucciones fijas. Nunca escribe el texto ni las claves en los registros.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import {
  CORS_HEADERS,
  MAX_BODY_BYTES,
  handleTurn,
  providerFromEnv,
  type ConsumeResult,
} from './core.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

const service = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const provider = providerFromEnv((name) => Deno.env.get(name));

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
    consume: async (userId) => {
      const { data, error } = await service.rpc('nova_consume_turn', { p_user: userId });
      if (error) throw new Error('consumo');
      const r = data as Partial<{ ok: boolean; remaining: number; reason: string }> | null;
      if (r?.ok === true && typeof r.remaining === 'number') {
        return { ok: true, remaining: r.remaining } satisfies ConsumeResult;
      }
      if (r?.ok === false && (r.reason === 'user' || r.reason === 'global')) {
        return { ok: false, reason: r.reason } satisfies ConsumeResult;
      }
      throw new Error('consumo');
    },
    refund: async (userId) => {
      const { error } = await service.rpc('nova_refund_turn', { p_user: userId });
      if (error) throw new Error('devolución');
    },
    provider,
  });
  return json(result.status, result.body);
});
