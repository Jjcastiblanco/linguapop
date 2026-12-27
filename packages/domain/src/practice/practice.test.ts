import {
  buildTestLevelPacks,
  clipExercises,
  readingExercises,
  seedCourse,
  seedReadings,
  type Exercise,
} from '@linguapop/content';
import { describe, expect, it } from 'vitest';
import { completeEvent } from '../events';
import type { Answer } from '../exercises';
import {
  currentExercise,
  remainingSec,
  startLesson,
  stepLesson,
  type LessonEffect,
} from '../lesson';
import { examReinforce, foldEvents, initialProgress, type ProgressState } from '../progress';
import { TEST_CONTEXT } from '../progress/test-support';
import {
  PERSONALIZED_SIZE,
  PLACEMENT_SIZE,
  REINFORCE_SIZE,
  buildLevelReinforceList,
  REVIEW_SIZE,
  DAILY_REVIEW_SIZE,
  buildDailyReviewList,
  dailyReviewCount,
  TIMED_SECONDS,
  TIMED_SIZE,
  buildPersonalizedList,
  buildPlacementList,
  buildReviewList,
  buildStreakRepairList,
  buildTimedList,
  practiceConfig,
  recognitionLast,
  toRecallExercise,
  currentUnitId,
  isLessonUnlocked,
  isUnitComplete,
  isUnitUnlocked,
  unlockedReadings,
  type PracticeInput,
} from './index';

const units = seedCourse.units;
const TODAY = '2026-10-27';
const T0 = Date.UTC(2026, 9, 27, 12, 0, 0);

/** Azar repetible (congruencial lineal) para que las pruebas no dependan de Math.random. */
function azar(semilla = 7) {
  let s = semilla;
  return { next: () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296 };
}

const progreso = (o: Partial<ProgressState> = {}): ProgressState => ({
  ...initialProgress(),
  ...o,
});
const entrada = (p: ProgressState, semilla = 7): PracticeInput & { progress: ProgressState } => ({
  units,
  progress: p,
  random: azar(semilla),
});
const hechas = (n: number) => Object.fromEntries(units.map((u, i) => [u.id, i < n ? 3 : 0]));
const ids = (l: Exercise[]) => l.map((e) => e.id);

describe('unidades abiertas', () => {
  it('la primera siempre está abierta y cada una abre al completar la anterior', () => {
    expect(isUnitUnlocked(units, {}, 'u-saludos')).toBe(true);
    expect(isUnitUnlocked(units, {}, 'u-comida')).toBe(false);
    expect(isUnitUnlocked(units, { 'u-saludos': 2 }, 'u-comida')).toBe(false);
    expect(isUnitUnlocked(units, { 'u-saludos': 3 }, 'u-comida')).toBe(true);
    expect(isUnitUnlocked(units, { 'u-saludos': 3 }, 'u-familia')).toBe(false);
    expect(isUnitUnlocked(units, {}, 'u-no-existe')).toBe(false);
  });

  it('una lección se abre hasta la siguiente por hacer y solo en una unidad abierta', () => {
    expect(isLessonUnlocked(units, {}, 'u-saludos', 'u-saludos-l1')).toBe(true);
    expect(isLessonUnlocked(units, {}, 'u-saludos', 'u-saludos-l2')).toBe(false);
    expect(isLessonUnlocked(units, { 'u-saludos': 1 }, 'u-saludos', 'u-saludos-l2')).toBe(true);
    expect(isLessonUnlocked(units, { 'u-saludos': 1 }, 'u-saludos', 'u-saludos-l1')).toBe(true);
    expect(isLessonUnlocked(units, { 'u-saludos': 1 }, 'u-saludos', 'u-saludos-l3')).toBe(false);
    expect(isLessonUnlocked(units, { 'u-saludos': 2 }, 'u-comida', 'u-comida-l1')).toBe(false);
    expect(isLessonUnlocked(units, { 'u-saludos': 3 }, 'u-comida', 'u-comida-l1')).toBe(true);
    expect(isLessonUnlocked(units, {}, 'u-saludos', 'u-no-existe')).toBe(false);
  });

  it('en repaso libre (`open`) se abre cualquier lección existente', () => {
    const open = { open: true };
    expect(isLessonUnlocked(units, {}, 'u-saludos', 'u-saludos-l3', open)).toBe(true);
    expect(isLessonUnlocked(units, {}, 'u-viajes', 'u-viajes-l2', open)).toBe(true);
    expect(isLessonUnlocked(units, {}, 'u-saludos', 'u-no-existe', open)).toBe(false);
    expect(isLessonUnlocked(units, {}, 'u-no-existe', 'u-saludos-l1', open)).toBe(false);
    expect(isLessonUnlocked(units, {}, 'u-viajes', 'u-viajes-l2', { open: false })).toBe(false);
  });

  it('una unidad está completa con todas sus lecciones', () => {
    expect(isUnitComplete(units[0]!, { 'u-saludos': 3 })).toBe(true);
    expect(isUnitComplete(units[0]!, { 'u-saludos': 2 })).toBe(false);
  });

  it('la unidad actual es la primera sin completar, o la última si están todas', () => {
    expect(currentUnitId(units, {})).toBe('u-saludos');
    expect(currentUnitId(units, hechas(2))).toBe('u-familia');
    expect(currentUnitId(units, hechas(5))).toBe('u-trabajo');
  });
});

