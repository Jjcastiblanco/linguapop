import { describe, expect, it, vi } from 'vitest';
import {
  createSupabaseNovaConsent,
  unavailableNovaConsent,
  type NovaConsentClientLike,
} from './supabase-nova-consent';

function cliente(respuesta: { data: unknown; error: { message: string } | null }) {
  const rpc = vi.fn(async () => respuesta);
  return { client: { rpc } as unknown as NovaConsentClientLike, rpc };
}

describe('consentimiento de Nova en Supabase', () => {
  it('lee la versión aceptada; cualquier otra respuesta es que no hay', async () => {
    const { client, rpc } = cliente({ data: 2, error: null });
    expect(await createSupabaseNovaConsent(client).accepted()).toBe(2);
    expect(rpc).toHaveBeenCalledWith('my_nova_consent');
    expect(
      await createSupabaseNovaConsent(cliente({ data: null, error: null }).client).accepted(),
    ).toBeNull();
  });

  it('acepta la versión mostrada y retira', async () => {
    const { client, rpc } = cliente({ data: null, error: null });
    const consent = createSupabaseNovaConsent(client);
    await consent.accept(3);
    expect(rpc).toHaveBeenLastCalledWith('accept_nova_consent', { p_version: 3 });
    await consent.withdraw();
    expect(rpc).toHaveBeenLastCalledWith('withdraw_nova_consent');
  });

  it('un error de la base o la falta de servidor lanzan', async () => {
    const caido = createSupabaseNovaConsent(
      cliente({ data: null, error: { message: 'caído' } }).client,
    );
    for (const consent of [caido, unavailableNovaConsent]) {
      await expect(consent.accepted()).rejects.toThrow();
      await expect(consent.accept(1)).rejects.toThrow();
      await expect(consent.withdraw()).rejects.toThrow();
    }
  });
});
