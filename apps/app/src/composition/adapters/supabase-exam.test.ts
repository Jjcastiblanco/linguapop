import { ExamError, type ExamFailure } from '@linguapop/domain';
import { describe, expect, it, vi } from 'vitest';
import {
  createSupabaseExam,
  failureFrom,
  parseListen,
  parseStatus,
  unavailableExam,
  type ExamFunctionsClientLike,
} from './supabase-exam';

const INTENTO = '00000000-0000-4000-8000-0000000000c1';
const SUPABASE = 'http://127.0.0.1:54321';
const FIRMADA = `/storage/v1/object/sign/examen-audio/${'ab'.repeat(32)}.mp3?token=firma.de.prueba`;

const http = (status: number, body: unknown = {}) => ({
  name: 'FunctionsHttpError',
  context: new Response(JSON.stringify(body), { status }),
});

const estado = {
  level: 'A1',
  can_start: false,
  blocked: 'attempt_open',
  detalle: null,
  reopens_at: null,
  attempt: {
    id: INTENTO,
    status: 'abierto',
    level: 'A1',
    started_at: '2026-12-13T15:00:00+00:00',
    questions: [
      {
        slot: 1,
        skill: 'read',
        passage: 'Tom has 2 apples.',
        question: 'How many?',
        options: ['3', '2'],
        answer: 1,
      },
    ],
  },
  result: null,
  sections: [{ skill: 'read', count: 8, minutes: 20 }],
};

function clienteFalso(resultado: { data: unknown; error: unknown } | Error) {
  const invoke = vi.fn(async (_name: 'examen', _o: { body: Record<string, unknown> }) => {
    if (resultado instanceof Error) throw resultado;
    return resultado as { data: unknown; error: null };
  });
  const cliente: ExamFunctionsClientLike = { functions: { invoke } };
  return { cliente, invoke };
}

async function fallo(p: Promise<unknown>): Promise<ExamError> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(ExamError);
  return e as ExamError;
}

describe('failureFrom: errores de la función examen', () => {
  it.each<[number, unknown, ExamFailure]>([
    [401, { error: 'unauthorized' }, 'signed-out'],
    [403, { error: 'flag_off' }, 'flag-off'],
    [403, { error: 'forbidden' }, 'forbidden'],
    [422, { error: 'not_eligible', detalle: 'not_calibrated' }, 'not-eligible'],
    [409, { error: 'attempt_open' }, 'attempt-open'],
    [409, { error: 'attempt_used', reopens_at: '2026-12-14T05:00:00+00:00' }, 'attempt-used'],
    [422, { error: 'not_eligible', detalle: 'sin_banco' }, 'not-eligible'],
    [400, { error: 'invalid' }, 'invalid'],
    [503, { error: 'unavailable' }, 'unavailable'],
  ])('%i %j → %s', async (status, body, reason) => {
    const e = await failureFrom(http(status, body));
    expect(e.reason).toBe(reason);
  });

  it('attempt_used trae la hora de reapertura y not_eligible el detalle', async () => {
    const usado = await failureFrom(
      http(409, { error: 'attempt_used', reopens_at: '2026-12-14T05:00:00+00:00' }),
    );
    expect(usado.reopensAt).toBe('2026-12-14T05:00:00+00:00');
    const sinBanco = await failureFrom(http(422, { error: 'not_eligible', detalle: 'sin_banco' }));
    expect(sinBanco.detail).toBe('sin_banco');
  });

  it('sin red: network; error desconocido: unavailable', async () => {
    expect((await failureFrom({ name: 'FunctionsFetchError' })).reason).toBe('network');
    expect((await failureFrom({ name: 'FunctionsRelayError' })).reason).toBe('unavailable');
  });
});