describe('repaso de errores', () => {
  it('sin errores ni palabras no hay nada que repasar', () => {
    expect(buildReviewList(entrada(progreso()))).toEqual([]);
  });

  it('arma la lista con los ejercicios fallados y los ignora si ya no existen', () => {
    const p = progreso({ errors: ['u-saludos-e01', 'u-comida-e03', 'u-ya-no-existe-e01'] });
    expect(ids(buildReviewList(entrada(p))).sort()).toEqual(['u-comida-e03', 'u-saludos-e01']);
  });

  it('cada palabra a mejorar aporta un ejercicio de decirla y otro de escucharla, con id w-palabra', () => {
    const lista = buildReviewList(entrada(progreso({ words: { cheese: 2 } })));
    expect(lista.map((e) => e.type).sort()).toEqual(['listen', 'speak']);
    expect(ids(lista)).toEqual(['w-cheese', 'w-cheese']);
    expect(lista.every((e) => e.type !== 'mc' && e.type !== 'match' && e.en === 'cheese')).toBe(
      true,
    );
  });

  it('se limita a 12 ejercicios', () => {
    const errores = units[0]!.exercises.concat(units[1]!.exercises).map((e) => e.id);
    expect(buildReviewList(entrada(progreso({ errors: errores })))).toHaveLength(REVIEW_SIZE);
  });

  it('no muestra ejercicios retirados', () => {
    const retirado = units.map((u) => ({
      ...u,
      exercises: u.exercises.map((e) => (e.id === 'u-saludos-e01' ? { ...e, retired: true } : e)),
    }));
    const lista = buildReviewList({
      units: retirado,
      progress: progreso({ errors: ['u-saludos-e01', 'u-saludos-e02'] }),
      random: azar(),
    });
    expect(ids(lista)).toEqual(['u-saludos-e02']);
  });
});

describe('práctica personalizada', () => {
  it('pone primero lo más débil y completa hasta 10 con ejercicios de las unidades abiertas', () => {
    const weak = { 'u-saludos-e05': 1, 'u-saludos-e02': 4, 'u-saludos-e09': 2 };
    const lista = buildPersonalizedList(entrada(progreso({ weak })));
    expect(lista).toHaveLength(PERSONALIZED_SIZE);
    expect(ids(lista)).toEqual(
      expect.arrayContaining(['u-saludos-e02', 'u-saludos-e09', 'u-saludos-e05']),
    );
    expect(new Set(ids(lista)).size).toBe(lista.length);
  });

  it('solo toma de las unidades abiertas y nunca repite', () => {
    const lista = buildPersonalizedList(entrada(progreso()));
    expect(lista).toHaveLength(10);
    expect(lista.every((e) => e.id.startsWith('u-saludos-'))).toBe(true);
    const abierta = buildPersonalizedList(entrada(progreso({ lessonsDone: hechas(2) }), 99));
    expect(new Set(ids(abierta)).size).toBe(10);
    expect(abierta.every((e) => /^u-(saludos|comida|familia)-/.test(e.id))).toBe(true);
  });

  it('incluye hasta 3 palabras a mejorar y pone como máximo 10 debilidades', () => {
    const muchasDebiles = Object.fromEntries(
      units[0]!.exercises
        .concat(units[1]!.exercises)
        .slice(0, 14)
        .map((e, i) => [e.id, 20 - i]),
    );
    const lista = buildPersonalizedList(
      entrada(progreso({ weak: muchasDebiles, words: { a: 1, b: 1, c: 1, d: 1 } })),
    );
    expect(lista).toHaveLength(10);
    expect(lista.filter((e) => e.id.startsWith('w-')).length).toBeLessThanOrEqual(3);
    const palabras = buildPersonalizedList(
      entrada(progreso({ words: { a: 1, b: 1, c: 1, d: 1 } })),
    );
    expect(palabras.filter((e) => e.id.startsWith('w-'))).toHaveLength(3);
  });

  it('es repetible con el mismo azar y distinta con otro', () => {
    expect(ids(buildPersonalizedList(entrada(progreso(), 5)))).toEqual(
      ids(buildPersonalizedList(entrada(progreso(), 5))),
    );
    expect(ids(buildPersonalizedList(entrada(progreso(), 5)))).not.toEqual(
      ids(buildPersonalizedList(entrada(progreso(), 6))),
    );
  });
});

describe('desafío cronometrado', () => {
  it('usa solo ejercicios rápidos de las unidades abiertas', () => {
    const lista = buildTimedList(entrada(progreso()));
    expect(lista.length).toBe(16); // en Saludos: 5 elegir + 4 ordenar + 4 escribir + 3 escuchar
    expect(lista.every((e) => ['mc', 'write', 'order', 'listen'].includes(e.type))).toBe(true);
    expect(lista.every((e) => e.id.startsWith('u-saludos-'))).toBe(true);
  });

  it('con más unidades abiertas se limita a 40', () => {
    const lista = buildTimedList(entrada(progreso({ lessonsDone: hechas(4) })));
    expect(lista).toHaveLength(TIMED_SIZE);
    expect(new Set(ids(lista)).size).toBe(TIMED_SIZE);
  });
});

