import { describe, expect, it, vi } from 'vitest';
import { PROMPT_VERSION } from '../_shared/calificar';
import { FAKE_FAILURE_MARKER, FAKE_USAGE, fakeProvider, type AiProvider } from '../_shared/ia';
import {
  GRADING_BUDGET_MS,
  LISTEN_URL_SECONDS,
  bodyLimit,
  countsFrom,
  currentGrader,
  grade,
  handleExam,
  publicStatus,
  sameGrader,
  type ExamAi,
  type ExamAudio,
  type ExamDb,
  type ExamDeps,
} from './core';

const ANA = { id: '00000000-0000-4000-8000-00000000000a' };
const INTENTO = '00000000-0000-4000-8000-0000000000c1';
const LECTURA = {
  read: { count: 8, minutes: 20 },
  listen: { count: 0, minutes: 20 },
  write: { count: 0, minutes: 25 },
  speak: { count: 0, minutes: 15 },
};

/** Estado de la base con campos de más que nunca deben salir: clave, ids de pregunta y orden de opciones. */
const estadoConSecretos = (extra: Record<string, unknown> = {}) => ({
  level: 'A1',
  can_start: false,
  blocked: 'attempt_open',
  detalle: null,
  reopens_at: null,
  pending: [],
  attempt: {
    id: INTENTO,
    status: 'abierto',
    level: 'A1',
    started_at: '2026-12-13T15:00:00+00:00',
    lease_token: 'secreto',
    questions: [
      {
        slot: 1,
        skill: 'read',
        passage: 'Tom has 2 apples.',
        question: 'How many?',
        options: ['3', '2', '4', '5'],
        answer: null,
        correct_option: 'b',
        item_id: 'item-secreto',
        option_order: ['c', 'b', 'a', 'd'],
      },
    ],
  },
  result: null,
  sections: [{ skill: 'read', count: 8, minutes: 20, item_key: 'x' }],
  ...extra,
});

function base(over: Partial<ExamDb> = {}) {
  const db: ExamDb = {
    flagEnabled: vi.fn(async () => true),
    status: vi.fn(async () => estadoConSecretos()),
    start: vi.fn(async () => ({ attempt_id: INTENTO })),
    answer: vi.fn(async () => ({ ok: true })),
    submit: vi.fn(async () => ({ status: 'enviado' })),
    listen: vi.fn(async () => ({ path: AUDIO, plays: 1 })),
    claim: vi.fn(async () => ({
      lease: 'arriendo',
      level: 'A1',
      mode: 'examen',
      settings: LECTURA,
      answers: Array.from({ length: 8 }, (_, i) => ({
        slot: i + 1,
        skill: 'read',
        score: i < 6 ? 100 : 0,
      })),
    })),
    finalize: vi.fn(async () => ({ ok: true, events: true })),
    answerText: vi.fn(async () => ({ ok: true })),
    gradeAnswer: vi.fn(async () => ({ ok: true })),
    release: vi.fn(async () => ({ ok: true })),
    markPendingAi: vi.fn(async () => ({ ok: true })),
    aiRoom: vi.fn(async () => true),
    isPublisher: vi.fn(async () => true),
    aiTasks: vi.fn(async () => [
      { id: 'tarea-1', question: 'Describe your family.' },
      { id: 'tarea-2', question: 'Write to a new friend.' },
    ]),
    calibrationRecord: vi.fn(async () => ({ ok: true, within_band: true })),
    calibrationClose: vi.fn(async () => ({
      level: 'A1',
      skill: 'write',
      model: 'fake',
      version: PROMPT_VERSION,
      matches: 9,
      total: 10,
      calibrated: true,
      vigente: true,
    })),
    aiHold: vi.fn(async () => ({ ok: true as const, holdId: 'aparte-1' })),
    aiSettle: vi.fn(async () => undefined),
    ...over,
  };
  return db;
}

const FAKE_AI: ExamAi = { provider: fakeProvider, model: 'fake' };
const GRADER = { write: { model: 'fake', version: PROMPT_VERSION } };

/** Nombre opaco del audio de una escucha y su URL firmada (relativa al proyecto). */
const AUDIO = `${'ab'.repeat(32)}.mp3`;
const FIRMADA = `/storage/v1/object/sign/examen-audio/${AUDIO}?token=firma`;

const audioFalso = (): ExamAudio & { sign: ReturnType<typeof vi.fn> } => ({
  sign: vi.fn(async () => FIRMADA),
});

const deps = (
  db: ExamDb,
  user: { id: string } | null = ANA,
  ai: ExamAi = FAKE_AI,
  audio: ExamAudio = audioFalso(),
): ExamDeps => ({
  getUser: async () => user,
  db,
  ai,
  audio,
});

