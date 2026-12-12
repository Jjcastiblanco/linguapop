import type { ClientVersionRemote } from '@linguapop/domain';

/** Lo que el adaptador usa de supabase-js; las pruebas lo reemplazan por uno falso. */
export type ClientVersionClientLike = {
  rpc(fn: 'min_client_version'): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

/** Sin servidor: no hay a quién preguntar; la app usa la última mínima guardada. */
export const unavailableClientVersion: ClientVersionRemote = {
  available: () => false,
  minimum: () => Promise.reject(new Error('Sin servidor de versión mínima')),
};

export function createSupabaseClientVersion(client: ClientVersionClientLike): ClientVersionRemote {
  return {
    available: () => true,
    async minimum() {
      const { data, error } = await client.rpc('min_client_version');
      if (error) throw new Error(error.message);
      return typeof data === 'number' && Number.isInteger(data) ? data : null;
    },
  };
}