describe('prueba de nivel', () => {
  it('arma 12 ejercicios de la unidad elegida y sin hablar', () => {
    const lista = buildPlacementList(entrada(progreso()), 'u-viajes');
    expect(lista).toHaveLength(PLACEMENT_SIZE);
    expect(lista.every((e) => e.id.startsWith('u-viajes-') && e.type !== 'speak')).toBe(true);
    expect(buildPlacementList(entrada(progreso()), 'u-no-existe')).toEqual([]);
  });
});

describe('practiceConfig', () => {
  const pro = (o: Partial<ProgressState> = {}) =>
    progreso({ ...o, settings: { ...initialProgress().settings, plan: 'pro' } });
  const gratis = (o: Partial<ProgressState> = {}) =>
    progreso({ ...o, settings: { ...initialProgress().settings, plan: 'free' } });

  it('todos los modos de práctica son del plan PRO', () => {
    for (const kind of [
      { kind: 'review' },
      { kind: 'personalized' },
      { kind: 'timed' },
      { kind: 'placement', unitId: 'u-comida' },
    ] as const) {
      expect(practiceConfig(kind, entrada(gratis({ errors: ['u-saludos-e01'] })), TODAY)).toEqual({
        ok: false,
        reason: 'pro-required',
      });
    }
  });

  it('el repaso sin errores avisa que no hay nada que repasar', () => {
    expect(practiceConfig({ kind: 'review' }, entrada(pro()), TODAY)).toEqual({
      ok: false,
      reason: 'nothing-to-review',
    });
  });

  it('cada modo usa el modo de sesión de la versión heredada', () => {
    const p = pro({ errors: ['u-saludos-e01'] });
    const modo = (kind: Parameters<typeof practiceConfig>[0]) => {
      const r = practiceConfig(kind, entrada(p), TODAY);
      return r.ok ? r.config.mode : r.reason;
    };
    expect(modo({ kind: 'review' })).toBe('review');
    expect(modo({ kind: 'personalized' })).toBe('practice');
    expect(modo({ kind: 'timed' })).toBe('timed');
    expect(modo({ kind: 'placement', unitId: 'u-comida' })).toBe('test');
  });

  it('el desafío dura 90 segundos y la prueba de nivel lleva su unidad', () => {
    const t = practiceConfig({ kind: 'timed' }, entrada(pro()), TODAY);
    expect(t.ok && t.config.timeLimitSec).toBe(TIMED_SECONDS);
    const placement = practiceConfig(
      { kind: 'placement', unitId: 'u-comida' },
      entrada(pro()),
      TODAY,
    );
    expect(placement.ok && placement.config.unitId).toBe('u-comida');
  });

  it('no permite probar una unidad inexistente ni una ya completa', () => {
    expect(practiceConfig({ kind: 'placement', unitId: 'u-x' }, entrada(pro()), TODAY)).toEqual({
      ok: false,
      reason: 'unit-not-found',
    });
    expect(
      practiceConfig(
        { kind: 'placement', unitId: 'u-saludos' },
        entrada(pro({ lessonsDone: hechas(1) })),
        TODAY,
      ),
    ).toEqual({ ok: false, reason: 'unit-completed' });
  });
});

// ---- Con el motor de lección y el pliegue ----

function bien(e: Exercise): Answer {
  switch (e.type) {
    case 'mc':
      return { type: 'mc', optionIndex: e.answerIndex };
    case 'order':
      return { type: 'order', words: e.en.split(' ') };
    case 'write':
      return { type: 'write', text: e.en };
    case 'match':
      return { type: 'match', mistakes: 0 };
    case 'listen':
      return { type: 'listen', text: e.en };
    case 'speak':
      return { type: 'speak', heard: [e.en] };
  }
}
function mal(e: Exercise): Answer {
  return e.type === 'mc'
    ? { type: 'mc', optionIndex: (e.answerIndex + 1) % e.options.length }
    : e.type === 'match'
      ? { type: 'match', mistakes: 3 }
      : { type: 'write', text: 'zzz zzz zzz' };
}

function jugar(
  config: Parameters<typeof startLesson>[0],
  acierta: (i: number) => boolean,
  segundosPorEjercicio = 5,
) {
  const inicio = startLesson(config, T0);
  if (!inicio.ok) throw new Error(inicio.reason);
  let { state } = inicio;
  const effects: LessonEffect[] = [];
  let t = T0;
  while (state.phase !== 'finished' && state.phase !== 'aborted') {
    t += segundosPorEjercicio * 1000;
    const tic = stepLesson(state, { type: 'tick', nowMs: t });
    effects.push(...tic.effects);
    state = tic.state;
    if (state.phase === 'finished') break;
    const ex = currentExercise(state)!;
    const r = stepLesson(state, {
      type: 'submit',
      answer: acierta(state.index) ? bien(ex) : mal(ex),
      nowMs: t,
    });
    effects.push(...r.effects);
    const c = stepLesson(r.state, { type: 'continue', nowMs: t });
    effects.push(...c.effects);
    state = c.state;
  }
  return { state, effects };
}
const pendientes = (effects: LessonEffect[]) =>
  effects.flatMap((e) => (e.kind === 'record' ? [e.event] : []));
