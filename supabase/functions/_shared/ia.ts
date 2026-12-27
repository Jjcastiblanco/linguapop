// Módulo común de IA (épica examen de nivel, historia 4; AD-25, AD-45, AD-46). Todo uso de Workers AI pasa por
// aquí: chat con el uso que reporta el proveedor, chat en modo JSON con un reintento, Whisper y un proveedor falso
// para local y CI. Sin Deno ni Supabase: las pruebas corren con Vitest. Nunca escribe en los registros ni el texto
// ni las claves.
//
// Las neuronas se cuentan en la base (`ai_usage`, migración 20261215): la función aparta lo estimado con `ai_hold`
// antes de llamar y ajusta a lo real con `ai_settle`. Las tarifas autoritativas viven en `ai_settings`;
// `DEFAULT_RATES` es su copia para estimar en el código (una prueba exige que coincidan).

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

/** Lo que cobra el proveedor por una llamada. */
export type Usage = { inputTokens: number; outputTokens: number; audioSeconds: number };

export const NO_USAGE: Usage = Object.freeze({ inputTokens: 0, outputTokens: 0, audioSeconds: 0 });

/** Respuesta del proveedor de chat: texto (u objeto en modo JSON) y el uso que reporta, si lo reporta. */
export type ChatReply = { content: unknown; usage: Usage | null };

export type ChatOptions = {
  maxTokens: number;
  signal: AbortSignal;
  json?: boolean;
  /** Esquema JSON que el proveedor debe cumplir; sin él, el modo JSON solo garantiza un objeto. */
  schema?: Record<string, unknown>;
  /** Sin ella, la del proveedor: 0 en modo JSON (calificar) y 0,7 en texto. */
  temperature?: number;
};

/** Llama al proveedor. Falla (rechaza) con un error del proveedor. */
export type AiProvider = {
  chat(messages: ChatMessage[], options: ChatOptions): Promise<ChatReply>;
  transcribe(
    audio: Uint8Array,
    options: { signal: AbortSignal },
  ): Promise<{ text: string; seconds: number }>;
};

/** Modelo de chat por defecto (spikes 14.1 y 2.1). */
export const DEFAULT_CHAT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
/** Whisper elegido en el spike 2.1: el modelo base cambia a español con acento fuerte. */
export const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';

/** Neuronas por millón de tokens y por minuto de audio (informe del spike 2.1); copia de `ai_settings`. */
export const DEFAULT_RATES = Object.freeze({
  inputPerMillion: 26_668,
  outputPerMillion: 204_805,
  whisperPerMinute: 46.63,
});
export type Rates = { inputPerMillion: number; outputPerMillion: number; whisperPerMinute: number };

/** Neuronas de un uso, redondeadas hacia arriba (como `ai_neurons` en SQL). */
export function neuronsFor(usage: Usage, rates: Rates = DEFAULT_RATES): number {
  const raw =
    (usage.inputTokens * rates.inputPerMillion) / 1_000_000 +
    (usage.outputTokens * rates.outputPerMillion) / 1_000_000 +
    (usage.audioSeconds * rates.whisperPerMinute) / 60;
  return Math.max(0, Math.ceil(raw - 1e-9));
}

/** Tokens de entrada estimados: caracteres / 4, hacia arriba. */
export function estimateInput(messages: ChatMessage[]): number {
  return Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 4);
}

/** El uso como lo reciben `ai_hold`, `ai_charge` y `ai_settle`. */
export function usageJson(usage: Usage): {
  input_tokens: number;
  output_tokens: number;
  audio_seconds: number;
} {
  return {
    input_tokens: Math.max(0, Math.round(usage.inputTokens)),
    output_tokens: Math.max(0, Math.round(usage.outputTokens)),
    audio_seconds: Math.max(0, Math.ceil(usage.audioSeconds)),
  };
}

export const addUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  audioSeconds: a.audioSeconds + b.audioSeconds,
});

/**
 * Corre `work` con un tope de tiempo: al vencer aborta la petición, avisa con `onTimeout` y devuelve `null`. Un
 * error también da `null`.
 */
async function withTimeout<T>(
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
  onTimeout?: () => void,
): Promise<T | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      onTimeout?.();
      resolve(null);
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(controller.signal), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export type ChatResult = { ok: true; text: string; usage: Usage } | { ok: false; usage: Usage };

