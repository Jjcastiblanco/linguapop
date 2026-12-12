import { describe, expect, it, vi } from 'vitest';
import {
  createSupabaseClientVersion,
  unavailableClientVersion,
  type ClientVersionClientLike,
} from './supabase-client-version';

function cliente(respuesta: { data: unknown; error: { message: string } | null }) {
  const rpc = vi.fn(async () => respuesta);
  return { client: { rpc } as unknown as ClientVersionClientLike, rpc };
}

describe('versión mínima en Supabase', () => {
  it('pregunta a `min_client_version`', async () => {
    const { client, rpc } = cliente({ data: 2, error: null });
    const remote = createSupabaseClientVersion(client);
    expect(remote.available()).toBe(true);
    expect(await remote.minimum()).toBe(2);
    expect(rpc).toHaveBeenCalledWith('min_client_version');
  });

  it('una respuesta que no es un entero es `null`; un error lanza', async () => {
    for (const data of [null, '2', 1.5, true]) {
      expect(
        await createSupabaseClientVersion(cliente({ data, error: null }).client).minimum(),
      ).toBe(null);
    }
    await expect(
      createSupabaseClientVersion(
        cliente({ data: null, error: { message: 'caído' } }).client,
      ).minimum(),
    ).rejects.toThrow('caído');
  });

  it('sin servidor no está disponible y no responde', async () => {
    expect(unavailableClientVersion.available()).toBe(false);
    await expect(unavailableClientVersion.minimum()).rejects.toThrow();
  });
});
