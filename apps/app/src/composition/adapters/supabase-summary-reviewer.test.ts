import { SummaryReviewError } from '@linguapop/domain';
import { describe, expect, it, vi } from 'vitest';
import type { FunctionsClientLike } from './supabase-dialogue-agent';
import {
  createSupabaseSummaryReviewer,
  unavailableSummaryReviewer,
} from './supabase-summary-reviewer';

const TEXTO = 'Mark is the new neighbor and he have went to the shop today.';
const ERROR = { start: TEXTO.indexOf('have went'), wrong: 'have went', correct: 'went' };

function con(respuesta: { data?: unknown; error?: unknown } | Error) {
  const invoke = vi.fn(async () => {
    if (respuesta instanceof Error) throw respuesta;
    return { data: null, error: null, ...respuesta };
  });
  const reviewer = createSupabaseSummaryReviewer({
    functions: { invoke },
  } as unknown as FunctionsClientLike);
  return { invoke, pedir: (text = TEXTO) => reviewer.review({ text, language: 'es' }) };
}
const http = (status: number, body: unknown = {}) => ({
  error: { name: 'FunctionsHttpError', context: { status, json: async () => body } },
});
const motivo = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof SummaryReviewError ? e.reason : 'otro'),
  );

describe('revisión de resúmenes por la función', () => {
  it('manda solo el texto y el idioma, y devuelve los errores', async () => {
    const { invoke, pedir } = con({
      data: {
        danger: false,
        mistakes: [
          { ...ERROR, hint: 'Una pista.' },
          { ...ERROR, hint: ' ' },
        ],
      },
    });
    expect(await pedir()).toEqual({
      danger: false,
      mistakes: [{ ...ERROR, hint: 'Una pista.' }, ERROR],
    });
    expect(invoke).toHaveBeenCalledWith('resumen', { body: { text: TEXTO, language: 'es' } });
  });

  it('descarta lo que no está escrito ahí o no cambia nada', async () => {
    const { pedir } = con({
      data: {
        danger: false,
        mistakes: [
          { ...ERROR, start: 0 },
          { start: 0, wrong: 'Mark', correct: 'mark' },
          { start: 0 },
          null,
        ],
      },
    });
    expect(await pedir()).toEqual({ danger: false, mistakes: [] });
  });

  it.each([
    [http(401), 'signed-out'],
    [http(403, { error: 'consent' }), 'consent'],
    [http(403, { error: 'flag' }), 'closed'],
    [http(400), 'invalid'],
    [http(429, { reason: 'user' }), 'user-limit'],
    [http(429, { reason: 'global' }), 'global-limit'],
    [http(503), 'unavailable'],
    [{ error: { name: 'FunctionsFetchError' } }, 'network'],
    [new Error('sin red'), 'network'],
    [{ data: { danger: 'no' } }, 'unavailable'],
  ])('falla %#: %s', async (respuesta, esperado) => {
    expect(await motivo(con(respuesta).pedir())).toBe(esperado);
  });

  it('un texto corto o muy largo ni se envía; sin servidor no hay revisión', async () => {
    const { invoke, pedir } = con({ data: {} });
    expect(await motivo(pedir('too short'))).toBe('invalid');
    expect(await motivo(pedir('word '.repeat(200)))).toBe('invalid');
    expect(invoke).not.toHaveBeenCalled();
    expect(await motivo(unavailableSummaryReviewer.review({ text: TEXTO, language: 'es' }))).toBe(
      'unavailable',
    );
  });
});
