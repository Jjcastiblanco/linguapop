import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CHAT_MODEL,
  DEFAULT_RATES,
  FAKE_AUDIO_SECONDS,
  FAKE_FAILURE_MARKER,
  FAKE_MISTAKE_MARKER,
  FAKE_NOTE,
  FAKE_REPLY,
  NOVA_JSON_KEY,
  FAKE_RUBRIC,
  FAKE_SILENCE_MARKER,
  FAKE_TRANSCRIPT,
  FAKE_USAGE,
  NO_USAGE,
  WHISPER_MODEL,
  chat,
  chatJson,
  estimateInput,
  fakeProvider,
  modelFromEnv,
  neuronsFor,
  providerFromEnv,
  transcribe,
  usageJson,
  workersAiProvider,
  type AiProvider,
  type ChatReply,
} from './ia';

const MENSAJES = [
  { role: 'system' as const, content: 'abcd' },
  { role: 'user' as const, content: 'hello' },
];
const USO = { inputTokens: 100, outputTokens: 10, audioSeconds: 0 };

/** Proveedor de prueba que contesta, en orden, lo de `respuestas` (un `Error` falla). */
function proveedor(...respuestas: (ChatReply | Error | 'cuelga')[]) {
  const chatFn = vi.fn(async (_m: unknown, o: { signal: AbortSignal; json?: boolean }) => {
    const r = respuestas.shift();
    if (r === 'cuelga') {
      return new Promise<ChatReply>((_, reject) =>
        o.signal.addEventListener('abort', () => reject(new Error('abortada'))),
      );
    }
    if (!r || r instanceof Error) throw r ?? new Error('sin respuesta');
    return r;
  });
  const p: AiProvider = { chat: chatFn, transcribe: async () => ({ text: '', seconds: 0 }) };
  return { p, chatFn };
}

describe('cuentas', () => {
  it('neuronas con las tarifas del spike, hacia arriba', () => {
    expect(neuronsFor(FAKE_USAGE)).toBe(13);
    expect(neuronsFor({ inputTokens: 1000, outputTokens: 150, audioSeconds: 0 })).toBe(58);
    expect(neuronsFor({ inputTokens: 0, outputTokens: 0, audioSeconds: 60 })).toBe(47);
    expect(neuronsFor(NO_USAGE)).toBe(0);
  });

  it('entrada estimada: caracteres / 4 hacia arriba', () => {
    expect(estimateInput(MENSAJES)).toBe(3);
    expect(estimateInput([])).toBe(0);
  });

  it('el uso viaja a la base con los nombres de SQL, entero y sin negativos', () => {
    expect(usageJson({ inputTokens: 10.4, outputTokens: -3, audioSeconds: 1.2 })).toEqual({
      input_tokens: 10,
      output_tokens: 0,
      audio_seconds: 2,
    });
  });

  it('las tarifas son las de ai_settings en la migración', () => {
    const sql = readFileSync(
      join(import.meta.dirname, '../../migrations/20261215000000_presupuesto_ia.sql'),
      'utf8',
    );
    const valores = /\) values \((\d+), (\d+), (\d+), ([\d.]+), ([\d.]+), ([\d.]+)\);/.exec(sql)!;
    expect(valores.slice(1).map(Number)).toEqual([
      9000,
      2500,
      80,
      DEFAULT_RATES.inputPerMillion,
      DEFAULT_RATES.outputPerMillion,
      DEFAULT_RATES.whisperPerMinute,
    ]);
  });
});

