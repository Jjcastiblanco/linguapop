import type { NovaConsent } from '@linguapop/domain';

/** Lo que el adaptador usa de supabase-js; las pruebas lo reemplazan por uno falso. */
export type NovaConsentClientLike = {
  rpc(
    fn: 'my_nova_consent' | 'accept_nova_consent' | 'withdraw_nova_consent',
    args?: { p_version: number },
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

const sinServidor = () => Promise.reject(new Error('Sin servidor de cuentas'));

/** Sin servidor no hay dónde guardar el permiso, y Nova tampoco responde. */
export const unavailableNovaConsent: NovaConsent = {
  accepted: sinServidor,
  accept: sinServidor,
  withdraw: sinServidor,
};

export function createSupabaseNovaConsent(client: NovaConsentClientLike): NovaConsent {
  const call = async (...args: Parameters<NovaConsentClientLike['rpc']>): Promise<unknown> => {
    const { data, error } = await client.rpc(...args);
    if (error) throw new Error(error.message);
    return data;
  };
  return {
    async accepted() {
      const version = await call('my_nova_consent');
      return typeof version === 'number' ? version : null;
    },
    async accept(version) {
      await call('accept_nova_consent', { p_version: version });
    },
    async withdraw() {
      await call('withdraw_nova_consent');
    },
  };
}
