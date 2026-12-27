import { createClient } from '@supabase/supabase-js';
import { DialogueAgentError } from '@linguapop/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NOVA_CONSENT_VERSION } from '../../screens/legal/legal-content';
import { createSupabaseDialogueAgent, type FunctionsClientLike } from './supabase-dialogue-agent';
import { createSupabaseNovaConsent, type NovaConsentClientLike } from './supabase-nova-consent';

// Contra Supabase local con la función `nova` servida por el edge runtime y `IA_PROVIDER=fake`
// (`supabase/config.toml`): se corre con `pnpm db:test:auth` (y en el CI, job database). Sin las variables se omite.
// Como cliente, solo con la clave anónima. Nova cuenta neuronas (`ai_usage`, épica examen de nivel, historia 4): el
// proveedor falso cobra 13 por turno. Con la clave de servicio la prueba sube el presupuesto del día (así muchas
// corridas locales el mismo día no se quedan sin cupo global) y baja el tope por persona para la carrera; al final
// deja los ajustes como estaban.
const url = process.env.SUPABASE_TEST_URL;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_KEY;

/** Neuronas que cobra el proveedor falso por turno (`FAKE_USAGE` de `_shared/ia.ts`). */
const FAKE_NEURONS = 13;
/** Marca con la que el proveedor falso pide corregirse (`FAKE_MISTAKE_MARKER` de `_shared/ia.ts`). */
const FAKE_MISTAKE = '[[error]]';

const turno = {
  topicId: 't-presentarse',
  level: 'a1' as const,
  history: [],
  userText: 'hello nova',
  awaiting: false,
  language: 'es' as const,
};

type Ajustes = { budget_neurons: number; user_neurons: number };

