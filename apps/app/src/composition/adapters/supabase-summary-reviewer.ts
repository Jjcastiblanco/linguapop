import {
  MAX_SUMMARY_CHARS,
  MIN_SUMMARY_WORDS,
  SummaryReviewError,
  fixesMistake,
  summaryWordCount,
  type SummaryFailure,
  type SummaryMistake,
  type SummaryReviewer,
} from '@linguapop/domain';
import type { FunctionsClientLike, InvokeError } from './supabase-dialogue-agent';

/** Sin servidor configurado no hay quien revise. */
export const unavailableSummaryReviewer: SummaryReviewer = {
  review: async () => {
    throw new SummaryReviewError('unavailable');
  },
};

async function failureFrom(error: InvokeError): Promise<SummaryFailure> {
  if (error.name === 'FunctionsFetchError') return 'network';
  const res = error.context as Partial<Pick<Response, 'status' | 'json'>> | undefined;
  if (error.name !== 'FunctionsHttpError' || typeof res?.status !== 'number') return 'unavailable';
  const body = (await Promise.resolve()
    .then(() => res.json?.())
    .catch(() => null)) as { error?: unknown; reason?: unknown } | null;
  switch (res.status) {
    case 401:
      return 'signed-out';
    case 403:
      return body?.error === 'consent' ? 'consent' : 'closed';
    case 400:
      return 'invalid';
    case 429:
      return body?.reason === 'global' ? 'global-limit' : 'user-limit';
    default:
      return 'unavailable';
  }
}

/** El error si de verdad está escrito en el texto y corregirlo cambia algo; `null` si no. */
function readMistake(value: unknown, text: string): SummaryMistake | null {
  const { start, wrong, correct, hint } = (value ?? {}) as Record<string, unknown>;
  if (typeof start !== 'number' || typeof wrong !== 'string' || typeof correct !== 'string') {
    return null;
  }
  if (!wrong || !correct.trim() || text.slice(start, start + wrong.length) !== wrong) return null;
  if (fixesMistake(wrong, correct)) return null;
  return {
    start,
    wrong,
    correct,
    ...(typeof hint === 'string' && hint.trim() ? { hint } : {}),
  };
}

/** Revisión de resúmenes por la función `resumen` de Supabase; `functions.invoke` manda el JWT de la sesión. */
export function createSupabaseSummaryReviewer(client: FunctionsClientLike): SummaryReviewer {
  return {
    async review({ text, language }) {
      if (text.length > MAX_SUMMARY_CHARS || summaryWordCount(text) < MIN_SUMMARY_WORDS) {
        throw new SummaryReviewError('invalid');
      }
      let result: { data: unknown; error: InvokeError | null };
      try {
        result = await client.functions.invoke('resumen', { body: { text, language } });
      } catch {
        throw new SummaryReviewError('network');
      }
      if (result.error) throw new SummaryReviewError(await failureFrom(result.error));
      const data = result.data as { danger?: unknown; mistakes?: unknown } | null;
      if (typeof data?.danger !== 'boolean' || !Array.isArray(data.mistakes)) {
        throw new SummaryReviewError('unavailable');
      }
      return {
        danger: data.danger,
        mistakes: data.mistakes
          .map((m) => readMistake(m, text))
          .filter((m): m is SummaryMistake => m !== null),
      };
    },
  };
}