/**
 * Una llamada de chat. Falla (`ok: false`) con un error del proveedor, una respuesta vacía o al pasar `timeoutMs`;
 * el uso de una falla es el que el proveedor alcanzó a reportar (cero sin respuesta). Si el proveedor no reporta
 * el uso, se estima con los caracteres.
 */
export async function chat(
  provider: AiProvider,
  messages: ChatMessage[],
  options: Omit<ChatOptions, 'signal'> & { timeoutMs: number },
): Promise<ChatResult> {
  const reply = await withTimeout(options.timeoutMs, (signal) =>
    provider.chat(messages, {
      maxTokens: options.maxTokens,
      signal,
      json: options.json,
      ...(options.schema ? { schema: options.schema } : {}),
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
    }),
  );
  if (!reply) return { ok: false, usage: NO_USAGE };
  const raw = reply.content;
  const text =
    typeof raw === 'string'
      ? raw.trim()
      : raw && typeof raw === 'object'
        ? JSON.stringify(raw)
        : '';
  const usage = reply.usage ?? {
    inputTokens: estimateInput(messages),
    outputTokens: Math.ceil(text.length / 4),
    audioSeconds: 0,
  };
  if (text.length === 0) return { ok: false, usage };
  return { ok: true, text, usage };
}

export type JsonResult = { ok: true; value: unknown; usage: Usage } | { ok: false; usage: Usage };

/**
 * Chat en modo JSON con 1 reintento (AD-45): si llega una respuesta que no es JSON (o `accept` la rechaza), llama
 * otra vez; tras el segundo intento falla. Un error, el tiempo agotado o una respuesta vacía fallan sin reintento.
 * El uso suma los intentos.
 */
export async function chatJson(
  provider: AiProvider,
  messages: ChatMessage[],
  options: {
    maxTokens: number;
    timeoutMs: number;
    schema?: Record<string, unknown>;
    temperature?: number;
    accept?: (value: unknown) => boolean;
  },
): Promise<JsonResult> {
  let usage = NO_USAGE;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await chat(provider, messages, { ...options, json: true });
    usage = addUsage(usage, r.usage);
    // Error, tiempo agotado o respuesta vacía son falla por sí solos (AD-45): solo se reintenta lo que no es JSON.
    if (!r.ok) return { ok: false, usage };
    let value: unknown;
    try {
      value = JSON.parse(r.text);
    } catch {
      continue;
    }
    if (options.accept && !options.accept(value)) continue;
    return { ok: true, value, usage };
  }
  return { ok: false, usage };
}

export type TranscribeResult =
  { ok: true; text: string; usage: Usage } | { ok: false; usage: Usage };

/** Bytes por segundo a los que graba la app (32 kbps), para estimar la duración de un audio. */
const VOICE_BYTES_PER_SECOND = 4_000;
/** Lo más que dura una grabación del examen, en segundos (AD-44). */
export const MAX_VOICE_SECONDS = 60;

/** Segundos estimados de un audio por su tamaño: entre 1 y 60. */
export const estimateAudioSeconds = (audio: Uint8Array): number =>
  Math.min(MAX_VOICE_SECONDS, Math.max(1, Math.ceil(audio.length / VOICE_BYTES_PER_SECOND)));

/**
 * Transcribe con Whisper; cobra por los segundos de audio. Un texto vacío no es una falla: no se oyó nada. Falla
 * con error o al pasar `timeoutMs`; al agotar el tiempo cobra lo estimado, porque el proveedor puede haber
 * trabajado igual. Si el proveedor no dice la duración, también se estima.
 */
export async function transcribe(
  provider: AiProvider,
  audio: Uint8Array,
  options: { timeoutMs: number },
): Promise<TranscribeResult> {
  const seconds = (audioSeconds: number): Usage => ({ ...NO_USAGE, audioSeconds });
  let timedOut = false;
  const r = await withTimeout(
    options.timeoutMs,
    (signal) => provider.transcribe(audio, { signal }),
    () => (timedOut = true),
  );
  if (!r) return { ok: false, usage: timedOut ? seconds(estimateAudioSeconds(audio)) : NO_USAGE };
  const usage = seconds(
    Number.isFinite(r.seconds) && r.seconds > 0 ? r.seconds : estimateAudioSeconds(audio),
  );
  return { ok: true, text: r.text.trim(), usage };
}