const completar = (effects: LessonEffect[], ini = 1) =>
  pendientes(effects).map((p, i) =>
    completeEvent(p, {
      id: `00000000-0000-4000-8000-${String(ini * 1000 + i).padStart(12, '0')}`,
      nowMs: T0 + i * 1000,
      contentVersion: 1,
    }),
  );

describe('desafío cronometrado en el motor', () => {
  const config = () => {
    const r = practiceConfig(
      { kind: 'timed' },
      entrada(progreso({ lessonsDone: hechas(4) })),
      TODAY,
    );
    if (!r.ok) throw new Error(r.reason);
    return r.config;
  };

  it('cuenta atrás y se agota a los 90 segundos aunque queden ejercicios', () => {
    const ini = startLesson(config(), T0);
    if (!ini.ok) throw new Error();
    expect(remainingSec(ini.state, T0)).toBe(90);
    expect(remainingSec(ini.state, T0 + 30_000)).toBe(60);
    expect(remainingSec(ini.state, T0 + 200_000)).toBe(0);
    expect(stepLesson(ini.state, { type: 'tick', nowMs: T0 + 89_000 }).state).toBe(ini.state);
    const fin = stepLesson(ini.state, { type: 'tick', nowMs: T0 + 90_000 });
    expect(fin.state.phase).toBe('finished');
    expect(pendientes(fin.effects)).toEqual([
      expect.objectContaining({ type: 'session_completed@1' }),
    ]);
  });

  it('con 5 segundos por ejercicio contesta 17 antes de que se agoten los 90 segundos: 5 de XP por acierto', () => {
    const { state } = jugar(config(), () => true, 5);
    expect(state.phase).toBe('finished');
    expect(state.answered).toBe(17);
    expect(state.summary!.score).toMatchObject({ xp: 85, gems: 5, perfect: false });
  });

  it('una sesión sin límite no reacciona al tiempo', () => {
    const ini = startLesson(
      { mode: 'lesson', exercises: units[0]!.exercises.slice(0, 3), plan: 'pro', hearts: 5 },
      T0,
    );
    if (!ini.ok) throw new Error();
    expect(remainingSec(ini.state, T0 + 1e9)).toBeNull();
    expect(stepLesson(ini.state, { type: 'tick', nowMs: T0 + 1e9 }).state).toBe(ini.state);
  });
});

describe('repaso y prueba de nivel con el pliegue de eventos', () => {
  it('acertar en el repaso limpia los errores y las palabras a mejorar', () => {
    const fallado = foldEvents(
      [
        {
          id: '00000000-0000-4000-8000-0000000000a1',
          type: 'exercise_answered@1',
          occurredAt: '2026-10-27T09:00:00.000Z',
          contentVersion: 1,
          payload: { exerciseId: 'u-saludos-e03', correct: false, mode: 'lesson' },
        },
        {
          id: '00000000-0000-4000-8000-0000000000a2',
          type: 'exercise_answered@1',
          occurredAt: '2026-10-27T09:01:00.000Z',
          contentVersion: 1,
          payload: { exerciseId: 'w-cheese', correct: false, mode: 'lesson' },
        },
      ],
      TEST_CONTEXT,
    );
    expect(fallado.errors).toEqual(['u-saludos-e03']);
    expect(fallado.words).toEqual({ cheese: 1 });

    const r = practiceConfig(
      { kind: 'review' },
      { units, progress: fallado, random: azar() },
      TODAY,
    );
    if (!r.ok) throw new Error(r.reason);
    expect(r.config.exercises.length).toBe(3); // 1 error + 2 de la palabra
    const { effects } = jugar(r.config, () => true);
    const limpio = foldEvents(completar(effects, 2), TEST_CONTEXT, { initial: fallado });
    expect(limpio.errors).toEqual([]);
    expect(limpio.words).toEqual({});
    expect(limpio.stats.lessons).toBe(1);
  });

  it('aprobar la prueba de nivel completa las unidades hasta la elegida', () => {
    const r = practiceConfig({ kind: 'placement', unitId: 'u-familia' }, entrada(pro()), TODAY);
    if (!r.ok) throw new Error(r.reason);
    const { state, effects } = jugar(r.config, (i) => i !== 3 && i !== 7); // 10 de 12
    expect(state.summary!.score).toMatchObject({ passed: true, xp: 40, gems: 25, accuracy: 83 });
    const estado = foldEvents(completar(effects, 3), TEST_CONTEXT);
    expect(
      ['u-saludos', 'u-comida', 'u-familia', 'u-viajes', 'u-trabajo'].map(
        (id) => estado.lessonsDone[id] ?? 0,
      ),
    ).toEqual([3, 3, 3, 0, 0]);
  });

  it('reprobar la prueba de nivel no avanza nada', () => {
    const r = practiceConfig({ kind: 'placement', unitId: 'u-familia' }, entrada(pro()), TODAY);
    if (!r.ok) throw new Error(r.reason);
    const { state, effects } = jugar(r.config, (i) => i < 9); // 9 de 12 = 75 por ciento
    expect(state.summary!.score).toMatchObject({ passed: false, xp: 0 });
    const estado = foldEvents(completar(effects, 4), TEST_CONTEXT);
    expect(estado.lessonsDone).toEqual({});
  });
});

function pro(o: Partial<ProgressState> = {}): ProgressState {
  return progreso({ ...o, settings: { ...initialProgress().settings, plan: 'pro' } });
}

