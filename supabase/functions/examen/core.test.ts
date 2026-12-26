import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROMPT_VERSION, SPEAK_PROMPT_VERSION } from '../_shared/calificar';
import {
  FAKE_AUDIO_SECONDS,
  FAKE_FAILURE_MARKER,
  FAKE_SILENCE_MARKER,
  FAKE_TRANSCRIPT,
  FAKE_USAGE,
  fakeProvider,
  type AiProvider,
} from '../_shared/ia';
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
  type ExamVoice,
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
    section: {
      skill: 'read',
      open: true,
      remaining_s: 1100,
      next: { skill: 'listen', seconds: 1200, item_key: 'x' },
      section_started_at: 'secreto',
    },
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
  mocks: { used: 1, limit: 2, passed: true, attempt_id: 'secreto' },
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
    voiceTake: vi.fn(async () => ({ path: TOMA, takes: 0 })),
    section: vi.fn(async () => ({ ok: true })),
    saveTranscript: vi.fn(async () => ({ ok: true })),
    voiceExpired: vi.fn(async () => []),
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
    appeal: vi.fn(async () => ({ ok: true, created: true, status: 'en_revision' })),
    appealApply: vi.fn(async () => ({ ok: true, applied: true, events: true })),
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
const GRADER = {
  write: { model: 'fake', version: PROMPT_VERSION },
  speak: { model: 'fake', version: SPEAK_PROMPT_VERSION },
};

/** Nombre opaco del audio de una escucha y su URL firmada (relativa al proyecto). */
const AUDIO = `${'ab'.repeat(32)}.mp3`;
const FIRMADA = `/storage/v1/object/sign/examen-audio/${AUDIO}?token=firma`;

const audioFalso = (): ExamAudio & { sign: ReturnType<typeof vi.fn> } => ({
  sign: vi.fn(async () => FIRMADA),
});

/** Ruta de una toma de voz (slot 11, toma 1) y su URL firmada de subida. */
const SLOT_VOZ = `${ANA.id}/${INTENTO}/11`;
const TOMA = `${SLOT_VOZ}-1`;
const SUBIDA = `/storage/v1/object/upload/sign/examen-voz/${TOMA}?token=firma`;

const vozFalsa = (audio = 'webm', over: Partial<ExamVoice> = {}) => ({
  signUpload: vi.fn(async (path: string) => SUBIDA.replace(TOMA, path)),
  download: vi.fn(async (_path: string) => new TextEncoder().encode(audio)),
  remove: vi.fn(async (_paths: string[]) => undefined),
  ...over,
});