describe('función examen: entrada, sesión e interruptor', () => {
  it('sin sesión responde 401 y no toca la base', async () => {
    const db = base();
    expect(await handleExam({ op: 'estado' }, deps(db, null))).toEqual({
      status: 401,
      body: { error: 'unauthorized' },
    });
    expect(db.flagEnabled).not.toHaveBeenCalled();
  });

  it.each([
    null,
    [],
    { op: 'borrar' },
    { op: 'estado', modo: 'simulacro' },
    { op: 'enviar', attempt_id: 'abc' },
    { op: 'responder', attempt_id: INTENTO, slot: 0, opcion: 1 },
    { op: 'responder', attempt_id: INTENTO, slot: 1, opcion: 1.5 },
    { op: 'responder', attempt_id: INTENTO, slot: 1 },
    { op: 'escuchar', attempt_id: INTENTO },
    { op: 'escuchar', attempt_id: INTENTO, slot: 0 },
    { op: 'escuchar', attempt_id: 'abc', slot: 9 },
    { op: 'escuchar', attempt_id: INTENTO, slot: 9, reintento: 'sí' },
  ])('entrada inválida %j: 400', async (body) => {
    expect((await handleExam(body, deps(base()))).status).toBe(400);
  });

  it('sin interruptor: 403 flag_off', async () => {
    const db = base({ flagEnabled: vi.fn(async () => false) });
    expect(await handleExam({ op: 'estado' }, deps(db))).toEqual({
      status: 403,
      body: { error: 'flag_off' },
    });
    expect(db.status).not.toHaveBeenCalled();
  });

  it('si la base falla: 503', async () => {
    const db = base({
      status: vi.fn(async () => {
        throw new Error('caída');
      }),
    });
    expect(await handleExam({ op: 'estado' }, deps(db))).toEqual({
      status: 503,
      body: { error: 'unavailable' },
    });
  });
});

describe('ninguna respuesta lleva la clave ni metadatos de opciones', () => {
  const prohibido = /correct|item_id|item_key|option_order|lease|secreto|pending/;

  it('estado copia solo los campos conocidos', async () => {
    const r = await handleExam({ op: 'estado' }, deps(base()));
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(prohibido);
    expect(r.body).toEqual({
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
            options: ['3', '2', '4', '5'],
            answer: null,
            text: null,
          },
        ],
      },
      result: null,
      sections: [{ skill: 'read', count: 8, minutes: 20 }],
    });
  });

  it('empezar, responder y enviar tampoco', async () => {
    for (const body of [
      { op: 'empezar' },
      { op: 'responder', attempt_id: INTENTO, slot: 1, opcion: 2 },
      { op: 'enviar', attempt_id: INTENTO },
    ]) {
      const r = await handleExam(body, deps(base()));
      expect(r.status, JSON.stringify(body)).toBe(200);
      expect(JSON.stringify(r.body)).not.toMatch(prohibido);
    }
  });

  it('responder solo confirma', async () => {
    const db = base();
    const r = await handleExam(
      { op: 'responder', attempt_id: INTENTO, slot: 3, opcion: 2 },
      deps(db),
    );
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(db.answer).toHaveBeenCalledWith(ANA.id, INTENTO, 3, 2);
  });
});

describe('empezar', () => {
  it.each([
    [{ error: 'attempt_open' }, 409, { error: 'attempt_open' }],
    [
      { error: 'attempt_used', reopens_at: '2026-12-14T05:00:00+00:00' },
      409,
      { error: 'attempt_used', reopens_at: '2026-12-14T05:00:00+00:00' },
    ],
    [
      { error: 'not_eligible', detalle: 'sin_banco' },
      422,
      { error: 'not_eligible', detalle: 'sin_banco' },
    ],
    [{ error: 'flag_off' }, 403, { error: 'flag_off' }],
    // Reserva de IA del examen agotada (AD-46): nada se guarda y la app puede reintentar otro día.
    [{ error: 'quota' }, 429, { error: 'quota' }],
    [{ error: 'raro' }, 503, { error: 'unavailable' }],
  ])('%j → %i', async (row, status, body) => {
    const db = base({ start: vi.fn(async () => row) });
    expect(await handleExam({ op: 'empezar' }, deps(db))).toEqual({ status, body });
  });

  it('califica antes lo vencido de días anteriores', async () => {
    const status = vi
      .fn()
      .mockResolvedValueOnce(estadoConSecretos({ pending: [INTENTO] }))
      .mockResolvedValue(estadoConSecretos());
    const db = base({ status });
    await handleExam({ op: 'empezar' }, deps(db));
    expect(db.claim).toHaveBeenCalledWith(INTENTO);
    expect(db.finalize).toHaveBeenCalledBefore(db.start as ReturnType<typeof vi.fn>);
  });
});

