import type { FeatureFlags } from '@linguapop/domain';

/** Lo que el adaptador usa de supabase-js; las pruebas lo reemplazan por uno falso. */
export type FeatureFlagsClientLike = {
  rpc(
    fn: 'feature_enabled',
    args: { p_key: string },
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

/** Sin servidor: no hay a quién preguntar; la app usa el último valor guardado. */
export const unavailableFeatureFlags: FeatureFlags = {
  available: () => false,
  enabled: () => Promise.reject(new Error('Sin servidor de interruptores')),
};

export function createSupabaseFeatureFlags(client: FeatureFlagsClientLike): FeatureFlags {
  return {
    available: () => true,
    async enabled(key) {
      const { data, error } = await client.rpc('feature_enabled', { p_key: key });
      if (error) throw new Error(error.message);
      return data === true;
    },
  };
}
