import { createClient } from '@supabase/supabase-js';
import { SummaryReviewError } from '@linguapop/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SUMMARY_CONSENT_VERSION } from '../../screens/legal/legal-content';
import type { FunctionsClientLike } from './supabase-dialogue-agent';
import { createSupabaseNovaConsent, type NovaConsentClientLike } from './supabase-nova-consent';
import { createSupabaseSummaryReviewer } from './supabase-summary-reviewer';

// Contra Supabase local con la función `resumen` y `IA_PROVIDER=fake`, como `nova.integration.test.ts`: se corre con
// `pnpm db:test:auth` (y en el CI, job database). Sin las variables se omite.
const url = process.env.SUPABASE_TEST_URL;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_KEY;

const TEXTO = 'Mark is the new neighbor and he went to the shop today';
const AJUSTES = 'budget_neurons, summary_neurons, summary_user_neurons';

describe.skipIf(!url || !anonKey || !serviceKey)('función resumen contra Supabase local', () => {
  const servicio = () => createClient(url!, serviceKey!, { auth: { persistSession: false } });
  let originales: Record<string, number>;

  async function ajustar(cambios: Record<string, number>) {
    const { error } = await servicio().from('ai_settings').update(cambios).eq('singleton', true);
    expect(error).toBeNull();
  }

  beforeAll(async () => {
    const { data, error } = await servicio().from('ai_settings').select(AJUSTES).single();
    expect(error).toBeNull();
    originales = data as unknown as Record<string, number>;
    await ajustar({ budget_neurons: 1_000_000, summary_neurons: 500_000 });
  });
  afterAll(async () => {
    if (originales) await ajustar(originales);
  });

  /** Una cuenta nueva, con el currículo nuevo y el aviso aceptado salvo que se pida lo contrario. */
  async function cuenta({ curriculo = true, acepta = true } = {}) {
    const cliente = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const { data, error } = await cliente.auth.signUp({
      email: `resumen-${crypto.randomUUID()}@prueba.test`,
      password: 'secreto-123',
    });
    expect(error).toBeNull();
    const id = data.user!.id;
    if (curriculo) {
      const alta = await servicio()
        .from('feature_flag_accounts')
        .insert({ key: 'curriculo_nuevo', user_id: id });
      expect(alta.error).toBeNull();
    }
    const permiso = createSupabaseNovaConsent(
      cliente as unknown as NovaConsentClientLike,
      'summary',
    );
    if (acepta) await permiso.accept(SUMMARY_CONSENT_VERSION);
    const revisor = createSupabaseSummaryReviewer(cliente as unknown as FunctionsClientLike);
    return {
      id,
      permiso,
      revisar: (text = TEXTO) => revisor.review({ text, language: 'es' }),
    };
  }
  const motivo = (p: Promise<unknown>) =>
    p.then(
      () => 'ok',
      (e: unknown) => (e instanceof SummaryReviewError ? e.reason : String(e)),
    );
  const uso = async (id: string) => {
    const { data } = await servicio().from('ai_usage').select('use, used').eq('user_id', id);
    return data;
  };

  it('marca el error con su pista y cuenta en el fondo del resumen', async () => {
    const { id, revisar } = await cuenta();
    const texto = `${TEXTO} [[error]]`;
    expect(await revisar(texto)).toEqual({
      danger: false,
      mistakes: [
        {
          start: texto.indexOf('error'),
          wrong: 'error',
          correct: 'forma correcta',
          hint: 'Pista de prueba.',
        },
      ],
    });
    expect(await uso(id)).toEqual([{ use: 'resumen', used: 13 }]);
  });

  it('sin el currículo nuevo o sin el aviso se rechaza sin gastar IA', async () => {
    const sinFlag = await cuenta({ curriculo: false });
    expect(await motivo(sinFlag.revisar())).toBe('closed');
    const sinAviso = await cuenta({ acepta: false });
    expect(await motivo(sinAviso.revisar())).toBe('consent');
    expect([await uso(sinFlag.id), await uso(sinAviso.id)]).toEqual([[], []]);
  });

  it('retirar el aviso cierra la corrección', async () => {
    const { permiso, revisar } = await cuenta();
    expect(await motivo(revisar())).toBe('ok');
    await permiso.withdraw();
    expect(await motivo(revisar())).toBe('consent');
  });

  it('sin cuota de la persona responde 429, y sin sesión 401', async () => {
    const { revisar } = await cuenta();
    await ajustar({ summary_user_neurons: 0 });
    expect(await motivo(revisar())).toBe('user-limit');
    await ajustar({ summary_user_neurons: originales.summary_user_neurons! });
    const anonimo = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const revisor = createSupabaseSummaryReviewer(anonimo as unknown as FunctionsClientLike);
    expect(await motivo(revisor.review({ text: TEXTO, language: 'es' }))).toBe('signed-out');
  });
});