describe('repaso de hoy', () => {
  const abiertas = hechas(1);
  const todos = units[0]!.exercises.filter((e) => !e.retired);
  const rev = (entries: Array<[string, string]>) =>
    Object.fromEntries(entries.map(([id, due]) => [id, { stage: 0 as const, due }]));

  it('lista lo vencido, lo más antiguo primero, y cuenta el total', () => {
    const [a, b, c] = todos;
    const p = progreso({
      lessonsDone: abiertas,
      reviews: rev([
        [a!.id, '2026-10-27'],
        [b!.id, '2026-10-20'],
        [c!.id, '2026-10-28'],
      ]),
    });
    expect(ids(buildDailyReviewList(entrada(p), TODAY))).toEqual([b!.id, a!.id]);
    expect(dailyReviewCount(entrada(p), TODAY)).toBe(2);
  });

  it('topa en 12 pero el contador cuenta todo lo vencido', () => {
    const p = progreso({
      lessonsDone: abiertas,
      reviews: rev(todos.map((e) => [e.id, '2026-10-01'] as [string, string])),
    });
    expect(buildDailyReviewList(entrada(p), TODAY).length).toBe(
      Math.min(DAILY_REVIEW_SIZE, todos.length),
    );
    expect(dailyReviewCount(entrada(p), TODAY)).toBe(todos.length);
  });

  it('ignora ids desconocidos, retirados y de unidades cerradas', () => {
    const cerrada = units[1]!.exercises[0]!;
    const p = progreso({
      lessonsDone: {},
      reviews: rev([
        ['no-existe', '2026-10-01'],
        [cerrada.id, '2026-10-01'],
      ]),
    });
    expect(dailyReviewCount(entrada(p), TODAY)).toBe(0);
  });

  it('no incluye ni cuenta un ejercicio retirado con vencimiento pasado', () => {
    const retirado = units.map((u) => ({
      ...u,
      exercises: u.exercises.map((e) => (e.id === todos[0]!.id ? { ...e, retired: true } : e)),
    }));
    const p = progreso({ lessonsDone: abiertas, reviews: rev([[todos[0]!.id, '2026-10-01']]) });
    const entradaRetirado = { units: retirado, progress: p, random: azar() };
    expect(dailyReviewCount(entradaRetirado, TODAY)).toBe(0);
    expect(buildDailyReviewList(entradaRetirado, TODAY)).toEqual([]);
  });

  it('practiceConfig: modo review, sirve al plan gratis y falla sin vencidos', () => {
    const gratis = { ...initialProgress().settings, plan: 'free' as const };
    const p = progreso({
      settings: gratis,
      lessonsDone: abiertas,
      reviews: rev([[todos[0]!.id, '2026-10-01']]),
    });
    const r = practiceConfig({ kind: 'daily' }, entrada(p), TODAY);
    expect(r.ok && r.config.mode).toBe('review');
    expect(r.ok && r.config.plan).toBe('free');
    expect(
      practiceConfig({ kind: 'daily' }, entrada(progreso({ settings: gratis })), TODAY),
    ).toEqual({ ok: false, reason: 'nothing-to-review' });
  });
});