describe('adaptador del examen', () => {
  it('estado: convierte el estado del servidor', async () => {
    const { cliente, invoke } = clienteFalso({ data: estado, error: null });
    const s = await createSupabaseExam(cliente, SUPABASE).status();
    expect(invoke).toHaveBeenCalledWith('examen', { body: { op: 'estado' } });
    expect(s).toEqual({
      level: 'A1',
      canStart: false,
      blocked: 'attempt_open',
      detail: null,
      reopensAt: null,
      attempt: {
        id: INTENTO,
        status: 'abierto',
        level: 'A1',
        questions: [
          {
            slot: 1,
            skill: 'read',
            passage: 'Tom has 2 apples.',
            question: 'How many?',
            options: ['3', '2'],
            answer: 1,
            text: null,
          },
        ],
      },
      result: null,
      sections: [{ skill: 'read', count: 8, minutes: 20 }],
    });
  });

  it('estado trae la tarea de escritura con su texto guardado y el intento pendiente', () => {
    const s = parseStatus({
      ...estado,
      attempt: {
        ...estado.attempt,
        status: 'pendiente_ia',
        questions: [
          {
            slot: 9,
            skill: 'write',
            passage: null,
            question: 'Describe your family.',
            options: [],
            answer: null,
            text: 'My family is big.',
          },
        ],
      },
    });
    expect(s.attempt?.status).toBe('pendiente_ia');
    expect(s.attempt?.questions[0]).toEqual({
      slot: 9,
      skill: 'write',
      passage: null,
      question: 'Describe your family.',
      options: [],
      answer: null,
      text: 'My family is big.',
    });
  });

  it('responder con texto manda el intento, el slot y el texto', async () => {
    const { cliente, invoke } = clienteFalso({ data: { ok: true }, error: null });
    await createSupabaseExam(cliente, SUPABASE).answerText(INTENTO, 9, 'My family is big.');
    expect(invoke).toHaveBeenCalledWith('examen', {
      body: { op: 'responder', attempt_id: INTENTO, slot: 9, texto: 'My family is big.' },
    });
  });

  it('responder y enviar mandan el intento, el slot y la opción', async () => {
    const { cliente, invoke } = clienteFalso({ data: estado, error: null });
    const examen = createSupabaseExam(cliente, SUPABASE);
    await examen.answer(INTENTO, 3, 2);
    await examen.submit(INTENTO);
    expect(invoke).toHaveBeenNthCalledWith(1, 'examen', {
      body: { op: 'responder', attempt_id: INTENTO, slot: 3, opcion: 2 },
    });
    expect(invoke).toHaveBeenNthCalledWith(2, 'examen', {
      body: { op: 'enviar', attempt_id: INTENTO },
    });
  });

  it('empezar con el día gastado falla con attempt-used y la hora', async () => {
    const { cliente } = clienteFalso({
      data: null,
      error: http(409, { error: 'attempt_used', reopens_at: '2026-12-14T05:00:00+00:00' }),
    });
    const e = await fallo(createSupabaseExam(cliente, SUPABASE).start());
    expect(e.reason).toBe('attempt-used');
    expect(e.reopensAt).toBe('2026-12-14T05:00:00+00:00');
  });

  it('sin red al invocar: network', async () => {
    const { cliente } = clienteFalso(new Error('sin red'));
    expect((await fallo(createSupabaseExam(cliente, SUPABASE).status())).reason).toBe('network');
  });

  it('un estado sin la forma esperada: unavailable', () => {
    expect(() => parseStatus({ level: 'Z9' })).toThrow(ExamError);
    expect(parseStatus({ ...estado, attempt: { id: 1 } }).attempt).toBeNull();
  });

  it('sin servidor no hay examen', async () => {
    expect(unavailableExam.available()).toBe(false);
    expect((await fallo(unavailableExam.status())).reason).toBe('unavailable');
    expect((await fallo(unavailableExam.listen(INTENTO, 9))).reason).toBe('unavailable');
  });
});

describe('escucha (historia 3)', () => {
  it('estado trae plays en la escucha (0 si no viene) y no en la lectura', () => {
    const s = parseStatus({
      ...estado,
      attempt: {
        ...estado.attempt,
        questions: [
          ...estado.attempt.questions,
          {
            slot: 9,
            skill: 'listen',
            passage: null,
            question: 'What?',
            options: ['a'],
            answer: null,
            plays: 1,
          },
          {
            slot: 10,
            skill: 'listen',
            passage: null,
            question: 'What?',
            options: ['a'],
            answer: null,
          },
        ],
      },
    });
    const qs = s.attempt!.questions;
    expect(qs[0]).not.toHaveProperty('plays');
    expect(qs[1]).toEqual({
      slot: 9,
      skill: 'listen',
      passage: null,
      question: 'What?',
      options: ['a'],
      answer: null,
      text: null,
      plays: 1,
    });
    expect(qs[2]!.plays).toBe(0);
  });

  it('escuchar antepone la dirección de Supabase de la app a la ruta firmada', async () => {
    const { cliente, invoke } = clienteFalso({ data: { url: FIRMADA, plays: 1 }, error: null });
    const examen = createSupabaseExam(cliente, `${SUPABASE}/`);
    expect(await examen.listen(INTENTO, 9)).toEqual({ url: `${SUPABASE}${FIRMADA}`, plays: 1 });
    expect(invoke).toHaveBeenCalledWith('examen', {
      body: { op: 'escuchar', attempt_id: INTENTO, slot: 9 },
    });
    await examen.listen(INTENTO, 9, true);
    expect(invoke).toHaveBeenLastCalledWith('examen', {
      body: { op: 'escuchar', attempt_id: INTENTO, slot: 9, reintento: true },
    });
  });

  it('la tercera vez: invalid con listen_used; sin red: network', async () => {
    const usado = clienteFalso({
      data: null,
      error: http(400, { error: 'invalid', detalle: 'listen_used' }),
    });
    const e = await fallo(createSupabaseExam(usado.cliente, SUPABASE).listen(INTENTO, 9));
    expect([e.reason, e.detail]).toEqual(['invalid', 'listen_used']);
    const sinRed = clienteFalso({ data: null, error: { name: 'FunctionsFetchError' } });
    expect(
      (await fallo(createSupabaseExam(sinRed.cliente, SUPABASE).listen(INTENTO, 9))).reason,
    ).toBe('network');
  });

  it('una URL absoluta, de otro bucket o sin firma no se acepta', () => {
    for (const url of [
      `https://otro.example${FIRMADA}`,
      FIRMADA.replace('examen-audio', 'audio'),
      FIRMADA.replace(/\?token=.*/, ''),
      '/storage/v1/object/public/examen-audio/x.mp3',
    ]) {
      expect(() => parseListen({ url, plays: 1 }, SUPABASE), url).toThrow(ExamError);
    }
    expect(() => parseListen({ url: FIRMADA }, SUPABASE)).toThrow(ExamError);
  });
});
