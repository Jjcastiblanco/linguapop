import type { NovaConsent } from '@linguapop/domain';

/** Para qué es el permiso: hablar con Nova o corregir el resumen de un clip. Cada uno se acepta aparte. */
type Purpose = 'nova' | 'summary';

/** Lo que el adaptador usa de supabase-js; las pruebas lo reemplazan por uno falso. */
export type NovaConsentClientLike = {
  rpc(
    fn: `my_${Purpose}_consent` | `accept_${Purpose}_consent` | `withdraw_${Purpose}_consent`,
    args?: { p_version: number },
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

const sinServidor = () => Promise.reject(new Error('Sin servidor de cuentas'));

/** Sin servidor no hay dónde guardar el permiso, y la IA tampoco responde. */
export const unavailableNovaConsent: NovaConsent = {
  accepted: sinServidor,
  accept: sinServidor,
  withdraw: sinServidor,
};

export function createSupabaseNovaConsent(
  client: NovaConsentClientLike,
  purpose: Purpose = 'nova',
): NovaConsent {
  const call = async (...args: Parameters<NovaConsentClientLike['rpc']>): Promise<unknown> => {
    const { data, error } = await client.rpc(...args);
    if (error) throw new Error(error.message);
    return data;
  };
  return {
    async accepted() {
      const version = await call(`my_${purpose}_consent`);
      return typeof version === 'number' ? version : null;
    },
    async accept(version) {
      await call(`accept_${purpose}_consent`, { p_version: version });
    },
    async withdraw() {
      await call(`withdraw_${purpose}_consent`);
    },
  };
}