// Proveedores ---------------------------------------------------------------------------------------------

/** Respuesta fija del proveedor falso (`IA_PROVIDER=fake`), para pruebas locales y CI. */
export const FAKE_REPLY = 'That sounds great! Can you tell me more?';
/** Uso fijo del proveedor falso: 300 tokens de entrada y 20 de salida, 13 neuronas con las tarifas por defecto. */
export const FAKE_USAGE: Usage = Object.freeze({
  inputTokens: 300,
  outputTokens: 20,
  audioSeconds: 0,
});
export const FAKE_TRANSCRIPT = 'Hello, my name is Ana and I live in Bogota.';
export const FAKE_AUDIO_SECONDS = 20;

/** Rúbrica fija del proveedor falso en modo JSON (nota 80 en la escritura y en el habla del examen). */
export const FAKE_RUBRIC = Object.freeze({
  task: 80,
  language: 80,
  organization: 80,
  fluency: 80,
  comment: 'Respuesta de prueba.',
});
/** Un mensaje con este marcador hace fallar al proveedor falso (prueba de la falla de IA, AD-45). */
export const FAKE_FAILURE_MARKER = '[[falla-ia]]';
/** Un audio cuyos bytes traen este marcador se transcribe vacío (silencio); con el de falla, Whisper falla. */
export const FAKE_SILENCE_MARKER = '[[vacio]]';

/** Las instrucciones de Nova por nivel piden esta clave en su JSON; así las reconoce el proveedor falso. */
export const NOVA_JSON_KEY = '"mistake"';
/** Un turno con este marcador hace que el proveedor falso pida corregirse, como Nova ante un error. */
export const FAKE_MISTAKE_MARKER = '[[error]]';
export const FAKE_NOTE = 'Explicación de prueba.';

/** Las instrucciones del resumen piden esta clave en su JSON; así las reconoce el proveedor falso. */
export const SUMMARY_JSON_KEY = '"mistakes"';
/** Un resumen con este marcador trae señales de daño para el proveedor falso. */
export const FAKE_DANGER_MARKER = '[[peligro]]';

/** La revisión de un resumen del proveedor falso: un error si el texto trae `FAKE_MISTAKE_MARKER`. */
function fakeSummary(messages: ChatMessage[]): Record<string, unknown> {
  const text = messages.at(-1)?.content ?? '';
  return {
    danger: text.includes(FAKE_DANGER_MARKER),
    corrected: '',
    mistakes: text.includes(FAKE_MISTAKE_MARKER)
      ? [{ quote: 'error', correct: 'forma correcta', hint: 'Pista de prueba.' }]
      : [],
  };
}

/** Un turno de Nova por nivel del proveedor falso; repite el nivel recibido para comprobarlo en la integración. */
function fakeNovaTurn(messages: ChatMessage[]): Record<string, unknown> {
  const level = /CEFR level: ([ABC][12])/.exec(messages[0]?.content ?? '')?.[1] ?? '?';
  const mistake = messages.at(-1)?.content.includes(FAKE_MISTAKE_MARKER) === true;
  return {
    safe: true,
    mistake: mistake ? 'error' : '',
    correct: mistake ? 'forma correcta' : '',
    hint: mistake ? `Level [${level}].` : '',
    note: FAKE_NOTE,
    reply: `${FAKE_REPLY} [${level}]`,
  };
}

export const fakeProvider: AiProvider = {
  chat: async (messages, { json }) => {
    if (messages.some((m) => m.content.includes(FAKE_FAILURE_MARKER))) {
      throw new Error('proveedor falso: falla pedida');
    }
    if (!json) return { content: FAKE_REPLY, usage: FAKE_USAGE };
    if (messages[0]?.content.includes(SUMMARY_JSON_KEY)) {
      return { content: fakeSummary(messages), usage: FAKE_USAGE };
    }
    const nova = messages[0]?.content.includes(NOVA_JSON_KEY) === true;
    return { content: nova ? fakeNovaTurn(messages) : { ...FAKE_RUBRIC }, usage: FAKE_USAGE };
  },
  transcribe: async (audio) => {
    const bytes = new TextDecoder().decode(audio);
    if (bytes.includes(FAKE_FAILURE_MARKER)) throw new Error('proveedor falso: falla pedida');
    return {
      text: bytes.includes(FAKE_SILENCE_MARKER) ? '' : FAKE_TRANSCRIPT,
      seconds: FAKE_AUDIO_SECONDS,
    };
  },
};

