import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, ProgressEventSchema } from './schema';

const base = {
  id: '3f2b8c4e-9a1d-4e6f-8b7a-1c2d3e4f5a6b',
  occurredAt: '2026-10-27T15:30:00.000Z',
  contentVersion: 3,
};

const validos = {
  'exercise_answered@1': { exerciseId: 'u-saludos-e01', correct: true, mode: 'lesson' },
  'session_completed@1': {
    mode: 'lesson',
    unitId: 'u-saludos',
    lessonId: 'u-saludos-l1',
    correct: 9,
    wrong: 1,
    answered: 10,
    durationSec: 95,
    outOfHearts: false,
    xp: 110,
  },
  'chest_opened@1': { unitId: 'u-saludos', gems: 41, xp: 20 },
  'call_completed@1': {
    topicId: 't-presentarse',
    durationSec: 240,
    completed: true,
    firstTry: 5,
    later: 2,
    gaveUp: 1,
    weakWords: ['thank'],
    aiExchanges: 0,
    xp: 140,
  },
  'summary_mistake@1': {
    exerciseId: 'sum-c-vecino-1a2b',
    clipId: 'c-vecino',
    wrong: 'have went',
    correct: 'went',
  },
  'settings_changed@1': { dailyGoalXp: 100 },
  'purchase@1': { item: 'hearts', costGems: 30 },
  'legacy_imported@1': {
    xp: 10,
    gems: 50,
    lessonsDone: { 'u-saludos': 1 },
    chestsOpened: [],
    stats: {
      lessons: 1,
      correct: 5,
      total: 5,
      perfect: 0,
      timedBest: 0,
      calls: 0,
      seconds: 30,
      callSeconds: 0,
    },
    streak: { streak: 1, best: 1, lastDay: '2026-10-27', shieldMonth: '' },
    xpByDay: { '2026-10-27': 10 },
    words: {},
    achievements: {},
  },
  'server.level_passed@1': { level: 'A1' },
  'server.exam_attempt@1': {
    attempt_id: '3f2b8c4e-9a1d-4e6f-8b7a-1c2d3e4f5a6b',
    level: 'A1',
    modo: 'examen',
    revision: 1,
    scores: { read: 75, write: null, listen: null, speak: null, total: 75 },
    passed: true,
  },
  'server.mock_passed@1': { attempt_id: '3f2b8c4e-9a1d-4e6f-8b7a-1c2d3e4f5a6b', level: 'B1' },
} as const;

const evento = (type: string, payload: unknown, extra: Record<string, unknown> = {}) => ({
  ...base,
  type,
  payload,
  ...extra,
});