describe('enviar y calificar', () => {
  it('enviar califica lo pendiente con la regla y devuelve el estado', async () => {
    const status = vi
      .fn()
      .mockResolvedValueOnce(estadoConSecretos({ pending: [INTENTO] }))
      .mockResolvedValue(
        estadoConSecretos({
          attempt: null,
          result: {
            attempt_id: INTENTO,
            level: 'A1',
            passed: true,
            scores: { read: 75, write: null, listen: null, speak: null, total: 75 },
          },
        }),
      );
    const db = base({ status });
    const r = await handleExam({ op: 'enviar', attempt_id: INTENTO }, deps(db));
    expect(db.finalize).toHaveBeenCalledWith(
      INTENTO,
      { read: 75, write: null, listen: null, speak: null, total: 75 },
      true,
      'arriendo',
    );
    expect(r.body.result).toEqual({
      attempt_id: INTENTO,
      level: 'A1',
      passed: true,
      scores: { read: 75, write: null, listen: null, speak: null, total: 75 },
    });
  });

  it('doble enviar: sin pendientes no recalifica', async () => {
    const db = base({ submit: vi.fn(async () => ({ status: 'calificado' })) });
    const r = await handleExam({ op: 'enviar', attempt_id: INTENTO }, deps(db));
    expect(r.status).toBe(200);
    expect(db.claim).not.toHaveBeenCalled();
    expect(db.finalize).not.toHaveBeenCalled();
  });

  it('enviar un intento ajeno o inexistente: 400', async () => {
    const db = base({ submit: vi.fn(async () => ({ error: 'invalid' })) });
    expect((await handleExam({ op: 'enviar', attempt_id: INTENTO }, deps(db))).status).toBe(400);
  });

  it('estado reintenta finalizar un intento con el arriendo vencido', async () => {
    const status = vi
      .fn()
      .mockResolvedValueOnce(estadoConSecretos({ pending: [INTENTO] }))
      .mockResolvedValue(estadoConSecretos());
    const db = base({ status });
    await handleExam({ op: 'estado' }, deps(db));
    expect(db.claim).toHaveBeenCalledWith(INTENTO);
    expect(db.finalize).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('sin arriendo (lo califica otra pestaña) no finaliza', async () => {
    const db = base({ claim: vi.fn(async () => ({ error: 'not_claimable' })) });
    expect(await grade(db, INTENTO)).toBe('skipped');
    expect(db.finalize).not.toHaveBeenCalled();
  });

  it('5 de 8 no aprueba', async () => {
    const db = base({
      claim: vi.fn(async () => ({
        lease: 'arriendo',
        settings: LECTURA,
        answers: Array.from({ length: 8 }, (_, i) => ({
          slot: i + 1,
          skill: 'read',
          score: i < 5 ? 100 : 0,
        })),
      })),
    });
    await grade(db, INTENTO);
    expect(db.finalize).toHaveBeenCalledWith(
      INTENTO,
      { read: 63, write: null, listen: null, speak: null, total: 63 },
      false,
      'arriendo',
    );
  });
});

describe('ayudas', () => {
  it('countsFrom lee las cantidades de los ajustes copiados', () => {
    expect(countsFrom(LECTURA)).toEqual({ read: 8, write: 0, listen: 0, speak: 0 });
    expect(countsFrom(null)).toEqual({ read: 0, write: 0, listen: 0, speak: 0 });
  });

  it('publicStatus con un estado vacío no inventa nada', () => {
    expect(publicStatus({})).toMatchObject({ level: null, can_start: false, attempt: null });
  });
});

// Escritura (historia 5) ---------------------------------------------------------------------------------

const CON_ESCRITURA = { ...LECTURA, write: { count: 2, minutes: 25 } };

/** Arriendo de un intento con 8 lecturas (6 bien) y 2 escrituras sin nota. */
const reclamo = (textos: [string, string], extra: Record<string, unknown> = {}) => ({
  lease: 'arriendo',
  level: 'A1',
  mode: 'examen',
  settings: CON_ESCRITURA,
  grader: GRADER,
  answers: [
    ...Array.from({ length: 8 }, (_, i) => ({
      slot: i + 1,
      skill: 'read',
      score: i < 6 ? 100 : 0,
    })),
    { slot: 9, skill: 'write', score: null, text: textos[0], question: 'Describe your family.' },
    { slot: 10, skill: 'write', score: null, text: textos[1], question: 'Write to a friend.' },
  ],
  ...extra,
});

describe('responder en escritura', () => {
  it('guarda el texto y solo confirma', async () => {
    const db = base();
    const r = await handleExam(
      { op: 'responder', attempt_id: INTENTO, slot: 9, texto: 'My name is Ana.' },
      deps(db),
    );
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(db.answerText).toHaveBeenCalledWith(ANA.id, INTENTO, 9, 'My name is Ana.');
    expect(db.answer).not.toHaveBeenCalled();
  });

  it.each([
    { op: 'responder', attempt_id: INTENTO, slot: 9, texto: 'x'.repeat(1001) },
    { op: 'responder', attempt_id: INTENTO, slot: 9, texto: 3 },
    { op: 'responder', attempt_id: INTENTO, slot: 9, texto: 'hola', opcion: 1 },
  ])('texto inválido: 400', async (body) => {
    const db = base();
    expect((await handleExam(body, deps(db))).status).toBe(400);
    expect(db.answerText).not.toHaveBeenCalled();
  });

  it('1.000 caracteres (aunque sean de dos unidades) valen', async () => {
    const db = base();
    const texto = '😀'.repeat(1000);
    expect(
      (await handleExam({ op: 'responder', attempt_id: INTENTO, slot: 9, texto }, deps(db))).status,
    ).toBe(200);
  });

  it('un slot que no es de escritura o un intento cerrado: lo que diga la base', async () => {
    const db = base({ answerText: vi.fn(async () => ({ error: 'invalid' })) });
    expect(
      (await handleExam({ op: 'responder', attempt_id: INTENTO, slot: 1, texto: 'a' }, deps(db)))
        .status,
    ).toBe(400);
  });

  it('el límite del cuerpo depende de la operación', () => {
    expect(bodyLimit({ op: 'responder' })).toBe(4096);
    expect(bodyLimit({ op: 'calibrar' })).toBe(8192);
    expect(bodyLimit({ op: 'estado' })).toBe(2048);
    expect(bodyLimit(null)).toBe(2048);
  });
});

describe('calificar la escritura', () => {
  it('califica cada escritura una vez, la cobra y finaliza con el promedio', async () => {
    const db = base({ claim: vi.fn(async () => reclamo(['My family is big.', 'Hi! I am Ana.'])) });
    expect(await grade(db, INTENTO, { ai: FAKE_AI })).toBe('graded');
    expect(db.gradeAnswer).toHaveBeenCalledTimes(2);
    expect(db.gradeAnswer).toHaveBeenCalledWith(
      INTENTO,
      9,
      80,
      {
        criteria: { task: 80, language: 80, organization: 80 },
        comment: 'Respuesta de prueba.',
        model: 'fake',
        version: PROMPT_VERSION,
      },
      {
        input_tokens: FAKE_USAGE.inputTokens,
        output_tokens: FAKE_USAGE.outputTokens,
        audio_seconds: 0,
      },
      'arriendo',
    );
    expect(db.aiRoom).toHaveBeenCalledTimes(2);
    expect(db.finalize).toHaveBeenCalledWith(
      INTENTO,
      { read: 75, write: 80, listen: null, speak: null, total: 78 },
      true,
      'arriendo',
    );
  });

  it('el texto de la tarea (passage) llega a la IA con el enunciado', async () => {
    const chat = vi.fn(fakeProvider.chat);
    const ai: ExamAi = { provider: { ...fakeProvider, chat }, model: 'fake' };
    const r = reclamo(['My family is big.', '']);
    (r.answers[8] as Record<string, unknown>).passage = 'Read <this> email.';
    const db = base({ claim: vi.fn(async () => r) });
    await grade(db, INTENTO, { ai });
    const user = (chat.mock.calls[0]![0] as { content: string }[])[1]!.content;
    expect(user).toContain('Task text: Read &lt;this&gt; email.\nTask: Describe your family.');
  });

  it('calibrar manda el texto de la tarea al proponer y al calificar', async () => {
    const chat = vi.fn(fakeProvider.chat);
    const db = base({
      aiTasks: vi.fn(async () => [{ id: 'tarea-1', question: 'Reply.', passage: 'Hi, I am Tom.' }]),
    });
    const d = deps(db, ANA, { provider: { ...fakeProvider, chat }, model: 'fake' });
    await handleExam(
      { op: 'calibrar', paso: 'proponer', nivel: 'A1', habilidad: 'write', indice: 1 },
      d,
    );
    await handleExam(
      {
        op: 'calibrar',
        paso: 'calificar',
        corrida: '00000000-0000-4000-8000-0000000000f1',
        nivel: 'A1',
        habilidad: 'write',
        indice: 1,
        tarea_id: 'tarea-1',
        texto: 'Hi Tom.',
        marcas: 's t n s s',
      },
      d,
    );
    for (const call of chat.mock.calls) {
      expect((call[0] as { content: string }[])[1]!.content).toContain(
        'Task text: Hi, I am Tom.\nTask: Reply.',
      );
    }
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it('una escritura vacía vale 0 sin llamar a la IA', async () => {
    const chat = vi.fn(fakeProvider.chat);
    const ai: ExamAi = { provider: { ...fakeProvider, chat }, model: 'fake' };
    const db = base({ claim: vi.fn(async () => reclamo(['   ', ''])) });
    expect(await grade(db, INTENTO, { ai })).toBe('graded');
    expect(chat).not.toHaveBeenCalled();
    expect(db.gradeAnswer).toHaveBeenCalledWith(INTENTO, 9, 0, { empty: true }, null, 'arriendo');
    expect(db.finalize).toHaveBeenCalledWith(
      INTENTO,
      { read: 75, write: 0, listen: null, speak: null, total: 38 },
      false,
      'arriendo',
    );
  });

  it('fuera de tema (tarea < 20): la nota es la de la tarea', async () => {
    const provider: AiProvider = {
      ...fakeProvider,
      chat: async () => ({
        content: { task: 10, language: 90, organization: 90, comment: 'x' },
        usage: FAKE_USAGE,
      }),
    };
    const db = base({ claim: vi.fn(async () => reclamo(['The weather is nice.', ''])) });
    await grade(db, INTENTO, { ai: { provider, model: 'fake' } });
    expect((db.gradeAnswer as ReturnType<typeof vi.fn>).mock.calls[0]![2]).toBe(10);
  });

  it('falla de la IA: pendiente_ia, conserva lo calificado y no finaliza', async () => {
    const db = base({
      claim: vi.fn(async () => reclamo(['My family is big.', `Hola ${FAKE_FAILURE_MARKER}`])),
    });
    expect(await grade(db, INTENTO, { ai: FAKE_AI })).toBe('pending');
    expect(db.gradeAnswer).toHaveBeenCalledTimes(1);
    expect(db.markPendingAi).toHaveBeenCalledWith(INTENTO, 'arriendo', {
      input_tokens: 0,
      output_tokens: 0,
      audio_seconds: 0,
    });
    expect(db.finalize).not.toHaveBeenCalled();
  });

  it('JSON sin la rúbrica tras 1 reintento: pendiente_ia, cobrando los dos intentos', async () => {
    const chat = vi.fn(async () => ({ content: '{"nota": 5}', usage: FAKE_USAGE }));
    const db = base({ claim: vi.fn(async () => reclamo(['My family is big.', ''])) });
    expect(
      await grade(db, INTENTO, { ai: { provider: { ...fakeProvider, chat }, model: 'fake' } }),
    ).toBe('pending');
    expect(chat).toHaveBeenCalledTimes(2);
    expect(db.markPendingAi).toHaveBeenCalledWith(INTENTO, 'arriendo', {
      input_tokens: 600,
      output_tokens: 40,
      audio_seconds: 0,
    });
  });

  it('con otro EXAM_MODEL o versión que los del intento: pendiente_ia sin llamar a la IA', async () => {
    const db = base({
      claim: vi.fn(async () =>
        reclamo(['My family is big.', ''], {
          grader: { write: { model: 'otro', version: PROMPT_VERSION } },
        }),
      ),
    });
    expect(await grade(db, INTENTO, { ai: FAKE_AI })).toBe('pending');
    expect(db.gradeAnswer).not.toHaveBeenCalled();
    expect(db.markPendingAi).toHaveBeenCalledWith(INTENTO, 'arriendo', null);
  });

  it('sin proveedor: pendiente_ia', async () => {
    const db = base({ claim: vi.fn(async () => reclamo(['My family is big.', ''])) });
    expect(await grade(db, INTENTO, { ai: { provider: null, model: 'fake' } })).toBe('pending');
  });

  it('sin cupo en el aparte del intento: pendiente_ia', async () => {
    const db = base({
      claim: vi.fn(async () => reclamo(['My family is big.', ''])),
      aiRoom: vi.fn(async () => false),
    });
    expect(await grade(db, INTENTO, { ai: FAKE_AI })).toBe('pending');
    expect(db.gradeAnswer).not.toHaveBeenCalled();
  });

  it('sin tiempo: devuelve el intento a enviado', async () => {
    const db = base({ claim: vi.fn(async () => reclamo(['My family is big.', 'Hi.'])) });
    expect(await grade(db, INTENTO, { ai: FAKE_AI, deadline: 100, now: () => 100 })).toBe(
      'released',
    );
    expect(db.release).toHaveBeenCalledWith(INTENTO, 'arriendo');
    expect(db.finalize).not.toHaveBeenCalled();
  });

  it('si otra pestaña ya guardó la nota, no finaliza', async () => {
    const db = base({
      claim: vi.fn(async () => reclamo(['My family is big.', ''])),
      gradeAnswer: vi.fn(async () => ({ error: 'graded' })),
    });
    expect(await grade(db, INTENTO, { ai: FAKE_AI })).toBe('skipped');
    expect(db.finalize).not.toHaveBeenCalled();
  });

  it('estado pasa la combinación actual y un tope de tiempo a la calificación', async () => {
    let t = 0;
    const status = vi
      .fn()
      .mockResolvedValueOnce(estadoConSecretos({ pending: [INTENTO] }))
      .mockResolvedValue(estadoConSecretos());
    const db = base({
      status,
      claim: vi.fn(async () => {
        t += GRADING_BUDGET_MS;
        return reclamo(['My family is big.', '']);
      }),
    });
    await handleExam({ op: 'estado' }, { ...deps(db), now: () => t });
    expect(status).toHaveBeenCalledWith(ANA.id, GRADER);
    expect(db.release).toHaveBeenCalled();
  });

  it('empezar manda la combinación actual; sin proveedor, ninguna', async () => {
    const db = base();
    await handleExam({ op: 'empezar' }, deps(db));
    expect(db.start).toHaveBeenCalledWith(ANA.id, GRADER);
    const sin = base();
    await handleExam({ op: 'empezar' }, deps(sin, ANA, { provider: null, model: 'fake' }));
    expect(sin.start).toHaveBeenCalledWith(ANA.id, null);
  });

  it('not_calibrated llega como not_eligible con detalle', async () => {
    const db = base({
      start: vi.fn(async () => ({ error: 'not_eligible', detalle: 'not_calibrated' })),
    });
    expect(await handleExam({ op: 'empezar' }, deps(db))).toEqual({
      status: 422,
      body: { error: 'not_eligible', detalle: 'not_calibrated' },
    });
  });

  it('la combinación: mismo modelo y versión', () => {
    expect(sameGrader(GRADER, currentGrader(FAKE_AI))).toBe(true);
    expect(sameGrader({ write: { model: 'fake', version: 'a1-v1' } }, currentGrader(FAKE_AI))).toBe(
      false,
    );
    expect(sameGrader(null, currentGrader(FAKE_AI))).toBe(false);
    expect(currentGrader({ provider: null, model: 'fake' })).toBeNull();
  });

  it('estado muestra el texto guardado de la escritura', () => {
    const r = publicStatus(
      estadoConSecretos({
        attempt: {
          id: INTENTO,
          status: 'abierto',
          level: 'A1',
          questions: [
            {
              slot: 9,
              skill: 'write',
              question: 'Q',
              options: [],
              answer: null,
              text: 'Hi',
              detail: 'x',
            },
          ],
        },
      }),
    );
    expect((r.attempt as { questions: unknown[] }).questions[0]).toEqual({
      slot: 9,
      skill: 'write',
      passage: null,
      question: 'Q',
      options: [],
      answer: null,
      text: 'Hi',
    });
  });
});

// Calibración (historia 5; AD-43) ------------------------------------------------------------------------

const CORRIDA = '00000000-0000-4000-8000-0000000000f1';

describe('calibrar', () => {
  const proponer = { op: 'calibrar', paso: 'proponer', nivel: 'A1', habilidad: 'write', indice: 3 };
  const calificar = {
    op: 'calibrar',
    paso: 'calificar',
    corrida: CORRIDA,
    nivel: 'A1',
    habilidad: 'write',
    indice: 3,
    tarea_id: 'tarea-1',
    texto: 'My family is big. My mother is 40.',
    marcas: 's t n s s',
  };

  it('no publicador: 403 forbidden, sin llamar a la IA ni a la base', async () => {
    const chat = vi.fn(fakeProvider.chat);
    const db = base({ isPublisher: vi.fn(async () => false) });
    for (const body of [proponer, calificar]) {
      expect(
        await handleExam(
          body,
          deps(db, ANA, { provider: { ...fakeProvider, chat }, model: 'fake' }),
        ),
      ).toEqual({ status: 403, body: { error: 'forbidden' } });
    }
    expect(chat).not.toHaveBeenCalled();
    expect(db.aiHold).not.toHaveBeenCalled();
  });

  it('no exige el interruptor', async () => {
    const db = base({ flagEnabled: vi.fn(async () => false) });
    expect((await handleExam(proponer, deps(db))).status).toBe(200);
  });

  it('proponer: una respuesta para la tarea que toca, cobrada a calibrar', async () => {
    const db = base();
    const r = await handleExam(proponer, deps(db));
    expect(r).toEqual({
      status: 200,
      body: {
        indice: 3,
        tarea_id: 'tarea-1',
        tarea: 'Describe your family.',
        pedido: expect.stringContaining('weak'),
        texto: 'That sounds great! Can you tell me more?',
      },
    });
    expect(db.aiHold).toHaveBeenCalledTimes(1);
    expect(db.aiSettle).toHaveBeenCalledWith(ANA.id, 'aparte-1', FAKE_USAGE);
  });

  it('calificar: guarda la respuesta con la nota del chequeo y la de la IA', async () => {
    const db = base();
    const r = await handleExam(calificar, deps(db));
    expect(r).toEqual({
      status: 200,
      body: { indice: 3, referencia: 85, nota_ia: 80, en_banda: true },
    });
    expect(db.calibrationRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ANA.id,
        run: CORRIDA,
        level: 'A1',
        skill: 'write',
        model: 'fake',
        version: PROMPT_VERSION,
        slot: 3,
        itemKey: 'tarea-1',
        marks: 's t n s s',
        reference: 85,
        aiScore: 80,
      }),
    );
    expect(JSON.stringify(r.body)).not.toMatch(/criteria|detail|comment/);
  });

  it('calificar con una tarea que no es del banco: 400', async () => {
    expect((await handleExam({ ...calificar, tarea_id: 'otra' }, deps(base()))).status).toBe(400);
  });

  it.each([
    { ...calificar, marcas: 's x n s s' },
    { ...calificar, texto: '' },
    { ...calificar, indice: 11 },
    { ...calificar, habilidad: 'speak' },
    { ...calificar, corrida: 'abc' },
    { op: 'calibrar', paso: 'cerrar', habilidad: 'write' },
    { op: 'calibrar', paso: 'otro', habilidad: 'write', nivel: 'A1', indice: 1 },
  ])('entrada inválida: 400', async (body) => {
    expect((await handleExam(body, deps(base()))).status).toBe(400);
  });

  it('falla de la IA: 503 ai_unavailable, sin guardar; ajusta el aparte igual', async () => {
    const db = base();
    const r = await handleExam({ ...calificar, texto: `Hola ${FAKE_FAILURE_MARKER}` }, deps(db));
    expect(r).toEqual({ status: 503, body: { error: 'ai_unavailable' } });
    expect(db.calibrationRecord).not.toHaveBeenCalled();
    expect(db.aiSettle).toHaveBeenCalled();
  });

  it('sin cupo en el fondo del examen: 429 quota', async () => {
    const db = base({ aiHold: vi.fn(async () => ({ ok: false as const })) });
    expect(await handleExam(proponer, deps(db))).toEqual({ status: 429, body: { error: 'quota' } });
  });

  it('sin tareas de escritura en el banco: 422 sin_banco', async () => {
    const db = base({ aiTasks: vi.fn(async () => []) });
    expect(await handleExam(proponer, deps(db))).toEqual({
      status: 422,
      body: { error: 'not_eligible', detalle: 'sin_banco' },
    });
  });

  it('cerrar: dice cuántas cayeron en banda y si quedó calibrada', async () => {
    const db = base();
    expect(
      await handleExam(
        { op: 'calibrar', paso: 'cerrar', corrida: CORRIDA, habilidad: 'write' },
        deps(db),
      ),
    ).toEqual({
      status: 200,
      body: {
        nivel: 'A1',
        habilidad: 'write',
        modelo: 'fake',
        version: PROMPT_VERSION,
        aciertos: 9,
        total: 10,
        calibrado: true,
        vigente: true,
      },
    });
  });

  it('cerrar con menos de 10: 400 invalid', async () => {
    const db = base({
      calibrationClose: vi.fn(async () => ({ error: 'invalid', detalle: 'incompleta' })),
    });
    expect(
      await handleExam(
        { op: 'calibrar', paso: 'cerrar', corrida: CORRIDA, habilidad: 'write' },
        deps(db),
      ),
    ).toEqual({ status: 400, body: { error: 'invalid', detalle: 'incompleta' } });
  });
});

describe('escuchar (historia 3)', () => {
  const ESCUCHA = {
    slot: 9,
    skill: 'listen',
    passage: null,
    question: 'What does Ana want?',
    options: ['tea', 'coffee', 'water', 'milk'],
    answer: null,
    plays: 1,
    transcript: 'Hi, I am Ana. I want a cup of tea.',
    audio_path: AUDIO,
    item_key: 'escucha-1',
  };

  /** Busca en todo el JSON (claves y valores) lo que nunca debe salir. */
  function secretos(x: unknown, ruta = '$'): string[] {
    if (Array.isArray(x)) return x.flatMap((v, i) => secretos(v, `${ruta}[${i}]`));
    if (x && typeof x === 'object') {
      return Object.entries(x).flatMap(([k, v]) => [
        ...(/transcript|audio_path|item_key/.test(k) ? [`${ruta}.${k}`] : []),
        ...secretos(v, `${ruta}.${k}`),
      ]);
    }
    return typeof x === 'string' && /cup of tea|escucha-1/.test(x) ? [ruta] : [];
  }

  it('estado trae plays en la escucha, sin frase, ruta ni URL', async () => {
    const db = base({
      status: vi.fn(async () =>
        estadoConSecretos({
          attempt: { ...estadoConSecretos().attempt, questions: [ESCUCHA] },
        }),
      ),
    });
    const r = await handleExam({ op: 'estado' }, deps(db));
    expect((r.body.attempt as { questions: unknown[] }).questions).toEqual([
      {
        slot: 9,
        skill: 'listen',
        passage: null,
        question: 'What does Ana want?',
        options: ['tea', 'coffee', 'water', 'milk'],
        answer: null,
        text: null,
        plays: 1,
      },
    ]);
    expect(secretos(r.body)).toEqual([]);
    expect(JSON.stringify(r.body)).not.toMatch(/\.mp3|storage/);
  });

  it('una escucha sin plays de la base sale con 0; la lectura no trae plays', async () => {
    const { plays: _, ...sinPlays } = ESCUCHA;
    const r = publicStatus(
      estadoConSecretos({
        attempt: {
          ...estadoConSecretos().attempt,
          questions: [sinPlays, estadoConSecretos().attempt.questions[0]],
        },
      }),
    );
    const qs = (r.attempt as { questions: Record<string, unknown>[] }).questions;
    expect(qs[0]!.plays).toBe(0);
    expect(qs[1]).not.toHaveProperty('plays');
  });

  it('cuenta en la base y solo entonces firma 180 s; devuelve la ruta firmada relativa', async () => {
    const db = base();
    const audio = audioFalso();
    const r = await handleExam(
      { op: 'escuchar', attempt_id: INTENTO, slot: 9 },
      deps(db, ANA, FAKE_AI, audio),
    );
    expect(r).toEqual({ status: 200, body: { url: FIRMADA, plays: 1 } });
    expect(db.listen).toHaveBeenCalledWith(ANA.id, INTENTO, 9, false);
    expect(LISTEN_URL_SECONDS).toBe(180);
    expect(audio.sign).toHaveBeenCalledWith(AUDIO, 180);
    expect(db.listen).toHaveBeenCalledBefore(audio.sign);
  });

  it('un reintento pasa a la base como tal', async () => {
    const db = base();
    await handleExam({ op: 'escuchar', attempt_id: INTENTO, slot: 9, reintento: true }, deps(db));
    expect(db.listen).toHaveBeenCalledWith(ANA.id, INTENTO, 9, true);
  });

  it.each([
    [
      { error: 'invalid', detalle: 'listen_used' },
      400,
      { error: 'invalid', detalle: 'listen_used' },
    ],
    [{ error: 'invalid', detalle: 'cerrado' }, 400, { error: 'invalid', detalle: 'cerrado' }],
    [{ error: 'invalid' }, 400, { error: 'invalid' }],
  ])('%j → %i sin firmar', async (row, status, body) => {
    const db = base({ listen: vi.fn(async () => row) });
    const audio = audioFalso();
    expect(
      await handleExam(
        { op: 'escuchar', attempt_id: INTENTO, slot: 9 },
        deps(db, ANA, FAKE_AI, audio),
      ),
    ).toEqual({ status, body });
    expect(audio.sign).not.toHaveBeenCalled();
  });

  it('sin interruptor no cuenta ni firma', async () => {
    const db = base({ flagEnabled: vi.fn(async () => false) });
    const audio = audioFalso();
    expect(
      (
        await handleExam(
          { op: 'escuchar', attempt_id: INTENTO, slot: 9 },
          deps(db, ANA, FAKE_AI, audio),
        )
      ).status,
    ).toBe(403);
    expect(db.listen).not.toHaveBeenCalled();
    expect(audio.sign).not.toHaveBeenCalled();
  });

  it('una ruta que no es hash no se firma; si firmar falla: 503', async () => {
    const audio = audioFalso();
    const raro = base({ listen: vi.fn(async () => ({ path: '../otro/archivo.mp3', plays: 1 })) });
    expect(
      await handleExam(
        { op: 'escuchar', attempt_id: INTENTO, slot: 9 },
        deps(raro, ANA, FAKE_AI, audio),
      ),
    ).toEqual({ status: 503, body: { error: 'unavailable' } });
    expect(audio.sign).not.toHaveBeenCalled();
    const caido: ExamAudio = {
      sign: vi.fn(async () => {
        throw new Error('storage');
      }),
    };
    expect(
      await handleExam(
        { op: 'escuchar', attempt_id: INTENTO, slot: 9 },
        deps(base(), ANA, FAKE_AI, caido),
      ),
    ).toEqual({ status: 503, body: { error: 'unavailable' } });
  });

  it('ninguna respuesta de ninguna operación lleva frase, ruta ni item_key', async () => {
    const conSecretos = estadoConSecretos({
      attempt: { ...estadoConSecretos().attempt, questions: [ESCUCHA] },
    });
    const db = base({
      status: vi.fn(async () => conSecretos),
      listen: vi.fn(async () => ({
        path: AUDIO,
        plays: 2,
        transcript: ESCUCHA.transcript,
        item_key: 'escucha-1',
      })),
    });
    for (const body of [
      { op: 'estado' },
      { op: 'empezar' },
      { op: 'responder', attempt_id: INTENTO, slot: 9, opcion: 0 },
      { op: 'escuchar', attempt_id: INTENTO, slot: 9 },
      { op: 'enviar', attempt_id: INTENTO },
    ]) {
      const r = await handleExam(body, deps(db));
      expect(r.status, JSON.stringify(body)).toBe(200);
      expect(secretos(r.body), JSON.stringify(body)).toEqual([]);
    }
  });

  it('el cuerpo de escuchar cabe en 2 KB', () => {
    expect(bodyLimit({ op: 'escuchar' })).toBe(2048);
  });

  it('la nota de escucha entra al total con la regla 75/60', async () => {
    const db = base({
      claim: vi.fn(async () => ({
        lease: 'arriendo',
        settings: { ...LECTURA, listen: { count: 8, minutes: 20 } },
        answers: [
          ...Array.from({ length: 8 }, (_, i) => ({ slot: i + 1, skill: 'read', score: 100 })),
          ...Array.from({ length: 8 }, (_, i) => ({
            slot: i + 9,
            skill: 'listen',
            score: i < 6 ? 100 : 0,
          })),
        ],
      })),
    });
    await grade(db, INTENTO);
    expect(db.finalize).toHaveBeenCalledWith(
      INTENTO,
      { read: 100, write: null, listen: 75, speak: null, total: 88 },
      true,
      'arriendo',
    );
  });
});