const deps = (
  db: ExamDb,
  user: { id: string } | null = ANA,
  ai: ExamAi = FAKE_AI,
  audio: ExamAudio = audioFalso(),
  voice: ExamVoice = vozFalsa(),
): ExamDeps => ({
  getUser: async () => user,
  db,
  ai,
  audio,
  voice,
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
    { op: 'estado', modo: 'ubicacion' },
    { op: 'empezar', modo: null },
    { op: 'enviar', attempt_id: 'abc' },
    { op: 'responder', attempt_id: INTENTO, slot: 0, opcion: 1 },
    { op: 'responder', attempt_id: INTENTO, slot: 1, opcion: 1.5 },
    { op: 'responder', attempt_id: INTENTO, slot: 1 },
    { op: 'escuchar', attempt_id: INTENTO },
    { op: 'escuchar', attempt_id: INTENTO, slot: 0 },
    { op: 'escuchar', attempt_id: 'abc', slot: 9 },
    { op: 'escuchar', attempt_id: INTENTO, slot: 9, reintento: 'sí' },
    { op: 'url_voz', attempt_id: INTENTO },
    { op: 'url_voz', attempt_id: 'abc', slot: 11 },
    { op: 'url_voz', attempt_id: INTENTO, slot: 11, regrabar: 1 },
    { op: 'seccion', attempt_id: INTENTO, habilidad: 'read' },
    { op: 'seccion', attempt_id: INTENTO, habilidad: 'total', paso: 'cerrar' },
    { op: 'seccion', attempt_id: INTENTO, habilidad: 'read', paso: 'abrir' },
    { op: 'seccion', attempt_id: 'abc', habilidad: 'read', paso: 'cerrar' },
    { op: 'apelar', attempt_id: 'abc', habilidades: ['write'], razon: 'diez letras' },
    { op: 'apelar', attempt_id: INTENTO, razon: 'diez letras' },
    { op: 'apelar', attempt_id: INTENTO, habilidades: [], razon: 'diez letras' },
    { op: 'apelar', attempt_id: INTENTO, habilidades: ['total'], razon: 'diez letras' },
    { op: 'apelar', attempt_id: INTENTO, habilidades: ['write'] },
    { op: 'apelar', attempt_id: INTENTO, habilidades: ['write'], razon: '   nueve   ' },
    { op: 'apelar', attempt_id: INTENTO, habilidades: ['write'], razon: 'x'.repeat(501) },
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
            options: ['3', '2', '4', '5'],
            answer: null,
            text: null,
          },
        ],
      },
      result: null,
      annulled: null,
      mocks: { used: 1, limit: 2, passed: true },
      sections: [{ skill: 'read', count: 8, minutes: 20 }],
      appeals: [],
    });
  });

  it('empezar, responder y enviar tampoco', async () => {
    for (const body of [
      { op: 'empezar' },
      { op: 'responder', attempt_id: INTENTO, slot: 1, opcion: 2 },
      { op: 'seccion', attempt_id: INTENTO, habilidad: 'read', paso: 'cerrar' },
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

describe('modo (historia 8)', () => {
  const operaciones = [
    { op: 'estado' },
    { op: 'empezar' },
    { op: 'seccion', attempt_id: INTENTO, habilidad: 'read', paso: 'cerrar' },
    { op: 'enviar', attempt_id: INTENTO },
  ];
  const modos = (f: unknown) => (f as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1]);

  it.each(operaciones)('$op: con `simulacro` lee y empieza el simulacro', async (body) => {
    const db = base();
    expect((await handleExam({ ...body, modo: 'simulacro' }, deps(db))).status).toBe(200);
    expect(new Set(modos(db.status))).toEqual(new Set(['simulacro']));
    if (body.op === 'empezar') expect(modos(db.start)).toEqual(['simulacro']);
  });

  it.each(operaciones)('$op: sin modo es el examen (app anterior)', async (body) => {
    const db = base();
    await handleExam(body, deps(db));
    expect(new Set(modos(db.status))).toEqual(new Set(['examen']));
    if (body.op === 'empezar') expect(modos(db.start)).toEqual(['examen']);
  });

  it('una base sin `mocks` da null', () => {
    expect(publicStatus({ level: 'A1' }).mocks).toBeNull();
  });
});

describe('seccion (historia 7)', () => {
  it.each(['cerrar', 'empezar'] as const)(
    '%s pasa a la base y devuelve el estado nuevo',
    async (paso) => {
      const db = base();
      const r = await handleExam(
        { op: 'seccion', attempt_id: INTENTO, habilidad: 'listen', paso },
        deps(db),
      );
      expect(db.section).toHaveBeenCalledWith(ANA.id, INTENTO, 'listen', paso);
      expect(db.section).toHaveBeenCalledBefore(db.status as ReturnType<typeof vi.fn>);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        attempt: { id: INTENTO, section: { skill: 'read', remaining_s: 1100 } },
      });
    },
  );

  it('un paso rechazado o el envío antes de tiempo: 400 con su detalle', async () => {
    const cerrada = { error: 'invalid', detalle: 'seccion_cerrada' };
    const db = base({
      section: vi.fn(async () => cerrada),
      submit: vi.fn(async () => ({ error: 'invalid', detalle: 'faltan_secciones' })),
    });
    expect(
      await handleExam(
        { op: 'seccion', attempt_id: INTENTO, habilidad: 'read', paso: 'cerrar' },
        deps(db),
      ),
    ).toEqual({ status: 400, body: cerrada });
    expect(await handleExam({ op: 'enviar', attempt_id: INTENTO }, deps(db))).toEqual({
      status: 400,
      body: { error: 'invalid', detalle: 'faltan_secciones' },
    });
    expect(db.status).not.toHaveBeenCalled();
  });

  it('un intento sin sección (ya cerrado) sale con null', () => {
    const s = publicStatus(estadoConSecretos({ attempt: { id: INTENTO, status: 'vencido' } }));
    expect((s.attempt as Record<string, unknown>).section).toBeNull();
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
    expect(bodyLimit({ op: 'apelar' })).toBe(4096);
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
    expect(status).toHaveBeenCalledWith(ANA.id, 'examen', GRADER);
    expect(db.release).toHaveBeenCalled();
  });

  it('empezar manda la combinación actual; sin proveedor, ninguna', async () => {
    const db = base();
    await handleExam({ op: 'empezar' }, deps(db));
    expect(db.start).toHaveBeenCalledWith(ANA.id, 'examen', GRADER);
    const sin = base();
    await handleExam({ op: 'empezar' }, deps(sin, ANA, { provider: null, model: 'fake' }));
    expect(sin.start).toHaveBeenCalledWith(ANA.id, 'examen', null);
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
    const actual = currentGrader(FAKE_AI);
    expect(actual).toEqual(GRADER);
    expect(sameGrader(GRADER, actual, 'write')).toBe(true);
    expect(sameGrader(GRADER, actual, 'speak')).toBe(true);
    expect(sameGrader({ write: { model: 'fake', version: 'a1-v1' } }, actual, 'write')).toBe(false);
    expect(sameGrader(null, actual, 'write')).toBe(false);
    // Cada habilidad mira solo la suya: un intento de antes del habla sigue sirviendo para la escritura.
    expect(sameGrader({ write: GRADER.write }, actual, 'write')).toBe(true);
    expect(sameGrader({ write: GRADER.write }, actual, 'speak')).toBe(false);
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
    { ...calificar, habilidad: 'listen' },
    { ...calificar, corrida: 'abc' },
    { op: 'calibrar', paso: 'cerrar', habilidad: 'write' },
    { op: 'calibrar', paso: 'otro', habilidad: 'write', nivel: 'A1', indice: 1 },
  ])('entrada inválida: 400', async (body) => {
    expect((await handleExam(body, deps(base()))).status).toBe(400);
  });

  it('habla: propone transcripciones y las califica con su prompt y su versión', async () => {
    const chat = vi.fn(fakeProvider.chat);
    const db = base();
    const d = deps(db, ANA, { provider: { ...fakeProvider, chat }, model: 'fake' });
    const propuesta = await handleExam({ ...proponer, habilidad: 'speak', indice: 10 }, d);
    expect(propuesta.status).toBe(200);
    expect(propuesta.body.pedido).not.toMatch(/spelling/);
    expect(db.aiTasks).toHaveBeenCalledWith('A1', 'speak');
    const r = await handleExam({ ...calificar, habilidad: 'speak' }, d);
    expect(r.body).toMatchObject({ referencia: 85, nota_ia: 80, en_banda: true });
    expect(db.calibrationRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        skill: 'speak',
        version: SPEAK_PROMPT_VERSION,
        detail: expect.objectContaining({ criteria: { task: 80, language: 80, fluency: 80 } }),
      }),
    );
    const sistemas = chat.mock.calls.map((c) => (c[0] as { content: string }[])[0]!.content);
    expect(sistemas[0]).toContain('transcripts');
    expect(sistemas[1]).toContain('fluency');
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

// Habla (historia 6) --------------------------------------------------------------------------------------

const CON_HABLA = {
  ...LECTURA,
  write: { count: 1, minutes: 25 },
  speak: { count: 2, minutes: 15 },
};
const COBRO_WHISPER = { input_tokens: 0, output_tokens: 0, audio_seconds: FAKE_AUDIO_SECONDS };

/** Arriendo con una lectura bien, una escritura ya calificada (80) y dos de habla (11 y 12). */
const reclamoHabla = (
  once: Record<string, unknown> = {},
  doce: Record<string, unknown> = { score: 0 },
  extra: Record<string, unknown> = {},
) => ({
  lease: 'arriendo',
  level: 'A1',
  settings: { ...CON_HABLA, read: { count: 1, minutes: 20 } },
  grader: GRADER,
  answers: [
    { slot: 1, skill: 'read', score: 100 },
    { slot: 10, skill: 'write', score: 80 },
    { slot: 11, skill: 'speak', score: null, voice: TOMA, question: 'Talk.', ...once },
    { slot: 12, skill: 'speak', score: null, voice: `${ANA.id}/${INTENTO}/12-2`, ...doce },
  ],
  ...extra,
});

const conReclamo = (reclamo: Record<string, unknown>, over: Partial<ExamDb> = {}) =>
  base({ claim: vi.fn(async () => reclamo), ...over });

describe('url_voz', () => {
  const pedir = { op: 'url_voz', attempt_id: INTENTO, slot: 11 };

  it('firma la subida de la toma que dice la base y solo devuelve la URL y las tomas', async () => {
    const db = base();
    const voz = vozFalsa();
    const r = await handleExam(pedir, deps(db, ANA, FAKE_AI, audioFalso(), voz));
    expect(r).toEqual({ status: 200, body: { url: SUBIDA, takes: 0 } });
    expect(db.voiceTake).toHaveBeenCalledWith(ANA.id, INTENTO, 11, false);
    expect(voz.signUpload).toHaveBeenCalledWith(TOMA);
  });

  it('regrabar pasa a la base como tal', async () => {
    const db = base({ voiceTake: vi.fn(async () => ({ path: `${SLOT_VOZ}-2`, takes: 1 })) });
    const r = await handleExam({ ...pedir, regrabar: true }, deps(db));
    expect(db.voiceTake).toHaveBeenCalledWith(ANA.id, INTENTO, 11, true);
    expect(r.body).toEqual({ url: SUBIDA.replace(TOMA, `${SLOT_VOZ}-2`), takes: 1 });
  });

  it.each([
    [{ subida: true, takes: 1, path: TOMA }, 200, { subida: true, takes: 1 }],
    [{ error: 'invalid', detalle: 'takes_used' }, 400, { error: 'invalid', detalle: 'takes_used' }],
    [{ error: 'invalid', detalle: 'cerrado' }, 400, { error: 'invalid', detalle: 'cerrado' }],
    [{ path: '../otra/ruta', takes: 0 }, 503, { error: 'unavailable' }],
  ])('%j → %i sin firmar', async (row, status, body) => {
    const voz = vozFalsa();
    const db = base({ voiceTake: vi.fn(async () => row) });
    expect(await handleExam(pedir, deps(db, ANA, FAKE_AI, audioFalso(), voz))).toEqual({
      status,
      body,
    });
    expect(voz.signUpload).not.toHaveBeenCalled();
  });

  it('sin sesión o sin interruptor, ninguna URL; si Storage falla o firma otra cosa, 503', async () => {
    const db = base({ flagEnabled: vi.fn(async () => false) });
    expect((await handleExam(pedir, deps(db, null))).status).toBe(401);
    expect((await handleExam(pedir, deps(db))).status).toBe(403);
    expect(db.voiceTake).not.toHaveBeenCalled();
    for (const signUpload of [
      vi.fn(async () => Promise.reject(new Error('storage'))),
      vi.fn(async () => FIRMADA),
    ]) {
      const d = deps(base(), ANA, FAKE_AI, audioFalso(), vozFalsa('webm', { signUpload }));
      expect(await handleExam(pedir, d)).toEqual({ status: 503, body: { error: 'unavailable' } });
    }
  });
});

describe('calificar el habla', () => {
  it('transcribe, guarda la transcripción antes de calificar, pone la nota y borra las dos tomas', async () => {
    const db = conReclamo(reclamoHabla());
    const voz = vozFalsa();
    expect(await grade(db, INTENTO, { ai: FAKE_AI, voice: voz })).toBe('graded');
    expect(voz.download).toHaveBeenCalledWith(TOMA);
    expect(db.saveTranscript).toHaveBeenCalledWith(
      INTENTO,
      11,
      FAKE_TRANSCRIPT,
      COBRO_WHISPER,
      'arriendo',
    );
    expect(db.saveTranscript).toHaveBeenCalledBefore(db.gradeAnswer as ReturnType<typeof vi.fn>);
    expect(db.gradeAnswer).toHaveBeenCalledTimes(1);
    expect(db.gradeAnswer).toHaveBeenCalledWith(
      INTENTO,
      11,
      80,
      {
        criteria: { task: 80, language: 80, fluency: 80 },
        comment: 'Respuesta de prueba.',
        model: 'fake',
        version: SPEAK_PROMPT_VERSION,
      },
      {
        input_tokens: FAKE_USAGE.inputTokens,
        output_tokens: FAKE_USAGE.outputTokens,
        audio_seconds: 0,
      },
      'arriendo',
    );
    expect(voz.remove).toHaveBeenCalledWith([`${SLOT_VOZ}-1`, `${SLOT_VOZ}-2`]);
    expect(db.gradeAnswer).toHaveBeenCalledBefore(voz.remove);
    // Lectura 100, escritura 80, habla (80 + 0) / 2 = 40: total 73.
    expect(db.finalize).toHaveBeenCalledWith(
      INTENTO,
      { read: 100, write: 80, listen: null, speak: 40, total: 73 },
      false,
      'arriendo',
    );
  });

  it('con la transcripción ya guardada no baja el audio ni vuelve a pagar Whisper', async () => {
    const whisper = vi.fn(fakeProvider.transcribe);
    const db = conReclamo(reclamoHabla({ transcript: 'My name is Ana.' }));
    const voz = vozFalsa();
    const ai: ExamAi = { provider: { ...fakeProvider, transcribe: whisper }, model: 'fake' };
    expect(await grade(db, INTENTO, { ai, voice: voz })).toBe('graded');
    expect(whisper).not.toHaveBeenCalled();
    expect(voz.download).not.toHaveBeenCalled();
    expect(db.saveTranscript).not.toHaveBeenCalled();
    expect(voz.remove).toHaveBeenCalledTimes(1);
  });

  it("silencio: guarda '', cobra Whisper y pone 0 sin calificar", async () => {
    const chat = vi.fn(fakeProvider.chat);
    const db = conReclamo(reclamoHabla());
    const voz = vozFalsa(FAKE_SILENCE_MARKER);
    const ai: ExamAi = { provider: { ...fakeProvider, chat }, model: 'fake' };
    expect(await grade(db, INTENTO, { ai, voice: voz })).toBe('graded');
    expect(db.saveTranscript).toHaveBeenCalledWith(INTENTO, 11, '', COBRO_WHISPER, 'arriendo');
    expect(chat).not.toHaveBeenCalled();
    expect(db.gradeAnswer).toHaveBeenCalledWith(INTENTO, 11, 0, { empty: true }, null, 'arriendo');
    expect(voz.remove).toHaveBeenCalledTimes(1);
  });

  it('una transcripción guardada vacía tampoco se vuelve a transcribir', async () => {
    const db = conReclamo(reclamoHabla({ transcript: '' }));
    const voz = vozFalsa();
    expect(await grade(db, INTENTO, { ai: FAKE_AI, voice: voz })).toBe('graded');
    expect(voz.download).not.toHaveBeenCalled();
    expect(db.gradeAnswer).toHaveBeenCalledWith(INTENTO, 11, 0, { empty: true }, null, 'arriendo');
  });

  it('una transcripción larguísima se recorta a 2.000 caracteres', async () => {
    const provider: AiProvider = {
      ...fakeProvider,
      transcribe: async () => ({ text: '😀'.repeat(2500), seconds: 60 }),
    };
    const db = conReclamo(reclamoHabla());
    await grade(db, INTENTO, { ai: { provider, model: 'fake' }, voice: vozFalsa() });
    const guardada = (db.saveTranscript as ReturnType<typeof vi.fn>).mock.calls[0]![2] as string;
    expect([...guardada]).toHaveLength(2000);
  });

  it('Storage no entrega el audio: vuelve a enviado sin llamar a Whisper', async () => {
    const whisper = vi.fn(fakeProvider.transcribe);
    const ai: ExamAi = { provider: { ...fakeProvider, transcribe: whisper }, model: 'fake' };
    const db = conReclamo(reclamoHabla());
    const voz = vozFalsa('webm', {
      download: vi.fn(async () => Promise.reject(new Error('storage'))),
    });
    expect(await grade(db, INTENTO, { ai, voice: voz })).toBe('released');
    expect(whisper).not.toHaveBeenCalled();
    expect(db.release).toHaveBeenCalledWith(INTENTO, 'arriendo');
    expect(db.markPendingAi).not.toHaveBeenCalled();
    expect(voz.remove).not.toHaveBeenCalled();
  });

  it('Whisper falla: pendiente_ia, sin nota y con el audio intacto', async () => {
    const db = conReclamo(reclamoHabla());
    const voz = vozFalsa(FAKE_FAILURE_MARKER);
    expect(await grade(db, INTENTO, { ai: FAKE_AI, voice: voz })).toBe('pending');
    expect(db.saveTranscript).not.toHaveBeenCalled();
    expect(db.gradeAnswer).not.toHaveBeenCalled();
    expect(voz.remove).not.toHaveBeenCalled();
  });

  it('falla la calificación: la transcripción queda guardada y el audio se conserva', async () => {
    const chat = vi.fn(async () => Promise.reject(new Error('caído')));
    const db = conReclamo(reclamoHabla());
    const voz = vozFalsa();
    const ai: ExamAi = { provider: { ...fakeProvider, chat }, model: 'fake' };
    expect(await grade(db, INTENTO, { ai, voice: voz })).toBe('pending');
    expect(db.saveTranscript).toHaveBeenCalledTimes(1);
    expect(voz.remove).not.toHaveBeenCalled();
  });

  it('mira el tiempo antes de transcribir y otra vez antes de calificar', async () => {
    const db = conReclamo(reclamoHabla());
    const voz = vozFalsa();
    expect(
      await grade(db, INTENTO, { ai: FAKE_AI, voice: voz, deadline: 100, now: () => 100 }),
    ).toBe('released');
    expect(voz.download).not.toHaveBeenCalled();
    let t = 0;
    const otra = conReclamo(reclamoHabla(), {
      saveTranscript: vi.fn(async () => {
        t = 100;
        return { ok: true };
      }),
    });
    expect(
      await grade(otra, INTENTO, { ai: FAKE_AI, voice: voz, deadline: 100, now: () => t }),
    ).toBe('released');
    expect(otra.saveTranscript).toHaveBeenCalledTimes(1);
    expect(otra.gradeAnswer).not.toHaveBeenCalled();
  });

  it('mira el cupo antes de cada llamada', async () => {
    const aiRoom = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const db = conReclamo(reclamoHabla(), { aiRoom });
    expect(await grade(db, INTENTO, { ai: FAKE_AI, voice: vozFalsa() })).toBe('pending');
    expect(aiRoom).toHaveBeenCalledTimes(2);
    expect(db.saveTranscript).toHaveBeenCalledTimes(1);
    expect(db.gradeAnswer).not.toHaveBeenCalled();
  });

  it('si perdió el arriendo al guardar la transcripción (anulado), no sigue', async () => {
    const db = conReclamo(reclamoHabla(), {
      saveTranscript: vi.fn(async () => ({ error: 'lease' })),
    });
    expect(await grade(db, INTENTO, { ai: FAKE_AI, voice: vozFalsa() })).toBe('skipped');
    expect(db.gradeAnswer).not.toHaveBeenCalled();
    expect(db.finalize).not.toHaveBeenCalled();
  });

  it('si borrar falla, el intento se termina de calificar igual', async () => {
    const db = conReclamo(reclamoHabla());
    const voz = vozFalsa('webm', { remove: vi.fn(async () => Promise.reject(new Error('x'))) });
    expect(await grade(db, INTENTO, { ai: FAKE_AI, voice: voz })).toBe('graded');
  });

  it('un intento de antes del habla (grader solo con write) se califica como antes', async () => {
    const db = conReclamo(
      reclamo(['My family is big.', 'Hi.'], { grader: { write: GRADER.write } }),
    );
    expect(await grade(db, INTENTO, { ai: FAKE_AI, voice: vozFalsa() })).toBe('graded');
    expect(db.gradeAnswer).toHaveBeenCalledTimes(2);
  });
});

describe('limpiar', () => {
  it('no lleva sesión y borra lo que dice la base, sin devolver rutas', async () => {
    const db = base({ voiceExpired: vi.fn(async () => [`${SLOT_VOZ}-1`, `${SLOT_VOZ}-2`]) });
    const voz = vozFalsa();
    const getUser = vi.fn(async () => null);
    const r = await handleExam(
      { op: 'limpiar' },
      { ...deps(db, null, FAKE_AI, audioFalso(), voz), getUser },
    );
    expect(r).toEqual({ status: 200, body: { ok: true, borrados: 2, fallidos: 0 } });
    expect(getUser).not.toHaveBeenCalled();
    expect(voz.remove).toHaveBeenCalledWith([`${SLOT_VOZ}-1`, `${SLOT_VOZ}-2`]);
  });

  it('un fallo no impide borrar los demás', async () => {
    const rutas = Array.from({ length: 60 }, (_, i) => `${ANA.id}/${INTENTO}/${i + 1}-1`);
    const db = base({ voiceExpired: vi.fn(async () => rutas) });
    const borradas: string[] = [];
    const voz = vozFalsa('webm', {
      remove: vi.fn(async (paths: string[]) => {
        if (paths.includes(rutas[3]!)) throw new Error('storage');
        borradas.push(...paths);
      }),
    });
    const r = await handleExam({ op: 'limpiar' }, deps(db, null, FAKE_AI, audioFalso(), voz));
    expect(r.body).toEqual({ ok: true, borrados: 59, fallidos: 1 });
    expect(borradas.sort()).toEqual(rutas.filter((x) => x !== rutas[3]).sort());
  });

  it('una petición colgada no gasta toda la corrida: se borran las demás', async () => {
    vi.useFakeTimers();
    try {
      const rutas = Array.from({ length: 60 }, (_, i) => `${ANA.id}/${INTENTO}/${i + 1}-1`);
      const db = base({ voiceExpired: vi.fn(async () => rutas) });
      const voz = vozFalsa('webm', {
        remove: vi.fn((paths: string[]) =>
          paths.includes(rutas[0]!)
            ? new Promise<undefined>(() => undefined)
            : Promise.resolve(undefined),
        ),
      });
      const r = handleExam({ op: 'limpiar' }, deps(db, null, FAKE_AI, audioFalso(), voz));
      await vi.runAllTimersAsync();
      expect((await r).body).toEqual({ ok: true, borrados: 59, fallidos: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('sin tiempo deja el resto para la próxima corrida; con la base caída, 503', async () => {
    let t = 0;
    const db = base({ voiceExpired: vi.fn(async () => Array.from({ length: 120 }, () => TOMA)) });
    const voz = vozFalsa('webm', {
      remove: vi.fn(async () => {
        t += 30_000;
      }),
    });
    const d = { ...deps(db, null, FAKE_AI, audioFalso(), voz), now: () => t };
    expect((await handleExam({ op: 'limpiar' }, d)).body).toEqual({
      ok: true,
      borrados: 100,
      fallidos: 20,
    });
    const caida = base({ voiceExpired: vi.fn(async () => Promise.reject(new Error('caída'))) });
    expect(await handleExam({ op: 'limpiar' }, deps(caida, null))).toEqual({
      status: 503,
      body: { error: 'unavailable' },
    });
  });
});

describe('la transcripción y la ruta de la voz nunca salen', () => {
  it('en ninguna operación; la ruta solo dentro de la URL de url_voz', async () => {
    const DICHO = 'I live in a secret town';
    const habla = {
      slot: 11,
      skill: 'speak',
      question: 'Talk about you.',
      passage: null,
      options: [],
      answer: null,
      text: null,
      takes: 1,
      voice: TOMA,
      voice_path: TOMA,
      transcript: DICHO,
      detail: { criteria: {} },
    };
    const conSecretos = estadoConSecretos({
      attempt: { ...estadoConSecretos().attempt, questions: [habla] },
      annulled: { attempt_id: INTENTO, level: 'A1', voice_path: TOMA, transcript: DICHO },
      pending: [INTENTO],
    });
    const db = base({
      status: vi.fn(async () => conSecretos),
      claim: vi.fn(async () => reclamoHabla({ transcript: DICHO })),
      voiceExpired: vi.fn(async () => [TOMA]),
      voiceTake: vi.fn(async () => ({ path: TOMA, takes: 0, transcript: DICHO })),
    });
    const estado = (await handleExam({ op: 'estado' }, deps(db))).body;
    expect((estado.attempt as { questions: unknown[] }).questions).toEqual([
      {
        slot: 11,
        skill: 'speak',
        passage: null,
        question: 'Talk about you.',
        options: [],
        answer: null,
        text: null,
        takes: 1,
      },
    ]);
    expect(estado.annulled).toEqual({ attempt_id: INTENTO, level: 'A1' });
    for (const body of [
      { op: 'estado' },
      { op: 'empezar' },
      { op: 'responder', attempt_id: INTENTO, slot: 9, opcion: 0 },
      { op: 'escuchar', attempt_id: INTENTO, slot: 9 },
      { op: 'url_voz', attempt_id: INTENTO, slot: 11 },
      { op: 'enviar', attempt_id: INTENTO },
      { op: 'limpiar' },
    ]) {
      const r = await handleExam(body, deps(db));
      expect(r.status, body.op).toBe(200);
      const { url: _, ...resto } = r.body;
      expect(JSON.stringify(resto), body.op).not.toMatch(
        /secret town|transcript|voice|criteria|11-1/,
      );
      if (body.op !== 'url_voz') expect(JSON.stringify(r.body)).not.toContain(SLOT_VOZ);
    }
  });
});

// Apelación (historia 10) ------------------------------------------------------------------------------------

describe('apelar', () => {
  const cuerpo = (extra: Record<string, unknown> = {}) => ({
    op: 'apelar',
    attempt_id: INTENTO,
    habilidades: ['write', 'speak', 'write'],
    razon: '  Creo que estaba bien  ',
    ...extra,
  });

  it('manda habilidades sin repetir y la razón recortada, y devuelve el estado', async () => {
    const appeals = [
      { attempt_id: INTENTO, level: 'A1', skills: ['write'], status: 'en_revision', revision: 1 },
    ];
    const db = base({ status: vi.fn(async () => estadoConSecretos({ appeals })) });
    const r = await handleExam(cuerpo(), deps(db));
    expect(db.appeal).toHaveBeenCalledWith(
      ANA.id,
      INTENTO,
      ['write', 'speak'],
      'Creo que estaba bien',
    );
    expect(r.status).toBe(200);
    expect(r.body.appeals).toEqual(appeals);
  });

  it('500 caracteres de dos unidades valen; una habilidad sin IA la rechaza la base', async () => {
    const db = base();
    const razon = '😀'.repeat(500);
    expect((await handleExam(cuerpo({ razon, habilidades: ['read'] }), deps(db))).status).toBe(200);
    expect(db.appeal).toHaveBeenCalledWith(ANA.id, INTENTO, ['read'], razon);
  });

  it('no apelable: 400 con su detalle; sin interruptor no llega a la base', async () => {
    const no = { error: 'invalid', detalle: 'no_apelable' };
    const db = base({ appeal: vi.fn(async () => no) });
    expect(await handleExam(cuerpo(), deps(db))).toEqual({ status: 400, body: no });
    const apagado = base({ flagEnabled: vi.fn(async () => false) });
    expect((await handleExam(cuerpo(), deps(apagado))).status).toBe(403);
    expect(apagado.appeal).not.toHaveBeenCalled();
  });
});

describe('aplicar una apelación resuelta', () => {
  afterEach(() => vi.restoreAllMocks());

  const OTRO = '00000000-0000-4000-8000-0000000000c2';
  const lista = (extra: Record<string, unknown> = {}) => ({
    attempt_id: INTENTO,
    settings: {
      read: { count: 1 },
      listen: { count: 0 },
      write: { count: 2 },
      speak: { count: 1 },
    },
    marks: { '17': 's t n s s', '18': 's n s n n' },
    answers: [
      { slot: 1, skill: 'read', score: 100 },
      { slot: 17, skill: 'write', score: 40 },
      { slot: 18, skill: 'write', score: 60 },
      { slot: 19, skill: 'speak', score: 70 },
    ],
    ...extra,
  });
  /** Una base con esas apelaciones por aplicar; tras aplicarse, el estado ya no las trae. */
  const conListas = (listas: unknown[], over: Partial<ExamDb> = {}) => {
    const status = vi
      .fn()
      .mockResolvedValueOnce(estadoConSecretos({ appeals_ready: listas }))
      .mockResolvedValue(estadoConSecretos({ level: 'A2', appeals_ready: [] }));
    return base({ status, ...over });
  };

  it('la nota de cada tarea es la más alta entre la IA y las marcas, y recalcula con la regla', async () => {
    const db = conListas([lista()]);
    const r = await handleExam({ op: 'estado' }, deps(db));
    // 17: las marcas dan 85 y la IA 40. 18: las marcas dan 22 y la IA 60. Escritura 73, total (100+73+70)/3 = 81.
    expect(db.appealApply).toHaveBeenCalledExactlyOnceWith(
      INTENTO,
      { '17': { marks: 's t n s s', score: 85 }, '18': { marks: 's n s n n', score: 60 } },
      { read: 100, write: 73, listen: null, speak: 70, total: 81 },
      true,
    );
    expect(r.body.level).toBe('A2');
  });

  it('marcas más bajas que la IA: las mismas notas, sin aprobar', async () => {
    const marks = { '17': 'n n s n n', '18': 'n n s n n' };
    const db = conListas([lista({ marks })]);
    await handleExam({ op: 'estado' }, deps(db));
    expect(db.appealApply).toHaveBeenCalledWith(
      INTENTO,
      { '17': { marks: 'n n s n n', score: 40 }, '18': { marks: 'n n s n n', score: 60 } },
      { read: 100, write: 50, listen: null, speak: 70, total: 73 },
      false,
    );
  });

  it('enviar también aplica, después de calificar; empezar no', async () => {
    const status = vi
      .fn()
      .mockResolvedValueOnce(estadoConSecretos({ pending: [OTRO], appeals_ready: [] }))
      .mockResolvedValue(estadoConSecretos({ appeals_ready: [lista()] }));
    const db = base({ status });
    await handleExam({ op: 'enviar', attempt_id: OTRO }, deps(db));
    expect(db.finalize).toHaveBeenCalledBefore(db.appealApply as ReturnType<typeof vi.fn>);
    const empieza = conListas([lista()]);
    expect((await handleExam({ op: 'empezar' }, deps(empieza))).status).toBe(200);
    expect(empieza.appealApply).not.toHaveBeenCalled();
  });

  it('un fallo no impide responder ni aplicar las demás, y solo registra un código', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const appealApply = vi
      .fn()
      .mockRejectedValueOnce(new Error('exam_appeal_apply secreto'))
      .mockResolvedValue({ ok: true, applied: true });
    const db = conListas(
      [lista(), lista({ marks: { '17': 'x' } }), null, lista({ attempt_id: OTRO })],
      { appealApply },
    );
    expect((await handleExam({ op: 'estado' }, deps(db))).status).toBe(200);
    expect(appealApply).toHaveBeenCalledTimes(2);
    expect(appealApply.mock.calls[1]![0]).toBe(OTRO);
    expect(log.mock.calls).toEqual([
      ['apelacion_no_aplicada: base'],
      ['apelacion_no_aplicada: datos'],
      ['apelacion_no_aplicada: datos'],
    ]);
  });

  it('rechazada por la base (examen en curso, marcas cambiadas): el mismo estado, sin releer', async () => {
    const db = conListas([lista()], { appealApply: vi.fn(async () => ({ error: 'busy' })) });
    expect((await handleExam({ op: 'estado' }, deps(db))).body.level).toBe('A1');
    expect(db.status).toHaveBeenCalledTimes(1);
  });

  it('aplicada, si no se puede releer responde el estado de antes', async () => {
    const status = vi
      .fn()
      .mockResolvedValueOnce(estadoConSecretos({ appeals_ready: [lista()] }))
      .mockRejectedValue(new Error('caída'));
    const r = await handleExam({ op: 'estado' }, deps(base({ status })));
    expect(r).toMatchObject({ status: 200, body: { level: 'A1' } });
  });

  it('el estado copia la apelación sin marcas, razón de la persona ni notas por tarea', () => {
    const notas = { read: 100, write: 50, listen: null, speak: 25, total: 58, extra: 'secreto' };
    const { appeals, ...resto } = publicStatus({
      appeals_ready: [lista()],
      appeals: [
        {
          attempt_id: INTENTO,
          level: 'A1',
          skills: ['write'],
          status: 'aplicada',
          revision: 2,
          answer: 'Sí se entiende',
          previous_scores: notas,
          scores: { ...notas, write: 85 },
          passed: false,
          marks: { '17': 's t n s s' },
          reason: 'texto de la persona',
          final_slot_scores: { '17': 85 },
        },
        // Una sin aplicar no lleva nada de Jhon, aunque la base lo mandara.
        { attempt_id: OTRO, level: 'A1', skills: ['speak'], status: 'resuelta', answer: 'x' },
      ],
    }) as { appeals: unknown };
    const limpias = { read: 100, write: 50, listen: null, speak: 25, total: 58 };
    expect(appeals).toEqual([
      {
        attempt_id: INTENTO,
        level: 'A1',
        skills: ['write'],
        status: 'aplicada',
        revision: 2,
        answer: 'Sí se entiende',
        previous_scores: limpias,
        scores: { ...limpias, write: 85 },
        passed: false,
      },
      { attempt_id: OTRO, level: 'A1', skills: ['speak'], status: 'en_revision', revision: null },
    ]);
    expect(JSON.stringify(resto)).not.toMatch(/marks|appeals_ready|17/);
  });
});
