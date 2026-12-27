import {
  DialogueAgentError,
  type DialogueAgent,
  type DialogueFailure,
  type DialogueMessage,
} from '@linguapop/domain';

/** Topes de la función `nova`: el adaptador recorta el historial para no recibir un 400 por él. */
export const NOVA_MAX_USER_TEXT = 300;
export const NOVA_MAX_HISTORY = 10;
export const NOVA_MAX_HISTORY_TEXT = 600;

export type InvokeError = { name?: string; context?: unknown };

/** Lo que el adaptador usa de supabase-js; las pruebas lo reemplazan por uno falso. */
export type FunctionsClientLike = {
  functions: {
    invoke(
      name: 'nova' | 'resumen',
      options: { body: Record<string, unknown> },
    ): PromiseLike<{ data: unknown; error: InvokeError | null }>;
  };
};

/** Sin servidor configurado Nova no conversa fuera del guion. */
export const unavailableDialogueAgent: DialogueAgent = {
  reply: async () => {
    throw new DialogueAgentError('unavailable');
  },
};

async function failureFrom(error: InvokeError): Promise<DialogueFailure> {
  if (error.name === 'FunctionsFetchError') return 'network';
  const res = error.context as Partial<Pick<Response, 'status' | 'json'>> | undefined;
  if (error.name !== 'FunctionsHttpError' || typeof res?.status !== 'number') return 'unavailable';
  switch (res.status) {
    case 401:
      return 'signed-out';
    case 403:
      return 'consent';
    case 400:
      return 'invalid';
    case 429: {
      const body = (await Promise.resolve()
        .then(() => res.json?.())
        .catch(() => null)) as { reason?: unknown } | null;
      return body?.reason === 'global' ? 'global-limit' : 'user-limit';
    }
    default:
      return 'unavailable';
  }
}

/**
 * Nova con IA a través de la función `nova` de Supabase (AD-9). `functions.invoke` manda el JWT de la sesión;
 * sin sesión manda solo la clave anónima y la función responde 401. Ninguna clave del proveedor pasa por aquí.
 */
export function createSupabaseDialogueAgent(client: FunctionsClientLike): DialogueAgent {
  return {
    async reply({ topicId, level, history, userText, awaiting, language }) {
      const text = userText.trim();
      if (!text || text.length > NOVA_MAX_USER_TEXT) throw new DialogueAgentError('invalid');
      const recent: DialogueMessage[] = history
        .slice(-NOVA_MAX_HISTORY)
        .map((m) => ({ role: m.role, text: m.text.slice(0, NOVA_MAX_HISTORY_TEXT) }));
      let result: { data: unknown; error: InvokeError | null };
      try {
        result = await client.functions.invoke('nova', {
          body: { topicId, level, history: recent, userText: text, awaiting, language },
        });
      } catch {
        throw new DialogueAgentError('network');
      }
      if (result.error) throw new DialogueAgentError(await failureFrom(result.error));
      const data = result.data as Partial<
        Record<'text' | 'remaining' | 'step' | 'note', unknown>
      > | null;
      if (
        !data ||
        typeof data.text !== 'string' ||
        !data.text.trim() ||
        typeof data.remaining !== 'number'
      ) {
        throw new DialogueAgentError('unavailable');
      }
      return {
        text: data.text,
        remaining: data.remaining,
        ...(data.step === 'ask' || data.step === 'none' ? { step: data.step } : {}),
        ...(typeof data.note === 'string' && data.note.trim() ? { note: data.note } : {}),
      };
    },
  };
}
