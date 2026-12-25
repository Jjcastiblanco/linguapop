import { reasonOf, type MicProblem } from './mic-recorder';

/** Lo que dura como máximo una respuesta hablada: al llegar se detiene sola. */
export const MAX_VOICE_MS = 60_000;
/** 60 s pesan unos 240 kB: sube rápido con datos móviles y alcanza de sobra para transcribir. */
const BITS_PER_SECOND = 32_000;
/** Formatos en orden de preferencia; el bucket acepta los dos y no se convierte nada en la app. */
const FORMATS = ['audio/webm;codecs=opus', 'audio/mp4'] as const;

/** Una grabación en curso. */
export type VoiceRecording = {
  /**
   * La grabación al detenerla (`stop` o el tope de 60 s); `null` si se canceló, se cortó sola (otra app tomó el
   * micrófono, se desconectó) o no se grabó nada.
   */
  done: Promise<Blob | null>;
  stop(): void;
  /** Descarta lo grabado. */
  cancel(): void;
};

/**
 * Grabadora de las respuestas habladas del examen (historia 6). A diferencia de `mic-recorder.ts` no se corta con el
 * silencio ni convierte el audio: entrega el archivo tal como lo graba el aparato. El micrófono se suelta siempre al
 * terminar, como sea.
 */
export type ExamRecorder = {
  /** Pide el permiso y suelta el micrófono enseguida; `null` si se puede grabar. */
  check(): Promise<MicProblem | null>;
  start(): Promise<{ ok: true; recording: VoiceRecording } | { ok: false; reason: MicProblem }>;
};

const release = (stream: MediaStream) => stream.getTracks().forEach((t) => t.stop());

function chooseFormat(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  return FORMATS.find((f) => MediaRecorder.isTypeSupported(f)) ?? null;
}

async function open(): Promise<
  { ok: true; stream: MediaStream; format: string } | { ok: false; reason: MicProblem }
> {
  const format = chooseFormat();
  // Sin HTTPS o en un WebView viejo `mediaDevices` no existe.
  if (!format || !navigator.mediaDevices?.getUserMedia) {
    return { ok: false, reason: 'no-microphone' };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    return { ok: true, stream, format };
  } catch (e) {
    return { ok: false, reason: reasonOf(e) };
  }
}

function record(stream: MediaStream, format: string, maxMs: number): VoiceRecording {
  const recorder = new MediaRecorder(stream, {
    mimeType: format,
    audioBitsPerSecond: BITS_PER_SECOND,
  });
  const chunks: Blob[] = [];
  /** Se pidió detener (la persona o el tope): solo entonces lo grabado vale. */
  let wanted = false;
  let finish!: (clip: Blob | null) => void;
  const done = new Promise<Blob | null>((resolve) => (finish = resolve));

  const end = (clip: Blob | null) => {
    clearTimeout(timer);
    release(stream);
    finish(clip);
  };
  const stop = () => {
    if (recorder.state === 'inactive') return;
    wanted = true;
    recorder.stop();
  };
  const cancel = () => {
    end(null);
    if (recorder.state !== 'inactive') recorder.stop();
  };
  const timer = setTimeout(stop, maxMs);

  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  recorder.onerror = cancel;
  recorder.onstop = () => {
    const type = format.split(';')[0]!;
    end(wanted && chunks.length > 0 ? new Blob(chunks, { type }) : null);
  };
  stream.getAudioTracks().forEach((track) => (track.onended = cancel));
  try {
    recorder.start();
  } catch (e) {
    end(null);
    throw e;
  }
  return { done, stop, cancel };
}

export function browserExamRecorder({ maxMs = MAX_VOICE_MS } = {}): ExamRecorder {
  return {
    async check() {
      const r = await open();
      if (!r.ok) return r.reason;
      release(r.stream);
      return null;
    },
    async start() {
      const r = await open();
      if (!r.ok) return r;
      try {
        return { ok: true, recording: record(r.stream, r.format, maxMs) };
      } catch {
        release(r.stream);
        return { ok: false, reason: 'error' };
      }
    },
  };
}