describe('recordar antes que reconocer', () => {
  const todas = units.flatMap((u) => u.exercises.filter((e) => !e.retired));
  const mcs = todas.filter((e) => e.type === 'mc');
  const mc = mcs.find((e) => e.type === 'mc' && e.prompt.startsWith('¿Cómo se dice'))!;
  const matches = todas.filter((e) => e.type === 'match');

  it('una mc con el patrón pasa a escribir conservando id y tip', () => {
    const e: Exercise = {
      id: 'u-x-e01',
      type: 'mc',
      prompt: '¿Cómo se dice "oficina"?',
      options: [
        { emoji: '🏢', text: 'Office' },
        { emoji: '🏠', text: 'House' },
      ],
      answerIndex: 0,
      tip: 'pista',
    };
    expect(toRecallExercise(e)).toEqual({
      id: 'u-x-e01',
      type: 'write',
      es: 'oficina',
      en: 'Office',
      alternatives: [],
      tip: 'pista',
    });
  });

  it('con el inglés del modo inmersión, sigue pasando a escribir desde el español y conserva tipEn', () => {
    const e: Exercise = {
      id: 'u-x-e01',
      type: 'mc',
      prompt: '¿Cómo se dice "oficina"?',
      promptEn: 'How do you say "oficina"?',
      options: [
        { emoji: '🏢', text: 'Office' },
        { emoji: '🏠', text: 'House' },
      ],
      answerIndex: 0,
      tip: '"Office" = oficina.',
      tipEn: '"Office" = oficina.',
    };
    expect(toRecallExercise(e)).toEqual({
      id: 'u-x-e01',
      type: 'write',
      es: 'oficina',
      en: 'Office',
      alternatives: [],
      tip: '"Office" = oficina.',
      tipEn: '"Office" = oficina.',
    });
  });

  it('una mc sin el patrón y los demás tipos quedan igual', () => {
    const otra = { ...mc, prompt: 'Elige la correcta' } as Exercise;
    expect(toRecallExercise(otra)).toBe(otra);
    for (const e of todas.filter((x) => x.type !== 'mc')) expect(toRecallExercise(e)).toBe(e);
  });

  it('emparejar va al final y el resto conserva su orden', () => {
    const [m1, m2] = matches;
    const [a, b] = todas.filter((e) => e.type === 'write');
    expect(ids(recognitionLast([m1!, a!, m2!, b!]))).toEqual([a!.id, b!.id, m1!.id, m2!.id]);
  });

  it('de las 25 mc de la semilla, las 22 de «¿Cómo se dice…?» se convierten con su respuesta como en y las 3 de «¿Qué significa…?» quedan igual', () => {
    expect(mcs).toHaveLength(25);
    let convertidas = 0;
    for (const e of mcs) {
      if (e.type !== 'mc') continue;
      const r = toRecallExercise(e);
      if (e.prompt.startsWith('¿Cómo se dice "')) {
        convertidas++;
        expect(r.type).toBe('write');
        expect(r.id).toBe(e.id);
        if (r.type === 'write') expect(r.en).toBe(e.options[e.answerIndex]!.text);
      } else {
        expect(r).toBe(e);
      }
    }
    expect(convertidas).toBe(22);
  });

  it('el repaso de errores no trae mc con opciones y deja emparejar al final', () => {
    const p = progreso({
      errors: [mc.id, matches[0]!.id, todas.find((e) => e.type === 'write')!.id],
    });
    const lista = buildReviewList(entrada(p));
    expect(lista.some((e) => e.type === 'mc')).toBe(false);
    expect(lista.find((e) => e.id === mc.id)!.type).toBe('write');
    expect(lista[lista.length - 1]!.type).toBe('match');
  });

  it('el repaso de hoy presenta la mc vencida como escribir', () => {
    const p = progreso({
      lessonsDone: hechas(units.length),
      reviews: { [mc.id]: { stage: 0 as const, due: '2026-10-01' } },
    });
    const [e] = buildDailyReviewList(entrada(p), TODAY);
    expect(e!.type).toBe('write');
    expect(e!.id).toBe(mc.id);
  });

  it('acertar la versión de escribir en el repaso de hoy sube la etapa del mismo ejercicio', () => {
    const inicial = progreso({
      lessonsDone: hechas(units.length),
      reviews: { [mc.id]: { stage: 0 as const, due: '2026-10-01' } },
    });
    const r = practiceConfig({ kind: 'daily' }, entrada(inicial), TODAY);
    if (!r.ok) throw new Error(r.reason);
    expect(r.config.mode).toBe('review');
    const { effects } = jugar(r.config, () => true);
    const estado = foldEvents(completar(effects, 5), TEST_CONTEXT, { initial: inicial });
    expect(estado.reviews[mc.id]).toEqual({ stage: 1, due: '2026-11-03' });
  });

  it('en el repaso de hoy emparejar queda al final aunque venza antes', () => {
    const p = progreso({
      lessonsDone: hechas(units.length),
      reviews: {
        [matches[0]!.id]: { stage: 0 as const, due: '2026-09-01' },
        [mc.id]: { stage: 0 as const, due: '2026-10-01' },
      },
    });
    const lista = buildDailyReviewList(entrada(p), TODAY);
    expect(ids(lista)).toEqual([mc.id, matches[0]!.id]);
  });
});

describe('lectura corta en el repaso', () => {
  const [texto1] = seedReadings.filter((t) => t.unitId === units[0]!.id);
  const preguntas = readingExercises(texto1!);
  const vencidas = Object.fromEntries(
    preguntas.map((q) => [q.id, { stage: 0 as const, due: '2026-10-20' }]),
  );
  const conLectura = (p: ProgressState): PracticeInput & { progress: ProgressState } => ({
    ...entrada(p),
    readings: seedReadings,
  });

  it('los textos se abren al completar su unidad', () => {
    expect(unlockedReadings(conLectura(progreso()))).toEqual([]);
    const abiertos = unlockedReadings(conLectura(progreso({ lessonsDone: hechas(1) })));
    expect(new Set(abiertos.map((t) => t.unitId))).toEqual(new Set([units[0]!.id]));
  });

  it('las preguntas vencidas de un texto abierto entran al repaso de hoy', () => {
    const p = progreso({ lessonsDone: hechas(1), reviews: vencidas });
    expect(dailyReviewCount(conLectura(p), TODAY)).toBe(preguntas.length);
    expect(ids(buildDailyReviewList(conLectura(p), TODAY))).toEqual(preguntas.map((q) => q.id));
  });

  it('sin la unidad completa o sin los textos en la entrada no se repasan', () => {
    expect(dailyReviewCount(conLectura(progreso({ reviews: vencidas })), TODAY)).toBe(0);
    expect(
      dailyReviewCount(entrada(progreso({ lessonsDone: hechas(1), reviews: vencidas })), TODAY),
    ).toBe(0);
  });

  it('las preguntas no entran en las demás prácticas del curso', () => {
    const p = progreso({ lessonsDone: hechas(5) });
    const todas = new Set(preguntas.map((q) => q.id));
    expect(buildTimedList(conLectura(p)).some((e) => todas.has(e.id))).toBe(false);
    expect(buildPersonalizedList(conLectura(p)).some((e) => todas.has(e.id))).toBe(false);
  });
});

