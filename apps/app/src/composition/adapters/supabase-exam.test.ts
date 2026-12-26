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
    section: {
      skill: 'read',
      open: true,
      remaining_s: 1100,
      next: { skill: 'listen', seconds: 1200 },
    },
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
    [429, { error: 'quota' }, 'quota'],
    [429, {}, 'unavailable'],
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
        section: {
          skill: 'read',
          open: true,
          remainingS: 1100,
          next: { skill: 'listen', seconds: 1200 },
        },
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
      annulled: null,
      appeals: null,
      mocks: null,
      sections: [{ skill: 'read', count: 8, minutes: 20 }],
    });
  });

  it('el modo solo se manda en el simulacro; `mocks` llega con sus tres datos', async () => {
    const { cliente, invoke } = clienteFalso({
      data: { ...estado, mocks: { used: 1, limit: 2, passed: true } },
      error: null,
    });
    const exam = createSupabaseExam(cliente, SUPABASE);
    expect((await exam.status('simulacro')).mocks).toEqual({ used: 1, limit: 2, passed: true });
    await exam.start('simulacro');
    await exam.closeSection(INTENTO, 'read', 'simulacro');
    await exam.startSection(INTENTO, 'listen', 'simulacro');
    await exam.submit(INTENTO, 'simulacro');
    expect(invoke.mock.calls.map(([, o]) => [o.body.op, o.body.modo])).toEqual([
      ['estado', 'simulacro'],
      ['empezar', 'simulacro'],
      ['seccion', 'simulacro'],
      ['seccion', 'simulacro'],
      ['enviar', 'simulacro'],
    ]);
    invoke.mockClear();
    await exam.status('examen');
    await exam.start('examen');
    await exam.closeSection(INTENTO, 'read');
    await exam.submit(INTENTO, 'examen');
    for (const [, o] of invoke.mock.calls) expect(o.body).not.toHaveProperty('modo');
    expect(parseStatus({ ...estado, mocks: { used: 'x' } }).mocks).toBeNull();
  });

  it('una función anterior a los simulacros rechaza el modo con `invalid`', async () => {
    const { cliente } = clienteFalso({ data: null, error: http(400, { error: 'invalid' }) });
    const e = await fallo(createSupabaseExam(cliente, SUPABASE).status('simulacro'));
    expect(e.reason).toBe('invalid');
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

describe('secciones (historia 7)', () => {
  it('terminar y empezar mandan la habilidad y el paso, y devuelven el estado', async () => {
    const { cliente, invoke } = clienteFalso({ data: estado, error: null });
    const examen = createSupabaseExam(cliente, SUPABASE);
    expect((await examen.closeSection(INTENTO, 'read')).attempt?.section?.remainingS).toBe(1100);
    await examen.startSection(INTENTO, 'listen');
    expect(invoke).toHaveBeenNthCalledWith(1, 'examen', {
      body: { op: 'seccion', attempt_id: INTENTO, habilidad: 'read', paso: 'cerrar' },
    });
    expect(invoke).toHaveBeenNthCalledWith(2, 'examen', {
      body: { op: 'seccion', attempt_id: INTENTO, habilidad: 'listen', paso: 'empezar' },
    });
  });

  it.each([
    ['función vieja', undefined],
    ['sin segundos', { skill: 'read', open: true, next: null }],
    ['siguiente rara', { skill: 'read', open: true, remaining_s: 5, next: { skill: 'x' } }],
  ])('%s: el intento queda sin sección', (_nombre, section) => {
    const s = parseStatus({ ...estado, attempt: { ...estado.attempt, section } });
    expect(s.attempt?.id).toBe(INTENTO);
    expect(s.attempt?.section).toBeNull();
  });

  it('un guardado fuera de la sección abierta: invalid con seccion_cerrada', async () => {
    const { cliente } = clienteFalso({
      data: null,
      error: http(400, { error: 'invalid', detalle: 'seccion_cerrada' }),
    });
    const e = await fallo(createSupabaseExam(cliente, SUPABASE).answer(INTENTO, 1, 0));
    expect([e.reason, e.detail]).toEqual(['invalid', 'seccion_cerrada']);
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

describe('uploadVoice: subir la voz de una tarea de habla', () => {
  const RUTA = `/storage/v1/object/upload/sign/examen-voz/p/${INTENTO}/17-1`;
  const URL_VOZ = `${RUTA}?token=firma.de.subida`;
  const clip = new Blob(['voz'], { type: 'audio/webm;codecs=opus' });

  function preparar(data: unknown, respuesta: () => Promise<Response>) {
    const { cliente, invoke } = clienteFalso({ data, error: null });
    const send = vi.fn((_url: string, _init: RequestInit) => respuesta());
    const examen = createSupabaseExam(cliente, `${SUPABASE}/`, {
      fetch: send,
      uploadTimeoutMs: 20,
    });
    return { examen, invoke, send };
  }
  const ok = async () => new Response('{}', { status: 200 });

  it('pide la URL y hace PUT del audio crudo, con el tipo sin codecs', async () => {
    const { examen, invoke, send } = preparar({ url: URL_VOZ, takes: 0 }, ok);
    expect(await examen.uploadVoice(INTENTO, 17, clip, false)).toEqual({ takes: 1 });
    expect(invoke).toHaveBeenCalledWith('examen', {
      body: { op: 'url_voz', attempt_id: INTENTO, slot: 17 },
    });
    const [url, init] = send.mock.calls[0]!;
    expect(url).toBe(`${SUPABASE}${URL_VOZ}`);
    expect(init).toMatchObject({ method: 'PUT', headers: { 'content-type': 'audio/webm' } });
    expect((init.body as ArrayBuffer).byteLength).toBe(3);
  });

  it('regrabar lo pide y queda en 2', async () => {
    const { examen, invoke } = preparar({ url: URL_VOZ, takes: 1 }, ok);
    expect(await examen.uploadVoice(INTENTO, 17, clip, true)).toEqual({ takes: 2 });
    expect(invoke.mock.calls[0]![1].body).toMatchObject({ regrabar: true });
  });

  it('ya subida (se perdió la respuesta): éxito sin volver a subir', async () => {
    const { examen, send } = preparar({ subida: true, takes: 1 }, ok);
    expect(await examen.uploadVoice(INTENTO, 17, clip, false)).toEqual({ takes: 1 });
    expect(send).not.toHaveBeenCalled();
    const usadas = clienteFalso({
      data: null,
      error: http(400, { error: 'invalid', detalle: 'takes_used' }),
    });
    expect(
      await createSupabaseExam(usadas.cliente, SUPABASE).uploadVoice(INTENTO, 17, clip, true),
    ).toEqual({ takes: 2 });
  });

  it.each([
    [409, {}],
    [400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' }],
  ])('conflicto en el PUT (%i) = éxito', async (status, cuerpo) => {
    const { examen } = preparar(
      { url: URL_VOZ, takes: 0 },
      async () => new Response(JSON.stringify(cuerpo), { status }),
    );
    expect(await examen.uploadVoice(INTENTO, 17, clip, false)).toEqual({ takes: 1 });
  });

  it('voiceSettled espera las subidas en curso, bien o mal, y sin ninguna sigue enseguida', async () => {
    let responde!: (r: Response) => void;
    const { examen } = preparar(
      { url: URL_VOZ, takes: 0 },
      () => new Promise<Response>((resolve) => (responde = resolve)),
    );
    await examen.voiceSettled();
    const { cliente } = clienteFalso({ data: { url: URL_VOZ, takes: 0 }, error: null });
    for (const status of [200, 400]) {
      const lento = createSupabaseExam(cliente, SUPABASE, {
        fetch: () => new Promise<Response>((resolve) => (responde = resolve)),
      });
      const subida = lento.uploadVoice(INTENTO, 17, clip, false).catch(() => null);
      let lista = false;
      const espera = lento.voiceSettled().then(() => (lista = true));
      await new Promise((r) => setTimeout(r, 5));
      expect(lista).toBe(false);
      responde(new Response('{}', { status }));
      await espera;
      await subida;
      await lento.voiceSettled();
    }
  });

  it('el tope cubre también pedir la URL: si llega tarde, el audio ya no sale', async () => {
    let url!: (r: { data: unknown; error: null }) => void;
    const cliente = {
      functions: {
        invoke: () =>
          new Promise<{ data: unknown; error: null }>((resolve) => {
            url = resolve;
          }),
      },
    };
    const send = vi.fn(ok);
    const examen = createSupabaseExam(cliente, SUPABASE, { fetch: send, uploadTimeoutMs: 5 });
    const subida = fallo(examen.uploadVoice(INTENTO, 17, clip, false));
    await examen.voiceSettled();
    expect((await subida).reason).toBe('network');
    url({ data: { url: URL_VOZ, takes: 0 }, error: null });
    await new Promise((r) => setTimeout(r, 5));
    expect(send).not.toHaveBeenCalled();
  });

  it('Storage rechaza: unavailable; sin red o colgado: network', async () => {
    const mal = preparar(
      { url: URL_VOZ, takes: 0 },
      async () => new Response('x', { status: 400 }),
    );
    expect((await fallo(mal.examen.uploadVoice(INTENTO, 17, clip, false))).reason).toBe(
      'unavailable',
    );
    const { cliente } = clienteFalso({ data: { url: URL_VOZ, takes: 0 }, error: null });
    const colgado = createSupabaseExam(cliente, SUPABASE, {
      uploadTimeoutMs: 5,
      fetch: (_url, init) =>
        new Promise((_ok, mal) => init.signal!.addEventListener('abort', () => mal(new Error()))),
    });
    expect((await fallo(colgado.uploadVoice(INTENTO, 17, clip, false))).reason).toBe('network');
  });

  it.each([
    'https://otro.test/x?token=t',
    '/storage/v1/object/sign/examen-audio/a.mp3?token=t',
    RUTA,
    null,
  ])('una URL que no es de subida al bucket de voz (%s) no se usa', async (url) => {
    const { examen, send } = preparar({ url, takes: 0 }, ok);
    expect((await fallo(examen.uploadVoice(INTENTO, 17, clip, false))).reason).toBe('unavailable');
    expect(send).not.toHaveBeenCalled();
  });

  it('el estado trae las tomas del habla y el intento anulado', () => {
    const s = parseStatus({
      ...estado,
      attempt: {
        ...estado.attempt,
        questions: [{ slot: 17, skill: 'speak', question: 'Talk.', options: [], takes: 1 }],
      },
      annulled: { attempt_id: INTENTO, level: 'A1' },
    });
    expect(s.attempt!.questions[0]!.takes).toBe(1);
    expect(s.annulled).toEqual({ attemptId: INTENTO, level: 'A1' });
    expect(parseStatus(estado).annulled).toBeNull();
  });
});

describe('apelación (historia 10)', () => {
  const notas = { read: 100, write: 50, listen: null, speak: 25, total: 58 };
  const enRevision = {
    attempt_id: INTENTO,
    level: 'A1',
    skills: ['write'],
    status: 'en_revision',
    revision: 1,
  };

  it('manda el intento, las habilidades y la razón, y devuelve el estado', async () => {
    const { cliente, invoke } = clienteFalso({
      data: { ...estado, appeals: [enRevision] },
      error: null,
    });
    const s = await createSupabaseExam(cliente, SUPABASE).appeal(INTENTO, ['write'], 'Está bien');
    expect(invoke).toHaveBeenCalledWith('examen', {
      body: { op: 'apelar', attempt_id: INTENTO, habilidades: ['write'], razon: 'Está bien' },
    });
    expect(s.appeals).toEqual([
      { attemptId: INTENTO, level: 'A1', skills: ['write'], revision: 1, outcome: null },
    ]);
  });

  it('no apelable: invalid con su detalle; sin servidor, unavailable', async () => {
    const { cliente } = clienteFalso({
      data: null,
      error: http(400, { error: 'invalid', detalle: 'no_apelable' }),
    });
    const e = await fallo(createSupabaseExam(cliente, SUPABASE).appeal(INTENTO, ['write'], 'x'));
    expect([e.reason, e.detail]).toEqual(['invalid', 'no_apelable']);
    expect((await fallo(unavailableExam.appeal(INTENTO, ['write'], 'x'))).reason).toBe(
      'unavailable',
    );
  });

  it('una aplicada trae las dos notas; `null` con la función vieja y se salta lo que no vale', () => {
    const scores = { ...notas, write: 85, total: 70 };
    const aplicada = {
      ...enRevision,
      status: 'aplicada',
      revision: 2,
      answer: 'Sí se entiende',
      previous_scores: notas,
      scores,
      passed: false,
    };
    expect(parseStatus({ ...estado, appeals: [aplicada] }).appeals).toEqual([
      {
        attemptId: INTENTO,
        level: 'A1',
        skills: ['write'],
        revision: 2,
        outcome: { reason: 'Sí se entiende', previous: notas, scores, passed: false },
      },
    ]);
    expect(parseStatus(estado).appeals).toBeNull();
    expect(
      parseStatus({ ...estado, appeals: [null, { ...aplicada, scores: null }] }).appeals,
    ).toEqual([]);
  });
});