describe('chat', () => {
  it('devuelve el texto y el uso que reporta el proveedor', async () => {
    const { p, chatFn } = proveedor({ content: '  Hi!  ', usage: USO });
    expect(await chat(p, MENSAJES, { maxTokens: 50, timeoutMs: 100 })).toEqual({
      ok: true,
      text: 'Hi!',
      usage: USO,
    });
    expect(chatFn.mock.calls[0]![1]).toMatchObject({ maxTokens: 50, json: undefined });
  });

  it('sin uso del proveedor lo estima por caracteres', async () => {
    const { p } = proveedor({ content: 'abcdefgh', usage: null });
    expect(await chat(p, MENSAJES, { maxTokens: 50, timeoutMs: 100 })).toEqual({
      ok: true,
      text: 'abcdefgh',
      usage: { inputTokens: 3, outputTokens: 2, audioSeconds: 0 },
    });
  });

  it.each([
    ['falla', new Error('500')],
    ['tarda más del tope', 'cuelga' as const],
  ])('si el proveedor %s: falla sin uso', async (_n, r) => {
    const { p } = proveedor(r);
    expect(await chat(p, MENSAJES, { maxTokens: 50, timeoutMs: 20 })).toEqual({
      ok: false,
      usage: NO_USAGE,
    });
  });

  it('una respuesta vacía falla, con el uso que cobró', async () => {
    const { p } = proveedor({ content: '  ', usage: USO });
    expect(await chat(p, MENSAJES, { maxTokens: 50, timeoutMs: 100 })).toEqual({
      ok: false,
      usage: USO,
    });
  });
});

describe('chat en modo JSON', () => {
  it('pide JSON y lo devuelve', async () => {
    const { p, chatFn } = proveedor({ content: '{"task": 80}', usage: USO });
    expect(await chatJson(p, MENSAJES, { maxTokens: 200, timeoutMs: 100 })).toEqual({
      ok: true,
      value: { task: 80 },
      usage: USO,
    });
    expect(chatFn.mock.calls[0]![1]).toMatchObject({ json: true });
  });

  it('acepta el objeto ya leído por el proveedor', async () => {
    const { p } = proveedor({ content: { task: 80 }, usage: USO });
    expect(await chatJson(p, MENSAJES, { maxTokens: 200, timeoutMs: 100 })).toMatchObject({
      ok: true,
      value: { task: 80 },
    });
  });

  it('con una respuesta que no es JSON reintenta una vez y suma el uso', async () => {
    const { p, chatFn } = proveedor(
      { content: 'not json', usage: USO },
      { content: '{"task": 70}', usage: USO },
    );
    expect(await chatJson(p, MENSAJES, { maxTokens: 200, timeoutMs: 100 })).toEqual({
      ok: true,
      value: { task: 70 },
      usage: { inputTokens: 200, outputTokens: 20, audioSeconds: 0 },
    });
    expect(chatFn).toHaveBeenCalledTimes(2);
  });

  it('tras el reintento falla, sin un tercer intento', async () => {
    const { p, chatFn } = proveedor(
      { content: 'nope', usage: USO },
      { content: '{"task": 500}', usage: USO },
      { content: '{"task": 1}', usage: USO },
    );
    const r = await chatJson(p, MENSAJES, {
      maxTokens: 200,
      timeoutMs: 100,
      accept: (v) => (v as { task: number }).task <= 100,
    });
    expect(r).toEqual({
      ok: false,
      usage: { inputTokens: 200, outputTokens: 20, audioSeconds: 0 },
    });
    expect(chatFn).toHaveBeenCalledTimes(2);
  });
});

describe('chat en modo JSON sin respuesta', () => {
  it.each([
    ['falla', new Error('500')],
    ['tarda más del tope', 'cuelga' as const],
  ])('si el proveedor %s: falla con una sola llamada', async (_n, r) => {
    const { p, chatFn } = proveedor(r, { content: '{"task": 70}', usage: USO });
    expect(await chatJson(p, MENSAJES, { maxTokens: 200, timeoutMs: 20 })).toEqual({
      ok: false,
      usage: NO_USAGE,
    });
    expect(chatFn).toHaveBeenCalledTimes(1);
  });
});