type OpenAiUsage = { prompt_tokens?: unknown; completion_tokens?: unknown };

const count = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null;

/** Workers AI: chat por su API compatible con OpenAI y Whisper por `/ai/run` (spikes 14.1 y 2.1). */
export function workersAiProvider(config: {
  accountId: string;
  apiToken: string;
  model: string;
  temperature?: number;
  fetch?: typeof fetch;
}): AiProvider {
  const doFetch = config.fetch ?? fetch;
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/ai`;
  const headers = {
    authorization: `Bearer ${config.apiToken}`,
    'content-type': 'application/json',
  };
  return {
    async chat(messages, { maxTokens, signal, json, schema, temperature }) {
      const body: Record<string, unknown> = {
        model: config.model,
        messages,
        max_tokens: maxTokens,
        temperature: temperature ?? config.temperature ?? (json ? 0 : 0.7),
      };
      if (json) {
        body.response_format = schema
          ? { type: 'json_schema', json_schema: { name: 'respuesta', schema } }
          : { type: 'json_object' };
      }
      const res = await doFetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) throw new Error(`proveedor ${res.status}`);
      const data = (await res.json()) as {
        choices?: { message?: { content?: unknown } }[];
        usage?: OpenAiUsage;
      };
      const input = count(data.usage?.prompt_tokens);
      const output = count(data.usage?.completion_tokens);
      return {
        content: data.choices?.[0]?.message?.content ?? '',
        usage:
          input === null || output === null
            ? null
            : { inputTokens: input, outputTokens: output, audioSeconds: 0 },
      };
    },
    async transcribe(audio, { signal }) {
      const res = await doFetch(`${base}/run/${WHISPER_MODEL}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ audio: toBase64(audio), language: 'en' }),
        signal,
      });
      if (!res.ok) throw new Error(`whisper ${res.status}`);
      const data = (await res.json()) as {
        result?: { text?: unknown; transcription_info?: { duration?: unknown } };
      };
      // Sin texto en la respuesta es una falla; un texto vacío es que no se oyó nada.
      if (typeof data.result?.text !== 'string') throw new Error('whisper sin texto');
      return {
        text: data.result.text,
        seconds: count(data.result?.transcription_info?.duration) ?? 0,
      };
    },
  };
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

/** ¿Usa la función el proveedor falso? Solo con `IA_PROVIDER=fake` y fuera de un proyecto alojado. */
function usesFake(get: (name: string) => string | undefined): boolean {
  // `supabase secrets set` también sube `[edge_runtime.secrets]` de config.toml: en un proyecto alojado el
  // proveedor falso nunca se usa, aunque `IA_PROVIDER=fake` haya llegado a sus secretos.
  const hosted = /\.supabase\.co\/?$/i.test(get('SUPABASE_URL') ?? '');
  return get('IA_PROVIDER') === 'fake' && !hosted;
}

/** Nombre del modelo de chat que usa el proveedor de `providerFromEnv` (`fake` con el falso). */
export function modelFromEnv(get: (name: string) => string | undefined, modelVar: string): string {
  return usesFake(get) ? 'fake' : get(modelVar) || DEFAULT_CHAT_MODEL;
}

/**
 * Elige el proveedor con las variables del entorno de la función; `modelVar` es el secreto del modelo de cada uso
 * (`NOVA_MODEL`, `EXAM_MODEL`). `null` si faltan las claves: la función responde 503.
 */
export function providerFromEnv(
  get: (name: string) => string | undefined,
  modelVar: string,
): AiProvider | null {
  if (usesFake(get)) return fakeProvider;
  const accountId = get('CF_ACCOUNT_ID');
  const apiToken = get('CF_API_TOKEN');
  if (!accountId || !apiToken) return null;
  return workersAiProvider({ accountId, apiToken, model: get(modelVar) || DEFAULT_CHAT_MODEL });
}
