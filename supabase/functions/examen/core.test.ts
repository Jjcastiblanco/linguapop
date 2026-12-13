import { describe, expect, it, vi } from 'vitest';
import { countsFrom, grade, handleExam, publicStatus, type ExamDb, type ExamDeps } from './core';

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
    ...over,
  };
  return db;
}

const deps = (db: ExamDb, user: { id: string } | null = ANA): ExamDeps => ({
  getUser: async () => user,
  db,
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