describe('Whisper', () => {
  it('cobra por los segundos de audio', async () => {
    const p: AiProvider = {
      chat: async () => ({ content: '', usage: null }),
      transcribe: async () => ({ text: ' hello ', seconds: 12.5 }),
    };
    expect(await transcribe(p, new Uint8Array([1]), { timeoutMs: 100 })).toEqual({
      ok: true,
      text: 'hello',
      usage: { inputTokens: 0, outputTokens: 0, audioSeconds: 12.5 },
    });
  });

  it('sin texto no es falla: transcribió y no se oyó nada', async () => {
    const vacio: AiProvider = {
      chat: async () => ({ content: '', usage: null }),
      transcribe: async () => ({ text: '', seconds: 3 }),
    };
    expect(await transcribe(vacio, new Uint8Array(), { timeoutMs: 100 })).toEqual({
      ok: true,
      text: '',
      usage: { inputTokens: 0, outputTokens: 0, audioSeconds: 3 },
    });
  });

  it('al pasar el tope falla cobrando lo estimado por el tamaño (hasta 60 s); con error, nada', async () => {
    const cuelga: AiProvider = {
      chat: async () => ({ content: '', usage: null }),
      transcribe: () => new Promise(() => undefined),
    };
    for (const [bytes, segundos] of [
      [0, 1],
      [40_000, 10],
      [1_000_000, 60],
    ] as const) {
      expect(await transcribe(cuelga, new Uint8Array(bytes), { timeoutMs: 10 })).toEqual({
        ok: false,
        usage: { inputTokens: 0, outputTokens: 0, audioSeconds: segundos },
      });
    }
    const roto: AiProvider = {
      ...cuelga,
      transcribe: async () => {
        throw new Error('500');
      },
    };
    expect(await transcribe(roto, new Uint8Array(), { timeoutMs: 100 })).toEqual({
      ok: false,
      usage: NO_USAGE,
    });
  });

  it('si el proveedor no dice la duración, la estima', async () => {
    const p: AiProvider = {
      chat: async () => ({ content: '', usage: null }),
      transcribe: async () => ({ text: 'hi', seconds: 0 }),
    };
    expect(await transcribe(p, new Uint8Array(8_000), { timeoutMs: 100 })).toMatchObject({
      usage: { audioSeconds: 2 },
    });
  });
});