describe('repaso con ejercicios de los paquetes de niveles', () => {
  const copia = (u: (typeof units)[number], id: string) => ({
    ...u,
    id,
    exercises: u.exercises.map((e) => ({ ...e, id: `${id}-${e.id}` })),
  });
  // Paquete: repite una unidad del curso de siempre (no se duplica) y trae dos nuevas, en su orden.
  const paquete = [units[0]!, copia(units[0]!, 'pa'), copia(units[1]!, 'pb')];
  const conPaquete = (p: ProgressState) => ({ ...entrada(p), levelUnits: [paquete] });
  const rev = (entries: string[]) =>
    Object.fromEntries(entries.map((id) => [id, { stage: 0 as const, due: '2026-10-01' }]));

  it('el repaso de errores incluye fallos de unidades del paquete', () => {
    const id = paquete[1]!.exercises[0]!.id;
    const lista = buildReviewList(conPaquete(progreso({ errors: [id] })));
    expect(ids(lista)).toEqual([id]);
    expect(buildReviewList(entrada(progreso({ errors: [id] })))).toEqual([]);
  });

  it('el repaso de hoy abre las unidades del paquete por su propio orden', () => {
    const a = paquete[1]!.exercises[0]!.id;
    const b = paquete[2]!.exercises[0]!.id;
    // Ninguna unidad del curso hecha: la primera nueva del paquete (tras una del curso) sigue
    // cerrada hasta completar la anterior del paquete.
    const nada = progreso({ reviews: rev([a, b]) });
    expect(dailyReviewCount(conPaquete(nada), TODAY)).toBe(0);
    const primera = progreso({ lessonsDone: { [units[0]!.id]: 3 }, reviews: rev([a, b]) });
    expect(ids(buildDailyReviewList(conPaquete(primera), TODAY))).toEqual([a]);
    const ambas = progreso({
      lessonsDone: { [units[0]!.id]: 3, pa: 3 },
      reviews: rev([a, b]),
    });
    expect(dailyReviewCount(conPaquete(ambas), TODAY)).toBe(2);
  });

  it('no repite ejercicios del curso de siempre', () => {
    const p = progreso({ settings: { ...initialProgress().settings, plan: 'pro' } });
    const lista = buildTimedList({ ...conPaquete(p), progress: p });
    expect(new Set(ids(lista)).size).toBe(lista.length);
  });
});

describe('refuerzo por habilidad de un nivel (reinforce-level)', () => {
  const nivel = buildTestLevelPacks()[0]!.units;
  const escucha = nivel
    .flatMap((u) => u.exercises)
    .filter((e) => e.skill === 'listen' && !e.retired);
  const lectura = nivel.flatMap((u) => u.exercises).filter((e) => e.skill === 'read' && !e.retired);
  const gratis = (o: Partial<ProgressState> = {}) =>
    progreso({ ...o, settings: { ...initialProgress().settings, plan: 'free' } });

  it('es para todos los planes, en modo repaso, solo con la habilidad pedida', () => {
    const p = gratis({ errors: [escucha[0]!.id, lectura[0]!.id] });
    const r = practiceConfig(
      { kind: 'reinforce-level', units: nivel, skill: 'listen' },
      entrada(p),
      TODAY,
    );
    if (!r.ok) throw new Error(r.reason);
    expect(r.config.mode).toBe('review');
    expect(ids(r.config.exercises as Exercise[])).toEqual([escucha[0]!.id]);
    // Sin pasar a recordar: el de escucha sigue siendo de escucha.
    expect(r.config.exercises[0]!.type).toBe(escucha[0]!.type);
  });

  it('sin nada que reforzar no arma la sesión', () => {
    const r = practiceConfig(
      { kind: 'reinforce-level', units: nivel, skill: 'listen' },
      entrada(gratis()),
      TODAY,
    );
    expect(r).toEqual({ ok: false, reason: 'nothing-to-review' });
  });

  it('hasta REINFORCE_SIZE ejercicios', () => {
    const p = gratis({ errors: escucha.map((e) => e.id) });
    expect(buildLevelReinforceList(nivel, p, 'listen').length).toBe(
      Math.min(REINFORCE_SIZE, escucha.length),
    );
  });
});

describe('refuerzos tras reprobar el examen (reinforce-exam)', () => {
  const nivel = buildTestLevelPacks()[0]!.units;
  const scores = { read: 50, listen: 40, write: 90, speak: 90, total: 67 };
  const gratis = progreso({ settings: { ...initialProgress().settings, plan: 'free' } });

  it('gratis, en modo repaso y con lo mismo que se lista', () => {
    const r = practiceConfig(
      { kind: 'reinforce-exam', units: nivel, scores, speak: true },
      entrada(gratis),
      TODAY,
    );
    if (!r.ok) throw new Error(r.reason);
    expect(r.config.mode).toBe('review');
    expect(r.config.exercises).toEqual(examReinforce(nivel, gratis, scores).map((i) => i.exercise));
    expect(r.config.exercises).toHaveLength(3);
  });

  it('sin nada que reforzar no arma la sesión', () => {
    const r = practiceConfig(
      {
        kind: 'reinforce-exam',
        units: nivel,
        scores: { read: 90, listen: 90, write: 90, speak: 20, total: 73 },
        speak: false,
      },
      entrada(gratis),
      TODAY,
    );
    expect(r).toEqual({ ok: false, reason: 'nothing-to-review' });
  });
});