describe('catálogo de eventos', () => {
  it('declara once eventos, todos con versión 1', () => {
    expect([...EVENT_TYPES].sort()).toEqual(Object.keys(validos).sort());
    for (const t of EVENT_TYPES) expect(t.endsWith('@1')).toBe(true);
  });

  it('summary_mistake@1 lleva trozos cortos y un id de resumen, nunca el texto completo', () => {
    const bueno = { exerciseId: 'sum-c-1', clipId: 'c', wrong: 'have went', correct: 'went' };
    const vale = (extra: object) =>
      ProgressEventSchema.safeParse(evento('summary_mistake@1', { ...bueno, ...extra })).success;
    expect(vale({})).toBe(true);
    expect(vale({ wrong: 'x'.repeat(81) })).toBe(false);
    expect(vale({ correct: ' ' })).toBe(false);
    expect(vale({ exerciseId: 'u-saludos-e01' })).toBe(false);
  });

  it('server.level_passed@1 solo acepta un nivel de A1 a C2', () => {
    expect(
      ProgressEventSchema.safeParse(evento('server.level_passed@1', { level: 'C2' })).success,
    ).toBe(true);
    expect(
      ProgressEventSchema.safeParse(evento('server.level_passed@1', { level: 'Z9' })).success,
    ).toBe(false);
    expect(ProgressEventSchema.safeParse(evento('server.level_passed@1', {})).success).toBe(false);
  });

  it('server.level_passed@1 acepta el intento del examen (UUID v5) y también sin él', () => {
    const conIntento = { level: 'A2', attempt_id: 'e36c1c73-9f3d-500f-820f-d5149e7d3a23' };
    const e = ProgressEventSchema.parse(
      evento('server.level_passed@1', conIntento, { id: 'e36c1c73-9f3d-500f-820f-d5149e7d3a23' }),
    );
    expect(e.payload).toEqual(conIntento);
    expect(
      ProgressEventSchema.safeParse(
        evento('server.level_passed@1', { level: 'A2', attempt_id: 'x' }),
      ).success,
    ).toBe(false);
  });

  it('server.exam_attempt@1 exige notas enteras 0–100 o null y el total', () => {
    const v = validos['server.exam_attempt@1'];
    const con = (scores: Record<string, unknown>) =>
      ProgressEventSchema.safeParse(evento('server.exam_attempt@1', { ...v, scores })).success;
    expect(con({ ...v.scores, read: 101 })).toBe(false);
    expect(con({ ...v.scores, read: 7.5 })).toBe(false);
    expect(con({ ...v.scores, total: null })).toBe(false);
    const { speak: _speak, ...sinHabla } = v.scores;
    expect(con(sinHabla)).toBe(false);
    expect(
      ProgressEventSchema.safeParse(evento('server.exam_attempt@1', { ...v, modo: 'otro' }))
        .success,
    ).toBe(false);
  });

  it('server.mock_passed@1 exige el intento (UUID) y un nivel de A1 a C2', () => {
    const v = validos['server.mock_passed@1'];
    const con = (payload: unknown) =>
      ProgressEventSchema.safeParse(evento('server.mock_passed@1', payload)).success;
    expect(con({ ...v, level: 'Z9' })).toBe(false);
    expect(con({ ...v, attempt_id: 'x' })).toBe(false);
    expect(con({ level: 'B1' })).toBe(false);
  });

  it.each(Object.entries(validos))('acepta un evento válido: %s', (type, payload) => {
    expect(ProgressEventSchema.safeParse(evento(type, payload)).success).toBe(true);
  });

  it('acepta solo algunos campos en settings_changed y pasa por alto el resto', () => {
    expect(
      ProgressEventSchema.safeParse(evento('settings_changed@1', { plan: 'pro' })).success,
    ).toBe(true);
    expect(
      ProgressEventSchema.safeParse(evento('settings_changed@1', { timeZone: 'America/Bogota' }))
        .success,
    ).toBe(true);
  });

  it('acepta el modo inmersión en settings_changed y rechaza un valor que no es booleano', () => {
    expect(
      ProgressEventSchema.safeParse(evento('settings_changed@1', { immersion: true })).success,
    ).toBe(true);
    expect(
      ProgressEventSchema.safeParse(evento('settings_changed@1', { immersion: false })).success,
    ).toBe(true);
    expect(
      ProgressEventSchema.safeParse(evento('settings_changed@1', { immersion: 'sí' })).success,
    ).toBe(false);
  });

  it.each([
    ['versión desconocida', evento('exercise_answered@2', validos['exercise_answered@1'])],
    ['tipo desconocido', evento('level_up@1', { level: 2 })],
    ['tipo sin versión', evento('purchase', validos['purchase@1'])],
    ['id que no es UUID', evento('purchase@1', validos['purchase@1'], { id: 'abc' })],
    ['fecha inválida', evento('purchase@1', validos['purchase@1'], { occurredAt: 'ayer' })],
    [
      'fecha sin zona horaria',
      evento('purchase@1', validos['purchase@1'], { occurredAt: '2026-10-27T15:30:00' }),
    ],
    [
      'falta la versión del contenido',
      { ...evento('purchase@1', validos['purchase@1']), contentVersion: undefined },
    ],
    [
      'versión de contenido negativa',
      evento('purchase@1', validos['purchase@1'], { contentVersion: -1 }),
    ],
    [
      'falta un campo del payload',
      evento('exercise_answered@1', { exerciseId: 'u-saludos-e01', mode: 'lesson' }),
    ],
    [
      'modo desconocido',
      evento('exercise_answered@1', { ...validos['exercise_answered@1'], mode: 'competencia' }),
    ],
    [
      'número negativo',
      evento('session_completed@1', { ...validos['session_completed@1'], correct: -1 }),
    ],
    [
      'decimal donde va un entero',
      evento('chest_opened@1', { unitId: 'u-saludos', gems: 4.5, xp: 20 }),
    ],
    [
      'xp negativo en una sesión',
      evento('session_completed@1', { ...validos['session_completed@1'], xp: -1 }),
    ],
    [
      'xp decimal en una llamada',
      evento('call_completed@1', { ...validos['call_completed@1'], xp: 4.5 }),
    ],
    ['artículo de tienda desconocido', evento('purchase@1', { item: 'diamantes', costGems: 10 })],
    ['settings_changed vacío', evento('settings_changed@1', {})],
    ['plan desconocido', evento('settings_changed@1', { plan: 'oro' })],
  ])('rechaza: %s', (_nombre, e) => {
    expect(ProgressEventSchema.safeParse(e).success).toBe(false);
  });

  it('el sobre y el tipo se conservan tras validar', () => {
    const e = ProgressEventSchema.parse(evento('purchase@1', validos['purchase@1']));
    expect(e.id).toBe(base.id);
    expect(e.type).toBe('purchase@1');
    expect(e.contentVersion).toBe(3);
  });
});

describe('xp de las sesiones y llamadas (AD-7)', () => {
  it.each(['session_completed@1', 'call_completed@1'] as const)(
    'el esquema conserva el xp de %s: el servidor lo valida y no debe perderse al leer',
    (tipo) => {
      const e = evento(tipo, validos[tipo]);
      const r = ProgressEventSchema.parse(e);
      expect('xp' in r.payload && r.payload.xp).toBe((validos[tipo] as { xp: number }).xp);
    },
  );

  it('los eventos viejos sin xp siguen siendo válidos', () => {
    const { xp: _xp, ...sinXp } = validos['session_completed@1'];
    expect(ProgressEventSchema.safeParse(evento('session_completed@1', sinXp)).success).toBe(true);
  });
});
