import { ExamError, type ExamQuestion } from '@linguapop/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { VoiceRecording } from '../../composition/adapters/exam-recorder';
import type { MicProblem } from '../../composition/adapters/mic-recorder';
import { useServices } from '../../composition/context';

/** Una tarea de habla en pantalla. */
export type SlotVoice = {
  /** Grabaciones ya subidas (0–2). */
  takes: number;
  phase: 'idle' | 'starting' | 'recording' | 'uploading' | 'failed';
  /** Por qué no hay una grabación nueva: el micrófono no abrió o se cortó a mitad. */
  problem: MicProblem | 'cut' | null;
};

type Clip = { blob: Blob; rerecord: boolean };

/** Cómo quedó la voz al enviar: los slots cuya última grabación se perdió o no subió. */
export type VoiceSettled = { stale: boolean; lost: number[] };

const EMPTY: SlotVoice = { takes: 0, phase: 'idle', problem: null };

/**
 * Grabar y subir las respuestas habladas de un intento (historia 6). Hay a lo sumo una grabación a la vez; la URL se
 * pide al detener. Las subidas van por slot, aparte de los demás guardados, y una que falla conserva su audio para
 * reintentar. Al desmontar se descarta lo que se esté grabando y se suelta el micrófono; lo que ya se estaba subiendo
 * termina solo.
 */
export function useExamVoice(attemptId: string, questions: ExamQuestion[], onStale: () => void) {
  const { composition } = useServices();
  const { exam, examRecorder } = composition;
  // El estado vive en una referencia (lo leen procesos que cruzan esperas) y se copia para dibujar.
  const data = useRef<ReadonlyMap<number, SlotVoice>>(
    new Map(
      questions
        .filter((q) => q.skill === 'speak')
        .map((q) => [q.slot, { ...EMPTY, takes: q.takes ?? 0 }]),
    ),
  );
  const [voices, setVoices] = useState(data.current);
  const [seconds, setSeconds] = useState(0);
  const clips = useRef(new Map<number, Clip>());
  const uploads = useRef(new Map<number, Promise<void>>());
  const stale = useRef(false);
  /** La grabación en curso (o abriéndose, sin `recording` todavía). `ended`: ya terminó y su audio va a subir. */
  const active = useRef<{
    slot: number;
    recording: VoiceRecording | null;
    ended: Promise<void>;
    discarded: boolean;
  } | null>(null);

  const get = (slot: number) => data.current.get(slot) ?? EMPTY;
  const set = useCallback((slot: number, patch: Partial<SlotVoice>) => {
    data.current = new Map(data.current).set(slot, {
      ...(data.current.get(slot) ?? EMPTY),
      ...patch,
    });
    setVoices(data.current);
  }, []);

  const discard = useCallback(() => {
    const now = active.current;
    if (!now) return;
    now.discarded = true;
    active.current = null;
    now.recording?.cancel();
    set(now.slot, { phase: 'idle' });
  }, [set]);
  useEffect(() => discard, [discard]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  const recordingSlot = [...voices].find(([, v]) => v.phase === 'recording')?.[0];
  useEffect(() => {
    if (recordingSlot === undefined) return;
    const from = Date.now();
    setSeconds(0);
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - from) / 1000)), 250);
    return () => clearInterval(timer);
  }, [recordingSlot]);

  /** Sube el audio guardado de un slot; si falla, el audio queda para reintentar. */
  const upload = (slot: number): Promise<void> => {
    const clip = clips.current.get(slot);
    if (!clip) return Promise.resolve();
    set(slot, { phase: 'uploading', problem: null });
    const job = exam.uploadVoice(attemptId, slot, clip.blob, clip.rerecord).then(
      ({ takes }) => {
        clips.current.delete(slot);
        set(slot, { phase: 'idle', takes });
      },
      (e: unknown) => {
        set(slot, { phase: 'failed' });
        const reason = e instanceof ExamError ? e.reason : 'unavailable';
        if (reason !== 'network' && reason !== 'unavailable') {
          stale.current = true;
          onStale();
        }
      },
    );
    uploads.current.set(slot, job);
    return job;
  };

  /** Empieza a grabar un slot; si ya hay una subida, es la regrabación. */
  const record = async (slot: number) => {
    const { phase, takes } = get(slot);
    if (active.current || phase !== 'idle' || takes >= 2) return;
    let ended!: () => void;
    const mine = {
      slot,
      recording: null as VoiceRecording | null,
      ended: new Promise<void>((resolve) => (ended = resolve)),
      discarded: false,
    };
    active.current = mine;
    set(slot, { phase: 'starting', problem: null });
    const r = await examRecorder.start();
    if (mine.discarded) {
      // Se fue mientras se abría el micrófono.
      if (r.ok) r.recording.cancel();
      return ended();
    }
    if (!r.ok) {
      active.current = null;
      set(slot, { phase: 'idle', problem: r.reason });
      return ended();
    }
    mine.recording = r.recording;
    set(slot, { phase: 'recording' });
    const blob = await r.recording.done;
    if (!mine.discarded) {
      active.current = null;
      if (blob) {
        clips.current.set(slot, { blob, rerecord: takes > 0 });
        void upload(slot);
      } else {
        set(slot, { phase: 'idle', problem: 'cut' });
      }
    }
    ended();
  };

  /** Detiene lo que se esté grabando y empieza a subirlo; lo que apenas se abría se descarta y queda como cortado. */
  const stop = async () => {
    const now = active.current;
    if (!now) return;
    if (!now.recording) {
      discard();
      set(now.slot, { problem: 'cut' });
      return;
    }
    now.recording.stop();
    await now.ended;
  };

  /** Espera las subidas en curso; una que falla no rechaza. */
  const uploaded = () => Promise.all(uploads.current.values());

  /** Antes de enviar: detiene, espera las subidas y reintenta una vez las que habían fallado. */
  const settle = async (): Promise<VoiceSettled> => {
    const failedBefore = [...data.current].filter(([, v]) => v.phase === 'failed');
    await stop();
    await uploaded();
    // Si la persona ya salió no se reintenta: podría estar grabando esa tarea otra vez.
    if (!stale.current && mounted.current)
      await Promise.all(failedBefore.map(([slot]) => upload(slot)));
    // `problem` dura hasta que ese slot graba bien, aunque la persona haya cambiado de pregunta.
    const lost = [...data.current]
      .filter(([, v]) => v.phase === 'failed' || v.problem !== null)
      .map(([slot]) => slot);
    const wasStale = stale.current;
    stale.current = false;
    return { stale: wasStale, lost };
  };

  /** Se acabó el tiempo: detiene lo que se graba y sube a la vez todo lo pendiente. No rechaza ni pregunta. */
  const flush = async (): Promise<void> => {
    const failed = [...data.current].filter(([, v]) => v.phase === 'failed');
    await Promise.all([stop(), ...failed.map(([slot]) => upload(slot))]);
    await uploaded();
  };

  return { voices, seconds, record, stop, discard, retry: upload, uploaded, settle, flush };
}
