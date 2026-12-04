import { createClient } from '@supabase/supabase-js';
import { DialogueAgentError } from '@linguapop/domain';
import { describe, expect, it } from 'vitest';
import { createSupabaseDialogueAgent, type FunctionsClientLike } from './supabase-dialogue-agent';

// Contra Supabase local con la función `nova` servida por el edge runtime y `NOVA_PROVIDER=fake`
// (`supabase/config.toml`): se corre con `pnpm db:test:auth` (y en el CI, job database). Sin las variables se omite.
// Como cliente, solo con la clave anónima. Cada corrida gasta ~22 de los 300 turnos globales del día: tras muchas
// corridas locales el mismo día responde `global-limit`, y `pnpm db:reset` lo deja a cero.
const url = process.env.SUPABASE_TEST_URL;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY;

const turno = {
  topicId: 't-presentarse',
  level: 'a1' as const,
  history: [],
  userText: 'hello nova',
};

describe.skipIf(!url || !anonKey)('función nova contra Supabase local', () => {
  async function conSesion() {
    const cliente = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const { data, error } = await cliente.auth.signUp({
      email: `nova-${crypto.randomUUID()}@prueba.test`,
      password: 'secreto-123',
    });
    expect(error).toBeNull();
    return { cliente, id: data.user!.id };
  }

  const motivo = (p: Promise<unknown>) =>
    p.then(
      () => 'ok',
      (e: unknown) => (e instanceof DialogueAgentError ? e.reason : String(e)),
    );

  it('solo con la clave anónima responde 401', async () => {
    const res = await fetch(`${url}/functions/v1/nova`, {
      method: 'POST',
      headers: {
        apikey: anonKey!,
        authorization: `Bearer ${anonKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(turno),
    });
    expect(res.status).toBe(401);
    const invitado = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const agente = createSupabaseDialogueAgent(invitado as unknown as FunctionsClientLike);
    expect(await motivo(agente.reply(turno))).toBe('signed-out');
  });

  it('con sesión responde y descuenta un turno', async () => {
    const { cliente } = await conSesion();
    const agente = createSupabaseDialogueAgent(cliente as unknown as FunctionsClientLike);
    const respuesta = await agente.reply(turno);
    expect(respuesta.text.length).toBeGreaterThan(0);
    expect(respuesta.remaining).toBe(19);
    expect(await motivo(agente.reply({ ...turno, topicId: 'otra-cosa' }))).toBe('invalid');
  });

  it('con 19 turnos usados, de dos peticiones simultáneas pasa una y el turno 21 se rechaza', async () => {
    const { cliente } = await conSesion();
    const agente = createSupabaseDialogueAgent(cliente as unknown as FunctionsClientLike);
    for (let i = 19; i >= 1; i--) expect((await agente.reply(turno)).remaining).toBe(i);
    const dos = await Promise.all([motivo(agente.reply(turno)), motivo(agente.reply(turno))]);
    expect(dos.sort()).toEqual(['ok', 'user-limit']);
    expect(await motivo(agente.reply(turno))).toBe('user-limit');
  });

  it('una sesión no puede consumir turnos por su cuenta', async () => {
    const { cliente, id } = await conSesion();
    const { error } = await cliente.rpc('nova_consume_turn', { p_user: id });
    expect(error).not.toBeNull();
  });
});