describe('repaso extra para reparar la racha', () => {
  const gratis = { ...initialProgress().settings, plan: 'free' as const };
  const u0 = units[0]!;
  const unaHecha = { [u0.id]: 1 };
  const deLaPrimera = new Set(u0.lessons[0]!.exerciseIds);

  it('sirve al plan gratis, en modo review y con la marca de reparación', () => {
    const r = practiceConfig(
      { kind: 'streak-repair' },
      entrada(progreso({ settings: gratis, lessonsDone: unaHecha })),
      TODAY,
    );
    expect(r.ok && r.config.mode).toBe('review');
    expect(r.ok && r.config.streakRepair).toBe(true);
  });

  it('usa lo vencido si lo hay', () => {
    const [a] = u0.exercises;
    const p = progreso({
      settings: gratis,
      lessonsDone: unaHecha,
      reviews: { [a!.id]: { stage: 0, due: '2026-10-01' } },
    });
    const r = practiceConfig({ kind: 'streak-repair' }, entrada(p), TODAY);
    expect(r.ok && ids([...r.config.exercises])).toEqual([a!.id]);
  });

  it('sin nada vencido, ejercicios de lecciones hechas, mezclados y hasta 12', () => {
    const lista = buildStreakRepairList(entrada(progreso({ lessonsDone: unaHecha })));
    expect(lista.length).toBe(Math.min(DAILY_REVIEW_SIZE, deLaPrimera.size));
    expect(lista.every((e) => deLaPrimera.has(e.id))).toBe(true);
    const muchas = buildStreakRepairList(entrada(progreso({ lessonsDone: hechas(2) })));
    expect(muchas.length).toBe(DAILY_REVIEW_SIZE);
  });

  it('sin ninguna lección hecha no se ofrece', () => {
    expect(
      practiceConfig({ kind: 'streak-repair' }, entrada(progreso({ settings: gratis })), TODAY),
    ).toEqual({ ok: false, reason: 'nothing-to-review' });
  });

  it('el motor marca session_completed@1 con streakRepair y el pliegue repara la racha', () => {
    const p = progreso({
      settings: gratis,
      lessonsDone: unaHecha,
      // Domingo 25 con la gracia de esa semana gastada: el martes 27 (hoy) se ve rota.
      streak: { streak: 7, best: 7, lastDay: '2026-10-25', shieldMonth: '', graceWeek: '2026-W44' },
    });
    const r = practiceConfig({ kind: 'streak-repair' }, entrada(p), TODAY);
    if (!r.ok) throw new Error(r.reason);
    // Con un límite de tiempo la sesión termina sola, sin tener que responder.
    const ini = startLesson({ ...r.config, timeLimitSec: 1 }, T0);
    if (!ini.ok) throw new Error();
    const fin = stepLesson(ini.state, { type: 'tick', nowMs: T0 + 1000 });
    const [evento] = completar(fin.effects);
    expect(evento).toMatchObject({
      type: 'session_completed@1',
      payload: { mode: 'review', streakRepair: true },
    });
    expect(foldEvents([evento!], TEST_CONTEXT, { initial: p }).streak).toMatchObject({
      streak: 8,
      repairWeek: '2026-W44',
    });
  });
});

describe('preguntas de clips en el repaso', () => {
  const pack = buildTestLevelPacks()[0]!;
  const pregunta = clipExercises(pack.units[0]!.clips![0]!)[0]!;
  const fallada = (extra: Partial<ProgressState> = {}) => ({
    ...entrada(
      progreso({
        errors: [pregunta.id],
        reviews: { [pregunta.id]: { stage: 0, due: TODAY } },
        ...extra,
      }),
    ),
    levelUnits: [pack.units],
  });

  it('vuelve con su audio, aunque su unidad también esté en el curso de siempre', () => {
    expect(units.some((u) => u.id === pack.units[0]!.id)).toBe(true);
    expect(buildReviewList(fallada())).toEqual([pregunta]);
    expect(buildDailyReviewList(fallada(), TODAY)).toEqual([pregunta]);
    expect(dailyReviewCount(fallada(), TODAY)).toBe(1);
  });

  it('sin el paquete o sin la pregunta en el contenido, se omite', () => {
    expect(buildReviewList({ ...fallada(), levelUnits: [] })).toEqual([]);
    const otra = { ...fallada(), progress: progreso({ errors: [`${pregunta.id}9`] }) };
    expect(buildReviewList(otra)).toEqual([]);
  });

  it('un fallo en la sesión de repaso no gasta vidas en el plan gratis', () => {
    const gratis = { ...progreso().settings, plan: 'free' as const };
    const r = practiceConfig({ kind: 'daily' }, fallada({ settings: gratis }), TODAY);
    expect(r).toMatchObject({ ok: true, config: { plan: 'free' } });
    if (!r.ok || pregunta.type !== 'mc') throw new Error('sin repaso');
    const inicio = startLesson(r.config, T0);
    if (!inicio.ok) throw new Error(inicio.reason);
    const mala = (pregunta.answerIndex + 1) % pregunta.options.length;
    const paso = stepLesson(inicio.state, {
      type: 'submit',
      answer: { type: 'mc', optionIndex: mala },
      nowMs: T0,
    });
    expect(paso.state).toMatchObject({ wrong: 1, hearts: 5 });
  });
});