describe('proveedores', () => {
  it('el falso responde con uso fijo, también en JSON y en Whisper', async () => {
    const signal = new AbortController().signal;
    expect(await fakeProvider.chat([], { maxTokens: 1, signal })).toEqual({
      content: FAKE_REPLY,
      usage: FAKE_USAGE,
    });
    expect(await chatJson(fakeProvider, [], { maxTokens: 1, timeoutMs: 100 })).toMatchObject({
      ok: true,
    });
    expect(await fakeProvider.transcribe(new Uint8Array(), { signal })).toEqual({
      text: FAKE_TRANSCRIPT,
      seconds: FAKE_AUDIO_SECONDS,
    });
  });

  it('el falso devuelve la rúbrica en JSON y falla con el marcador', async () => {
    const signal = new AbortController().signal;
    expect(await fakeProvider.chat([], { maxTokens: 1, signal, json: true })).toEqual({
      content: { ...FAKE_RUBRIC },
      usage: FAKE_USAGE,
    });
    await expect(
      fakeProvider.chat([{ role: 'user', content: `hola ${FAKE_FAILURE_MARKER}` }], {
        maxTokens: 1,
        signal,
      }),
    ).rejects.toThrow();
  });

  it('el falso responde un turno de Nova por nivel cuando las instrucciones lo piden', async () => {
    const signal = new AbortController().signal;
    const turno = (texto: string) =>
      fakeProvider.chat(
        [
          { role: 'system', content: `CEFR level: B1. ${NOVA_JSON_KEY}` },
          { role: 'user', content: texto },
        ],
        { maxTokens: 1, signal, json: true },
      );
    expect((await turno('hi')).content).toMatchObject({
      safe: true,
      mistake: '',
      note: FAKE_NOTE,
      reply: `${FAKE_REPLY} [B1]`,
    });
    expect((await turno(FAKE_MISTAKE_MARKER)).content).toMatchObject({
      safe: true,
      mistake: 'error',
    });
  });

  it('el falso entiende marcas en los bytes del audio: silencio y falla', async () => {
    const signal = new AbortController().signal;
    const bytes = (s: string) => new TextEncoder().encode(`webm ${s} audio`);
    expect(await fakeProvider.transcribe(bytes(FAKE_SILENCE_MARKER), { signal })).toEqual({
      text: '',
      seconds: FAKE_AUDIO_SECONDS,
    });
    await expect(fakeProvider.transcribe(bytes(FAKE_FAILURE_MARKER), { signal })).rejects.toThrow();
  });

  it('el nombre del modelo sale del mismo entorno que el proveedor', () => {
    expect(modelFromEnv((n) => ({ IA_PROVIDER: 'fake' })[n], 'EXAM_MODEL')).toBe('fake');
    expect(modelFromEnv((n) => ({ EXAM_MODEL: '@cf/x/y' })[n], 'EXAM_MODEL')).toBe('@cf/x/y');
    expect(modelFromEnv(() => undefined, 'EXAM_MODEL')).toBe(DEFAULT_CHAT_MODEL);
    const alojado = {
      IA_PROVIDER: 'fake',
      SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
    };
    expect(modelFromEnv((n) => (alojado as Record<string, string>)[n], 'EXAM_MODEL')).toBe(
      DEFAULT_CHAT_MODEL,
    );
  });

  it('falso solo con IA_PROVIDER=fake y fuera de *.supabase.co', () => {
    expect(providerFromEnv((n) => ({ IA_PROVIDER: 'fake' })[n], 'NOVA_MODEL')).toBe(fakeProvider);
    expect(
      providerFromEnv(
        (n) => ({ IA_PROVIDER: 'fake', SUPABASE_URL: 'http://kong:8000' })[n],
        'NOVA_MODEL',
      ),
    ).toBe(fakeProvider);
    // La variable vieja ya no elige el falso.
    expect(providerFromEnv((n) => ({ NOVA_PROVIDER: 'fake' })[n], 'NOVA_MODEL')).toBeNull();
    const alojado = {
      IA_PROVIDER: 'fake',
      SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
    };
    expect(providerFromEnv((n) => (alojado as Record<string, string>)[n], 'NOVA_MODEL')).toBeNull();
    const conClaves = { ...alojado, CF_ACCOUNT_ID: 'c', CF_API_TOKEN: 't' };
    const real = providerFromEnv((n) => (conClaves as Record<string, string>)[n], 'NOVA_MODEL');
    expect(real).not.toBeNull();
    expect(real).not.toBe(fakeProvider);
  });

  it('sin CF_ACCOUNT_ID o CF_API_TOKEN no hay proveedor', () => {
    expect(providerFromEnv(() => undefined, 'NOVA_MODEL')).toBeNull();
    expect(providerFromEnv((n) => ({ CF_ACCOUNT_ID: 'cuenta' })[n], 'NOVA_MODEL')).toBeNull();
    expect(
      providerFromEnv((n) => ({ CF_API_TOKEN: 'token', IA_PROVIDER: 'otro' })[n], 'NOVA_MODEL'),
    ).toBeNull();
  });

  function fetchFalso(cuerpo: unknown, status = 200) {
    const llamadas: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      llamadas.push({ url, init });
      return new Response(JSON.stringify(cuerpo), { status });
    }) as unknown as typeof fetch;
    return { f, llamadas };
  }

  it('Workers AI recibe el modelo del secreto, el tope y el token, y devuelve texto y uso', async () => {
    const { f, llamadas } = fetchFalso({
      choices: [{ message: { content: 'Hello!' } }],
      usage: { prompt_tokens: 120, completion_tokens: 8 },
    });
    const p = providerFromEnv(
      (n) =>
        ({ CF_ACCOUNT_ID: 'cuenta', CF_API_TOKEN: 'secreto', EXAM_MODEL: '@cf/otro/modelo' })[n],
      'EXAM_MODEL',
    );
    expect(p).not.toBeNull();
    const directo = workersAiProvider({
      accountId: 'cuenta',
      apiToken: 'secreto',
      model: DEFAULT_CHAT_MODEL,
      fetch: f,
    });
    const r = await directo.chat([{ role: 'user', content: 'hi' }], {
      maxTokens: 150,
      signal: new AbortController().signal,
    });
    expect(r).toEqual({
      content: 'Hello!',
      usage: { inputTokens: 120, outputTokens: 8, audioSeconds: 0 },
    });
    expect(llamadas[0]!.url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/cuenta/ai/v1/chat/completions',
    );
    expect((llamadas[0]!.init.headers as Record<string, string>).authorization).toBe(
      'Bearer secreto',
    );
    const cuerpo = JSON.parse(llamadas[0]!.init.body as string);
    expect(cuerpo).toMatchObject({ model: DEFAULT_CHAT_MODEL, max_tokens: 150, temperature: 0.7 });
    expect(cuerpo.response_format).toBeUndefined();
  });

  it('Workers AI en modo JSON pide json_object con temperatura 0; sin uso devuelve null', async () => {
    const { f, llamadas } = fetchFalso({ choices: [{ message: { content: { task: 1 } } }] });
    const p = workersAiProvider({ accountId: 'c', apiToken: 't', model: 'm', fetch: f });
    const r = await p.chat([], {
      maxTokens: 200,
      signal: new AbortController().signal,
      json: true,
    });
    expect(r).toEqual({ content: { task: 1 }, usage: null });
    expect(JSON.parse(llamadas[0]!.init.body as string)).toMatchObject({
      response_format: { type: 'json_object' },
      temperature: 0,
    });
  });

  it('Workers AI usa la temperatura y el esquema de la llamada en JSON', async () => {
    const { f, llamadas } = fetchFalso({ choices: [{ message: { content: { a: 1 } } }] });
    const p = workersAiProvider({ accountId: 'c', apiToken: 't', model: 'm', fetch: f });
    await chatJson(p, [], { maxTokens: 1, timeoutMs: 100, temperature: 0.6 });
    expect(JSON.parse(llamadas[0]!.init.body as string).temperature).toBe(0.6);
    const schema = { type: 'object' };
    await chatJson(p, [], { maxTokens: 1, timeoutMs: 100, schema });
    expect(JSON.parse(llamadas[1]!.init.body as string)).toMatchObject({
      response_format: { type: 'json_schema', json_schema: { schema } },
      temperature: 0,
    });
  });

  it('Workers AI con error HTTP falla', async () => {
    const { f } = fetchFalso({}, 500);
    const p = workersAiProvider({ accountId: 'c', apiToken: 't', model: 'm', fetch: f });
    await expect(
      p.chat([], { maxTokens: 1, signal: new AbortController().signal }),
    ).rejects.toThrow();
    await expect(
      p.transcribe(new Uint8Array(), { signal: new AbortController().signal }),
    ).rejects.toThrow();
  });

  it('una respuesta de Whisper sin texto es una falla, no un silencio', async () => {
    const { f } = fetchFalso({ result: {} });
    const p = workersAiProvider({ accountId: 'c', apiToken: 't', model: 'm', fetch: f });
    await expect(
      p.transcribe(new Uint8Array(), { signal: new AbortController().signal }),
    ).rejects.toThrow();
  });

  it('Whisper turbo en inglés con el audio en base64; devuelve texto y duración', async () => {
    const { f, llamadas } = fetchFalso({
      result: { text: 'hello there', transcription_info: { duration: 4.2 } },
    });
    const p = workersAiProvider({ accountId: 'c', apiToken: 't', model: 'm', fetch: f });
    const r = await p.transcribe(new Uint8Array([104, 105]), {
      signal: new AbortController().signal,
    });
    expect(r).toEqual({ text: 'hello there', seconds: 4.2 });
    expect(llamadas[0]!.url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/c/ai/run/${WHISPER_MODEL}`,
    );
    expect(JSON.parse(llamadas[0]!.init.body as string)).toEqual({
      audio: 'aGk=',
      language: 'en',
    });
  });
});
