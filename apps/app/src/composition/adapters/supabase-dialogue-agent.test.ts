import { DialogueAgentError, type DialogueFailure } from '@linguapop/domain';
import { describe, expect, it, vi } from 'vitest';
import {
  createSupabaseDialogueAgent,
  unavailableDialogueAgent,
  type FunctionsClientLike,
} from './supabase-dialogue-agent';

type Resultado = { data: unknown; error: { name?: string; context?: unknown } | null };

function clienteFalso(resultado: Resultado | Error) {
  const invoke = vi.fn(async (_name: 'nova', _opciones: { body: Record<string, unknown> }) => {
    if (resultado instanceof Error) throw resultado;
    return resultado;
  });
  const cliente: FunctionsClientLike = { functions: { invoke } };
  return { cliente, invoke };
}

const http = (status: number, body: unknown = {}) => ({
  data: null,
  error: { name: 'FunctionsHttpError', context: new Response(JSON.stringify(body), { status }) },
});

const pedir = (
  cliente: FunctionsClientLike,
  extra: Partial<{ history: { role: 'user' | 'nova'; text: string }[]; userText: string }> = {},
) =>
  createSupabaseDialogueAgent(cliente).reply({
    topicId: 't-presentarse',
    level: 'a1',
    history: [],
    userText: ' hello ',
    awaiting: false,
    language: 'es',
    ...extra,
  });

async function fallo(promesa: Promise<unknown>): Promise<DialogueFailure> {
  const e = await promesa.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DialogueAgentError);
  return (e as DialogueAgentError).reason;
}

describe('Nova con IA sobre la función de Supabase', () => {
  it('invoca `nova` con el tema, el nivel, el historial y el texto, y devuelve la respuesta', async () => {
    const { cliente, invoke } = clienteFalso({ data: { text: 'Hi!', remaining: 19 }, error: null });
    expect(await pedir(cliente)).toEqual({ text: 'Hi!', remaining: 19 });
    expect(invoke).toHaveBeenCalledWith('nova', {
      body: {
        topicId: 't-presentarse',
        level: 'a1',
        history: [],
        userText: 'hello',
        awaiting: false,
        language: 'es',
      },
    });
  });

  it('pasa el paso y la explicación del currículo nuevo, y descarta los que no entiende', async () => {
    const con = (data: object) => pedir(clienteFalso({ data, error: null }).cliente);
    const base = { text: 'Hi!', remaining: 3 };
    expect(await con({ ...base, step: 'ask' })).toEqual({ ...base, step: 'ask' });
    expect(await con({ ...base, step: 'none', note: 'Porque sí.' })).toEqual({
      ...base,
      step: 'none',
      note: 'Porque sí.',
    });
    expect(await con({ ...base, step: 'otro', note: 7 })).toEqual(base);
  });

  it('recorta el historial a los 10 últimos mensajes de hasta 600 caracteres', async () => {
    const { cliente, invoke } = clienteFalso({ data: { text: 'Hi!', remaining: 3 }, error: null });
    const history = Array.from({ length: 14 }, (_, i) => ({
      role: (i % 2 ? 'nova' : 'user') as 'user' | 'nova',
      text: `${i}`.padEnd(700, 'x'),
    }));
    await pedir(cliente, { history });
    const enviado = invoke.mock.calls[0]![1].body.history as { text: string }[];
    expect(enviado).toHaveLength(10);
    expect(enviado[0]!.text.startsWith('4')).toBe(true);
    expect(enviado.every((m) => m.text.length === 600)).toBe(true);
  });

  it('un texto vacío o de más de 300 no se envía', async () => {
    const { cliente, invoke } = clienteFalso({ data: { text: 'Hi!', remaining: 3 }, error: null });
    expect(await fallo(pedir(cliente, { userText: '   ' }))).toBe('invalid');
    expect(await fallo(pedir(cliente, { userText: 'a'.repeat(301) }))).toBe('invalid');
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    [http(401), 'signed-out'],
    [http(403, { error: 'consent' }), 'consent'],
    [http(429, { error: 'limit', reason: 'user' }), 'user-limit'],
    [http(429, { error: 'limit', reason: 'global' }), 'global-limit'],
    [http(400), 'invalid'],
    [http(503), 'unavailable'],
    [http(500), 'unavailable'],
    [
      { data: null, error: { name: 'FunctionsFetchError', context: new TypeError('red') } },
      'network',
    ],
    [{ data: null, error: { name: 'FunctionsRelayError' } }, 'unavailable'],
    [{ data: { text: '', remaining: 3 }, error: null }, 'unavailable'],
    [{ data: { text: 'Hi' }, error: null }, 'unavailable'],
  ] as [Resultado, DialogueFailure][])(
    'traduce la respuesta a un error tipado (%#)',
    async (r, motivo) => {
      expect(await fallo(pedir(clienteFalso(r).cliente))).toBe(motivo);
    },
  );

  it('una excepción del cliente es falta de red', async () => {
    expect(await fallo(pedir(clienteFalso(new TypeError('Failed to fetch')).cliente))).toBe(
      'network',
    );
  });

  it('sin servidor Nova no está disponible', async () => {
    expect(
      await fallo(
        unavailableDialogueAgent.reply({
          topicId: 't',
          level: 'a1',
          history: [],
          userText: 'hi',
          awaiting: false,
          language: 'es',
        }),
      ),
    ).toBe('unavailable');
  });
});