describe.skipIf(!url || !anonKey || !serviceKey)('función nova contra Supabase local', () => {
  // Se crea al usarse: el cuerpo del describe corre aunque se omita y sin variables no hay URL.
  const servicio = () => createClient(url!, serviceKey!, { auth: { persistSession: false } });
  let originales: Ajustes;
  /** Lo que aparta un turno de `turno` (la entrada estimada y la respuesta entera); se lee del primer turno. */
  let aparte = 0;

  async function ajustar(cambios: Partial<Ajustes>) {
    const { error } = await servicio().from('ai_settings').update(cambios).eq('singleton', true);
    expect(error).toBeNull();
  }

  beforeAll(async () => {
    const { data, error } = await servicio()
      .from('ai_settings')
      .select('budget_neurons, user_neurons')
      .single();
    expect(error).toBeNull();
    originales = data as Ajustes;
    await ajustar({ budget_neurons: 1_000_000 });
  });

  afterAll(async () => {
    if (originales) await ajustar(originales);
  });

  const permisoDe = (cliente: unknown) =>
    createSupabaseNovaConsent(cliente as NovaConsentClientLike);

  /** Una cuenta nueva que ya aceptó el aviso, salvo que se pida sin él. */
  async function conSesion({ acepta = true } = {}) {
    const cliente = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const { data, error } = await cliente.auth.signUp({
      email: `nova-${crypto.randomUUID()}@prueba.test`,
      password: 'secreto-123',
    });
    expect(error).toBeNull();
    if (acepta) await permisoDe(cliente).accept(NOVA_CONSENT_VERSION);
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

  it('con sesión responde y registra las neuronas del turno', async () => {
    const { cliente, id } = await conSesion();
    const agente = createSupabaseDialogueAgent(cliente as unknown as FunctionsClientLike);
    const respuesta = await agente.reply(turno);
    expect(respuesta.text.length).toBeGreaterThan(0);
    // floor((2.500 − 13) / 70) = 35 turnos típicos.
    expect(respuesta.remaining).toBe(Math.floor((originales.user_neurons - FAKE_NEURONS) / 70));
    const { data } = await servicio()
      .from('ai_usage')
      .select('use, held, used, settled_at')
      .eq('user_id', id);
    expect(data).toHaveLength(1);
    const fila = data![0] as { use: string; held: number; used: number; settled_at: string | null };
    expect(fila.use).toBe('nova');
    expect(fila.used).toBe(FAKE_NEURONS);
    expect(fila.settled_at).not.toBeNull();
    aparte = fila.held;
    expect(aparte).toBeGreaterThan(FAKE_NEURONS);
    expect(await motivo(agente.reply({ ...turno, topicId: 'otra-cosa' }))).toBe('invalid');
  });

  it('sin aceptar el aviso no responde ni aparta; aceptado sí, y retirado deja de responder', async () => {
    const { cliente, id } = await conSesion({ acepta: false });
    const agente = createSupabaseDialogueAgent(cliente as unknown as FunctionsClientLike);
    const permiso = permisoDe(cliente);
    const turnos = async () =>
      (await servicio().from('ai_usage').select('id').eq('user_id', id)).data?.length;

    expect(await permiso.accepted()).toBeNull();
    expect(await motivo(agente.reply(turno))).toBe('consent');
    expect(await turnos()).toBe(0);

    await permiso.accept(NOVA_CONSENT_VERSION);
    expect(await permiso.accepted()).toBe(NOVA_CONSENT_VERSION);
    expect(await motivo(agente.reply(turno))).toBe('ok');
    expect(await turnos()).toBe(1);

    await permiso.withdraw();
    expect(await permiso.accepted()).toBeNull();
    expect(await motivo(agente.reply(turno))).toBe('consent');
    expect(await turnos()).toBe(1);
  });

  it('con cupo para un solo aparte, de dos peticiones simultáneas pasa una y la siguiente se rechaza', async () => {
    expect(aparte).toBeGreaterThan(0);
    // Cabe un aparte, pero no uno más lo que cobró el turno ya ajustado: pasa una sea cual sea el orden.
    await ajustar({ user_neurons: aparte + FAKE_NEURONS - 1 });
    try {
      const { cliente } = await conSesion();
      const agente = createSupabaseDialogueAgent(cliente as unknown as FunctionsClientLike);
      const respuestas: number[] = [];
      const dos = await Promise.all(
        [0, 1].map(() => motivo(agente.reply(turno).then((r) => respuestas.push(r.remaining)))),
      );
      expect(dos.sort()).toEqual(['ok', 'user-limit']);
      // 200 con 0 turnos es válido: lo que queda no alcanza para un turno típico.
      expect(respuestas).toEqual([0]);
      expect(await motivo(agente.reply(turno))).toBe('user-limit');
    } finally {
      await ajustar({ user_neurons: originales.user_neurons });
    }
  });

  it('con el interruptor Nova usa el nivel del servidor, pide corregirse y luego explica', async () => {
    const { cliente, id } = await conSesion();
    const agente = createSupabaseDialogueAgent(cliente as unknown as FunctionsClientLike);
    expect(await agente.reply(turno)).not.toHaveProperty('step');

    const base = servicio();
    const { error } = await base
      .from('feature_flag_accounts')
      .insert({ key: 'curriculo_nuevo', user_id: id });
    expect(error).toBeNull();
    // El proveedor falso repite el nivel que recibió.
    const pedido = await agente.reply({ ...turno, level: 'a2', userText: `hi ${FAKE_MISTAKE}` });
    expect(pedido).toMatchObject({ step: 'ask' });
    expect(pedido.text).toContain('[A1]');
    expect(pedido).not.toHaveProperty('note');

    const { error: aprobado } = await base.rpc('insert_server_event', {
      p_user_id: id,
      p_type: 'server.level_passed@1',
      p_payload: { level: 'A2' },
    });
    expect(aprobado).toBeNull();
    const intento = await agente.reply({
      ...turno,
      awaiting: true,
      history: [{ role: 'nova', text: pedido.text }],
    });
    expect(intento).toMatchObject({ step: 'none', note: 'Explicación de prueba.' });
    expect(intento.text).toContain('[B1]');
  });

  it('una sesión no puede apartar neuronas por su cuenta', async () => {
    const { cliente, id } = await conSesion();
    const { error } = await cliente.rpc('ai_hold', { p_user: id, p_use: 'nova', p_estimate: {} });
    expect(error).not.toBeNull();
  });
});
