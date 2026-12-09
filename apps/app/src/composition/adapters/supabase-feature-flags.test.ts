import { describe, expect, it, vi } from 'vitest';
import {
  createSupabaseFeatureFlags,
  unavailableFeatureFlags,
  type FeatureFlagsClientLike,
} from './supabase-feature-flags';

function cliente(respuesta: { data: unknown; error: { message: string } | null }) {
  const rpc = vi.fn(async () => respuesta);
  return { client: { rpc } as unknown as FeatureFlagsClientLike, rpc };
}

describe('interruptores en Supabase', () => {
  it('pregunta a `feature_enabled` por la clave', async () => {
    const { client, rpc } = cliente({ data: true, error: null });
    const flags = createSupabaseFeatureFlags(client);
    expect(flags.available()).toBe(true);
    expect(await flags.enabled('curriculo_nuevo')).toBe(true);
    expect(rpc).toHaveBeenCalledWith('feature_enabled', { p_key: 'curriculo_nuevo' });
  });

  it('cualquier respuesta que no sea `true` es apagado; un error lanza', async () => {
    expect(
      await createSupabaseFeatureFlags(cliente({ data: null, error: null }).client).enabled('x'),
    ).toBe(false);
    await expect(
      createSupabaseFeatureFlags(
        cliente({ data: null, error: { message: 'caído' } }).client,
      ).enabled('x'),
    ).rejects.toThrow('caído');
  });

  it('sin servidor no está disponible y no responde', async () => {
    expect(unavailableFeatureFlags.available()).toBe(false);
    await expect(unavailableFeatureFlags.enabled('x')).rejects.toThrow();
  });
});
