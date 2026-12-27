import { describe, expect, it } from 'vitest';
import puntuacion from '../../fixtures/puntuacion.json';
import { ProgressEventSchema } from '../events';
import { applyEvent, foldEvents, parseKnownEvents } from './fold';
import {
  MAX_HEARTS,
  PAIR_EXERCISE_PREFIX,
  PRICES,
  READING_EXERCISE_PREFIX,
  CLIP_EXERCISE_PREFIX,
  WORD_EXERCISE_PREFIX,
  currentHearts,
  initialProgress,
  type ProgressState,
} from './state';
import { isLessonUnlocked } from '../practice';
import { CLIP_ID_PREFIX, READING_ID_PREFIX, RESERVED_EXERCISE_PREFIXES } from '@linguapop/content';
import { weekKey } from '../streak';
import { TEST_CONTEXT as ctx, UNIT_IDS, evento, sesion } from './test-support';

const HOY = '2026-10-27';

// ---------- Escenarios de referencia de la versión heredada ----------

type Escenario = (typeof puntuacion.escenarios)[number];

function estadoDesde(e: Escenario['estadoInicial']): ProgressState {
  const base = initialProgress();
  return {
    ...base,
    xp: e.xp,
    gems: e.gems,
    settings: { ...base.settings, plan: e.pro ? 'pro' : 'free', dailyGoalXp: e.goal },
    lessonsDone: Object.fromEntries(UNIT_IDS.map((id, i) => [id, e.done[i] ?? 0])),
    stats: { ...base.stats, ...e.stats },
    achievements: Object.fromEntries((e.ach as string[]).map((a) => [a, 'antes'])),
    streak: { streak: e.streak, best: e.best, lastDay: e.lastDay, shieldMonth: e.shield },
    xpByDay: e.xpHoy ? { [HOY]: e.xpHoy } : {},
  };
}

function eventoDesde(s: Escenario['sesion']) {
  const usaUnidad = s.mode === 'lesson' || s.mode === 'test';
  return sesion({
    mode: s.mode as 'lesson' | 'review' | 'practice' | 'timed' | 'test',
    ...(usaUnidad ? { unitId: UNIT_IDS[s.unit] } : {}),
    ...(s.mode === 'lesson' ? { lessonId: `${UNIT_IDS[s.unit]}-l${s.lesson + 1}` } : {}),
    correct: s.correct,
    wrong: s.wrong,
    answered: s.answered,
    outOfHearts: s.outOfHearts,
  });
}

describe('pliegue: escenarios de referencia de la versión heredada', () => {
  it.each(puntuacion.escenarios)('$nombre', (e) => {
    const resultado = foldEvents([eventoDesde(e.sesion)], ctx, {
      initial: estadoDesde(e.estadoInicial),
    });
    expect(resultado.xp).toBe(e.esperado.xp);
    expect(resultado.gems).toBe(e.esperado.gems);
    expect(UNIT_IDS.map((id) => resultado.lessonsDone[id] ?? 0)).toEqual(e.esperado.done);
    expect({
      lessons: resultado.stats.lessons,
      correct: resultado.stats.correct,
      total: resultado.stats.total,
      perfect: resultado.stats.perfect,
      timedBest: resultado.stats.timedBest,
    }).toEqual(e.esperado.stats);
    expect(Object.keys(resultado.achievements).sort()).toEqual(e.esperado.ach);
    expect(resultado.streak).toEqual({
      streak: e.esperado.streak,
      best: e.esperado.best,
      lastDay: e.esperado.lastDay,
      shieldMonth: e.esperado.shield,
    });
  });
});

// ---------- Idempotencia, orden y eventos desconocidos ----------

describe('pliegue: idempotencia y orden', () => {
  const lecciones = [
    sesion(
      {
        mode: 'lesson',
        unitId: 'u-saludos',
        lessonId: 'u-saludos-l1',
        correct: 10,
        wrong: 0,
        answered: 10,
      },
      '2026-10-27T10:00:00.000Z',
    ),
    sesion(
      {
        mode: 'lesson',
        unitId: 'u-saludos',
        lessonId: 'u-saludos-l2',
        correct: 8,
        wrong: 2,
        answered: 10,
      },
      '2026-10-27T11:00:00.000Z',
    ),
    sesion(
      {
        mode: 'lesson',
        unitId: 'u-saludos',
        lessonId: 'u-saludos-l3',
        correct: 9,
        wrong: 1,
        answered: 10,
      },
      '2026-10-28T09:00:00.000Z',
    ),
  ];

  it('un id repetido cuenta una sola vez', () => {
    const una = foldEvents(lecciones, ctx);
    const repetidas = foldEvents([...lecciones, lecciones[0]!, lecciones[1]!, lecciones[0]!], ctx);
    expect(repetidas).toEqual(una);
    expect(una.xp).toBeGreaterThan(0);
  });

  it('no depende del orden de llegada', () => {
    const ordenado = foldEvents(lecciones, ctx);
    expect(foldEvents([...lecciones].reverse(), ctx)).toEqual(ordenado);
    expect(foldEvents([lecciones[1]!, lecciones[2]!, lecciones[0]!], ctx)).toEqual(ordenado);
  });

  it('eventos con la misma fecha se ordenan por id, siempre igual', () => {
    const a = evento(
      'purchase@1',
      { item: 'hearts', costGems: 30 },
      '2026-10-27T12:00:00.000Z',
      '00000000-0000-4000-8000-0000000000aa',
    );
    const b = sesion(
      { mode: 'practice', correct: 5, wrong: 0, answered: 5 },
      '2026-10-27T12:00:00.000Z',
    );
    expect(foldEvents([a, b], ctx)).toEqual(foldEvents([b, a], ctx));
  });

  it('el estado desde cero es el mismo que plegar en dos tramos', () => {
    const entero = foldEvents(lecciones, ctx);
    const parcial = foldEvents(lecciones.slice(0, 2), ctx);
    const resto = foldEvents(lecciones.slice(2), ctx, { initial: parcial });
    expect(resto).toEqual(entero);
  });

  it('los eventos rechazados por el servidor no cuentan', () => {
    const rechazado = new Set([lecciones[1]!.id]);
    const resultado = foldEvents(lecciones, ctx, { rejectedIds: rechazado });
    expect(resultado.lessonsDone['u-saludos']).toBe(1); // la 3 ya no es la siguiente sin la 2
    expect(resultado.stats.correct).toBe(10); // solo la lección 1: la 2 se rechazó y la 3 quedó adelantada y no se juega
  });

  it('un cliente ignora los eventos de tipos o versiones que no conoce', () => {
    const valido = lecciones[0]!;
    const ajenos = [
      {
        ...valido,
        id: '00000000-0000-4000-8000-0000000000b1',
        type: 'level_up@1',
        payload: { level: 2 },
      },
      { ...valido, id: '00000000-0000-4000-8000-0000000000b2', type: 'purchase@2', payload: {} },
      'basura',
      null,
    ];
    const conocidos = parseKnownEvents([valido, ...ajenos]);
    expect(conocidos).toHaveLength(1);
    expect(ProgressEventSchema.safeParse(conocidos[0]).success).toBe(true);
  });

  it('plegar nunca modifica el estado recibido', () => {
    const inicial = initialProgress();
    const copia = JSON.parse(JSON.stringify(inicial)) as typeof inicial;
    foldEvents(lecciones, ctx, { initial: inicial });
    expect(inicial).toEqual(copia);
  });
});

// ---------- Progreso de lecciones y unidades ----------

describe('pliegue: lecciones y unidades', () => {
  it('una lección solo avanza si es la siguiente; repetirla no avanza ni da gemas', () => {
    let s = foldEvents(
      [
        sesion({
          mode: 'lesson',
          unitId: 'u-saludos',
          lessonId: 'u-saludos-l1',
          correct: 10,
          wrong: 0,
          answered: 10,
        }),
      ],
      ctx,
    );
    expect(s.lessonsDone['u-saludos']).toBe(1);
    const gemasAntes = s.gems;
    s = applyEvent(
      s,
      sesion(
        {
          mode: 'lesson',
          unitId: 'u-saludos',
          lessonId: 'u-saludos-l1',
          correct: 10,
          wrong: 0,
          answered: 10,
        },
        '2026-10-27T13:00:00.000Z',
      ),
      ctx,
    );
    expect(s.lessonsDone['u-saludos']).toBe(1);
    expect(s.gems).toBeGreaterThanOrEqual(gemasAntes); // solo bonos de logros, nunca el premio de la lección
    s = applyEvent(
      s,
      sesion(
        {
          mode: 'lesson',
          unitId: 'u-saludos',
          lessonId: 'u-saludos-l3',
          correct: 10,
          wrong: 0,
          answered: 10,
        },
        '2026-10-27T14:00:00.000Z',
      ),
      ctx,
    );
    expect(s.lessonsDone['u-saludos']).toBe(1); // saltarse la 2 no cuenta
  });

  it('una prueba de nivel aprobada completa todas las unidades hasta la elegida', () => {
    const s = foldEvents(
      [sesion({ mode: 'test', unitId: 'u-familia', correct: 11, wrong: 1, answered: 12 })],
      ctx,
    );
    expect(UNIT_IDS.map((id) => s.lessonsDone[id] ?? 0)).toEqual([3, 3, 3, 0, 0]);
  });

  it('el cofre se abre una vez y solo con la unidad completa', () => {
    const cofre = (at: string) =>
      evento('chest_opened@1', { unitId: 'u-saludos', gems: 40, xp: 20 }, at);
    const sinCompletar = foldEvents([cofre('2026-10-27T10:00:00.000Z')], ctx);
    expect(sinCompletar.chestsOpened).toEqual([]);
    expect(sinCompletar.gems).toBe(50);

    const completa = estadoDesde({
      ...puntuacion.escenarios[0]!.estadoInicial,
      done: [3, 0, 0, 0, 0],
    });
    const una = foldEvents([cofre('2026-10-27T10:00:00.000Z')], ctx, { initial: completa });
    expect(una.chestsOpened).toEqual(['u-saludos']);
    expect(una.gems).toBeGreaterThanOrEqual(90);
    expect(una.xp).toBe(20);
    expect(una.streak.streak).toBe(0); // abrir un cofre no cuenta como actividad de racha
    const dos = foldEvents(
      [cofre('2026-10-27T10:00:00.000Z'), cofre('2026-10-27T11:00:00.000Z')],
      ctx,
      { initial: completa },
    );
    expect(dos.xp).toBe(20);
  });
});

// ---------- Errores, palabras y vidas ----------

describe('pliegue: errores, palabras y vidas', () => {
  const resp = (
    exerciseId: string,
    correct: boolean,
    mode: 'lesson' | 'review' | 'timed' = 'lesson',
    extra: { skipped?: boolean; typed?: boolean } = {},
    at = '2026-10-27T10:00:00.000Z',
  ) => evento('exercise_answered@1', { exerciseId, correct, mode, ...extra }, at);

  it('un fallo agrega el ejercicio al repaso y suma su debilidad', () => {
    const s = foldEvents(
      [
        resp('u-saludos-e03', false),
        resp('u-saludos-e03', false, 'lesson', {}, '2026-10-27T10:01:00.000Z'),
      ],
      ctx,
    );
    expect(s.errors).toEqual(['u-saludos-e03']);
    expect(s.weak['u-saludos-e03']).toBe(2);
  });

  it('acertar en el repaso lo quita; acertar en una lección no', () => {
    const fallo = resp('u-saludos-e03', false);
    expect(
      foldEvents(
        [fallo, resp('u-saludos-e03', true, 'lesson', {}, '2026-10-27T10:05:00.000Z')],
        ctx,
      ).errors,
    ).toEqual(['u-saludos-e03']);
    const repasado = foldEvents(
      [fallo, resp('u-saludos-e03', true, 'review', {}, '2026-10-27T10:05:00.000Z')],
      ctx,
    );
    expect(repasado.errors).toEqual([]);
    expect(repasado.weak['u-saludos-e03']).toBe(1); // la debilidad histórica se conserva
  });

  it('un ejercicio omitido no cambia nada', () => {
    const s = foldEvents([resp('u-saludos-e03', false, 'lesson', { skipped: true })], ctx);
    expect(s.errors).toEqual([]);
    expect(s.weak).toEqual({});
  });

  it('los ejercicios de palabra (w-) van a las palabras a mejorar y salen al acertar en repaso', () => {
    const s = foldEvents(
      [resp('w-cheese', false), resp('w-cheese', false, 'lesson', {}, '2026-10-27T10:01:00.000Z')],
      ctx,
    );
    expect(s.words).toEqual({ cheese: 2 });
    expect(s.errors).toEqual([]);
    const limpio = applyEvent(
      s,
      resp('w-cheese', true, 'review', {}, '2026-10-27T10:09:00.000Z'),
      ctx,
    );
    expect(limpio.words).toEqual({});
  });

  it('hablar escribiendo marca el ejercicio en `speakTyped`; acertarlo en voz alta lo quita', () => {
    const escrito = foldEvents([resp('u-saludos-e05', true, 'lesson', { typed: true })], ctx);
    expect(escrito.speakTyped).toEqual(['u-saludos-e05']);
    // Cuenta como respondido para la lección (tiene lugar en el repaso) y sin error.
    expect(escrito.reviews['u-saludos-e05']).toBeDefined();
    expect(escrito.errors).toEqual([]);
    const fallo = applyEvent(
      escrito,
      resp('u-saludos-e05', false, 'review', {}, '2026-10-27T10:03:00.000Z'),
      ctx,
    );
    expect(fallo.speakTyped).toEqual(['u-saludos-e05']); // un fallo no cambia la marca
    const voz = applyEvent(
      escrito,
      resp('u-saludos-e05', true, 'review', {}, '2026-10-27T10:05:00.000Z'),
      ctx,
    );
    expect(voz.speakTyped).toEqual([]);
    // Omitir no la quita.
    expect(
      applyEvent(
        escrito,
        resp('u-saludos-e05', true, 'lesson', { skipped: true }, '2026-10-27T10:06:00.000Z'),
        ctx,
      ).speakTyped,
    ).toEqual(['u-saludos-e05']);
  });

  it('un historial sin `typed` da el mismo estado que antes, con `speakTyped` vacío', () => {
    const historial = [
      resp('u-saludos-e05', true),
      resp('u-saludos-e03', false, 'lesson', {}, '2026-10-27T10:01:00.000Z'),
      resp('u-saludos-e03', true, 'review', {}, '2026-10-27T10:02:00.000Z'),
    ];
    const s = foldEvents(historial, ctx);
    expect(s.speakTyped).toEqual([]);
    expect(s.reviews['u-saludos-e05']).toBeDefined();
    expect(Object.keys(s).sort()).toEqual(Object.keys(initialProgress()).sort());
  });

  it('el repaso pendiente tiene un tope de 200', () => {
    const muchos = Array.from({ length: 205 }, (_, i) =>
      resp(
        `u-saludos-e${i}`,
        false,
        'lesson',
        {},
        `2026-10-27T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
      ),
    );
    expect(foldEvents(muchos, ctx).errors).toHaveLength(200);
  });

  it('en el plan gratis cada fallo quita una vida, salvo en el desafío; en PRO no', () => {
    const gratis = evento('settings_changed@1', { plan: 'free' }, '2026-10-27T09:00:00.000Z');
    const s = foldEvents(
      [
        gratis,
        resp('u-saludos-e01', false),
        resp('u-saludos-e02', false, 'lesson', {}, '2026-10-27T10:01:00.000Z'),
        resp('u-saludos-e04', false, 'timed', {}, '2026-10-27T10:02:00.000Z'),
      ],
      ctx,
    );
    expect(s.hearts).toBe(MAX_HEARTS - 2);
    const pro = foldEvents([resp('u-saludos-e01', false)], ctx);
    expect(pro.hearts).toBe(MAX_HEARTS);
  });

  it('las vidas nunca bajan de 0 y se recargan al empezar un día nuevo', () => {
    const gratis = evento('settings_changed@1', { plan: 'free' }, '2026-10-27T09:00:00.000Z');
    const fallos = Array.from({ length: 7 }, (_, i) =>
      resp(`u-saludos-e0${i}`, false, 'lesson', {}, `2026-10-27T10:0${i}:00.000Z`),
    );
    const s = foldEvents([gratis, ...fallos], ctx);
    expect(s.hearts).toBe(0);
    expect(currentHearts(s, '2026-10-27')).toBe(0);
    expect(currentHearts(s, '2026-10-28')).toBe(MAX_HEARTS);
    const otroDia = applyEvent(
      s,
      resp('u-saludos-e09', false, 'lesson', {}, '2026-10-28T10:00:00.000Z'),
      ctx,
    );
    expect(otroDia.hearts).toBe(MAX_HEARTS - 1);
  });
});

// ---------- Llamadas ----------

describe('pliegue: llamadas con Nova', () => {
  const llamada = (
    p: Partial<{
      firstTry: number;
      later: number;
      gaveUp: number;
      completed: boolean;
      durationSec: number;
      aiExchanges: number;
      weakWords: string[];
    }> = {},
  ) =>
    evento('call_completed@1', {
      topicId: 't-presentarse',
      durationSec: 200,
      completed: true,
      firstTry: 5,
      later: 2,
      gaveUp: 1,
      weakWords: ['thank', 'fine'],
      aiExchanges: 0,
      ...p,
    });

  it('da XP por respuestas y por completar, cuenta la llamada y suma las palabras', () => {
    const s = foldEvents([llamada()], ctx);
    expect(s.xp).toBe(5 * 15 + 2 * 8 + 20);
    expect(s.stats.calls).toBe(1);
    expect(s.stats.callSeconds).toBe(200);
    expect(s.words).toEqual({ thank: 1, fine: 1 });
    expect(s.streak.streak).toBe(1);
    expect(s.achievements['nova']).toBeDefined();
  });

  it('colgar pronto y sin respuestas no cuenta como llamada', () => {
    const s = foldEvents(
      [
        llamada({
          firstTry: 0,
          later: 0,
          gaveUp: 0,
          completed: false,
          durationSec: 10,
          weakWords: [],
        }),
      ],
      ctx,
    );
    expect(s.stats.calls).toBe(0);
    expect(s.xp).toBe(0);
  });

  it('con IA da 12 de XP por intercambio', () => {
    const s = foldEvents(
      [llamada({ aiExchanges: 6, firstTry: 0, later: 0, gaveUp: 0, weakWords: [] })],
      ctx,
    );
    expect(s.xp).toBe(6 * 12 + 20);
  });
});

// ---------- Ajustes, metas y logros ----------

describe('pliegue: ajustes, meta diaria y logros', () => {
  const lec = (at: string, lessonId = 'u-saludos-l1') =>
    sesion(
      { mode: 'lesson', unitId: 'u-saludos', lessonId, correct: 10, wrong: 0, answered: 10 },
      at,
    );

  it('el modo inmersión se activa y se desactiva con eventos y no toca los demás ajustes', () => {
    const base = foldEvents([], ctx);
    expect(base.settings.immersion).toBeUndefined();
    const activo = foldEvents(
      [evento('settings_changed@1', { immersion: true }, '2026-10-27T09:00:00.000Z')],
      ctx,
    );
    expect(activo.settings).toEqual({ ...base.settings, immersion: true });
    const otra = foldEvents(
      [
        evento('settings_changed@1', { immersion: true }, '2026-10-27T09:00:00.000Z'),
        evento('settings_changed@1', { dailyGoalXp: 80 }, '2026-10-27T09:30:00.000Z'),
      ],
      ctx,
    );
    expect(otra.settings).toMatchObject({ immersion: true, dailyGoalXp: 80 });
    const apagado = foldEvents(
      [
        evento('settings_changed@1', { immersion: true }, '2026-10-27T09:00:00.000Z'),
        evento('settings_changed@1', { immersion: false }, '2026-10-27T10:00:00.000Z'),
      ],
      ctx,
    );
    expect(apagado.settings.immersion).toBe(false);
  });

  it('la meta diaria cambia cuándo se paga el bono', () => {
    const meta20 = foldEvents(
      [
        evento('settings_changed@1', { dailyGoalXp: 20 }, '2026-10-27T09:00:00.000Z'),
        lec('2026-10-27T10:00:00.000Z'),
      ],
      ctx,
    );
    const meta1000 = foldEvents(
      [
        evento('settings_changed@1', { dailyGoalXp: 1000 }, '2026-10-27T09:00:00.000Z'),
        lec('2026-10-27T10:00:00.000Z'),
      ],
      ctx,
    );
    expect(meta20.gems - meta1000.gems).toBe(10 + 5); // bono de meta y el logro 'goal'
    expect(meta20.achievements['goal']).toBeDefined();
    expect(meta1000.achievements['goal']).toBeUndefined();
  });

  it('el bono de meta se paga una sola vez al día', () => {
    const una = foldEvents([lec('2026-10-27T10:00:00.000Z', 'u-saludos-l1')], ctx);
    const dos = applyEvent(una, lec('2026-10-27T11:00:00.000Z', 'u-saludos-l2'), ctx);
    expect(una.xpByDay[HOY]).toBe(120);
    expect(dos.xpByDay[HOY]).toBe(240);
    expect(dos.gems - una.gems).toBe(10); // solo el premio de la lección: sin segundo bono de meta
  });

  it('el día depende de la zona horaria del usuario', () => {
    const tarde = '2026-10-28T02:30:00.000Z'; // 27 a las 21:30 en Bogotá
    const bogota = foldEvents(
      [
        evento('settings_changed@1', { timeZone: 'America/Bogota' }, '2026-10-27T09:00:00.000Z'),
        lec(tarde),
      ],
      ctx,
    );
    expect(bogota.streak.lastDay).toBe('2026-10-27');
    const utc = foldEvents([lec(tarde)], ctx);
    expect(utc.streak.lastDay).toBe('2026-10-28');
  });

  it('el plan gratis desactiva el protector de racha (con la gracia semanal ya gastada)', () => {
    const base = {
      ...initialProgress(),
      streak: {
        streak: 4,
        best: 4,
        lastDay: '2026-10-25',
        shieldMonth: '',
        graceWeek: weekKey('2026-10-26'),
      },
    };
    const pro = foldEvents([lec('2026-10-27T10:00:00.000Z')], ctx, { initial: base });
    expect(pro.streak.streak).toBe(5);
    const gratis = foldEvents(
      [
        evento('settings_changed@1', { plan: 'free' }, '2026-10-27T09:00:00.000Z'),
        lec('2026-10-27T10:00:00.000Z'),
      ],
      ctx,
      { initial: base },
    );
    expect(gratis.streak.streak).toBe(1);
  });

  it('los bonos de logros pueden encadenar el siguiente logro en el mismo evento', () => {
    const casi = { ...initialProgress(), gems: 190 };
    const s = foldEvents([sesion({ mode: 'practice', correct: 10, wrong: 0, answered: 10 })], ctx, {
      initial: casi,
    });
    // 190 + 2 (práctica) + 5 (first) = 197; el logro 'goal' suma 5 más: 202 desbloquea 'gems200'
    expect(s.achievements['gems200']).toBeDefined();
  });

  it('un logro desbloqueado no se paga dos veces', () => {
    const s = foldEvents(
      [lec('2026-10-27T10:00:00.000Z'), lec('2026-10-27T11:00:00.000Z', 'u-saludos-l2')],
      ctx,
    );
    const claves = Object.keys(s.achievements);
    expect(new Set(claves).size).toBe(claves.length);
    expect(s.achievements['first']).toBe('2026-10-27T10:00:00.000Z');
  });
});

// ---------- Tienda de gemas ----------

describe('pliegue: tienda de gemas', () => {
  const comprar = (
    item: 'hearts' | 'streak_shield',
    costGems: number,
    at = '2026-10-27T12:00:00.000Z',
  ) => evento('purchase@1', { item, costGems }, at);
  const gratisSinVidas = (): ProgressState => ({
    ...initialProgress(),
    gems: 100,
    hearts: 1,
    heartsDay: HOY,
    settings: { ...initialProgress().settings, plan: 'free' },
  });

  it('recargar vidas cuesta 30 gemas y las deja en 5', () => {
    const s = foldEvents([comprar('hearts', PRICES.hearts)], ctx, { initial: gratisSinVidas() });
    expect(s.hearts).toBe(MAX_HEARTS);
    expect(s.gems).toBe(70);
  });

  it('no cobra si ya tiene todas las vidas, si faltan gemas o si el precio no coincide', () => {
    const llenas = { ...gratisSinVidas(), hearts: MAX_HEARTS };
    expect(foldEvents([comprar('hearts', 30)], ctx, { initial: llenas }).gems).toBe(100);
    const pobre = { ...gratisSinVidas(), gems: 10 };
    expect(foldEvents([comprar('hearts', 30)], ctx, { initial: pobre }).hearts).toBe(1);
    expect(foldEvents([comprar('hearts', 1)], ctx, { initial: gratisSinVidas() }).hearts).toBe(1);
  });

  it('el protector extra solo se repone si ya se usó este mes', () => {
    const usado = {
      ...initialProgress(),
      gems: 100,
      streak: { streak: 3, best: 3, lastDay: HOY, shieldMonth: '2026-10' },
    };
    const repuesto = foldEvents([comprar('streak_shield', PRICES.streak_shield)], ctx, {
      initial: usado,
    });
    expect(repuesto.streak.shieldMonth).toBe('');
    expect(repuesto.gems).toBe(40);
    const sinUsar = { ...usado, streak: { ...usado.streak, shieldMonth: '' } };
    expect(foldEvents([comprar('streak_shield', 60)], ctx, { initial: sinUsar }).gems).toBe(100);
    const mesAnterior = { ...usado, streak: { ...usado.streak, shieldMonth: '2026-09' } };
    expect(foldEvents([comprar('streak_shield', 60)], ctx, { initial: mesAnterior }).gems).toBe(
      100,
    );
  });

  it('comprar la misma vez dos veces (id repetido) cobra una sola', () => {
    const compra = comprar('hearts', 30);
    const s = foldEvents([compra, compra], ctx, { initial: gratisSinVidas() });
    expect(s.gems).toBe(70);
  });
});

// ---------- Lecciones cerradas y llamadas vacías ----------

describe('pliegue: lo que no se puede jugar no da premio', () => {
  const leccion = (unitId: string, n: number, hora = 10) =>
    sesion(
      { mode: 'lesson', unitId, lessonId: `${unitId}-l${n}`, correct: 10, wrong: 0, answered: 10 },
      `2026-10-27T${String(hora).padStart(2, '0')}:00:00.000Z`,
    );

  it('una lección adelantada no cambia nada: ni XP, ni gemas, ni racha, ni progreso', () => {
    const s = foldEvents([leccion('u-saludos', 3)], ctx);
    expect(s).toEqual(foldEvents([], ctx));
  });

  it('una lección de una unidad todavía cerrada no cambia nada', () => {
    expect(foldEvents([leccion('u-comida', 1)], ctx)).toEqual(foldEvents([], ctx));
  });

  it('repetir la misma lección adelantada no se puede farmear', () => {
    const s = foldEvents([leccion('u-saludos', 2, 10), leccion('u-saludos', 2, 11)], ctx);
    expect(s.xp).toBe(0);
    expect(s.gems).toBe(initialProgress().gems);
    expect(s.lessonsDone['u-saludos'] ?? 0).toBe(0);
  });

  it('la siguiente por hacer sí da premio y abre la que sigue', () => {
    const s = foldEvents([leccion('u-saludos', 1, 10), leccion('u-saludos', 2, 11)], ctx);
    expect(s.lessonsDone['u-saludos']).toBe(2);
    expect(s.xp).toBeGreaterThan(0);
  });

  it('al completar una unidad se abre la siguiente', () => {
    const s = foldEvents(
      [
        leccion('u-saludos', 1, 9),
        leccion('u-saludos', 2, 10),
        leccion('u-saludos', 3, 11),
        leccion('u-comida', 1, 12),
      ],
      ctx,
    );
    expect(s.lessonsDone['u-comida']).toBe(1);
  });

  it('una llamada que no cuenta no extiende la racha', () => {
    const vacia = evento('call_completed@1', {
      topicId: 't-presentarse',
      durationSec: 3,
      completed: false,
      firstTry: 0,
      later: 0,
      gaveUp: 0,
      weakWords: [],
      aiExchanges: 0,
    });
    expect(foldEvents([vacia], ctx).streak.streak).toBe(0);
  });

  it('el pliegue y la pantalla aplican la misma regla de desbloqueo', () => {
    const unidades = ctx.units.map((u) => ({
      id: u.id,
      lessons: u.lessonIds.map((id) => ({ id })),
    })) as unknown as Parameters<typeof isLessonUnlocked>[0];
    for (const [u, unit] of ctx.units.entries()) {
      for (const hechas of [0, 1, 2, 3]) {
        for (const anterior of [0, 2, 3]) {
          const lessonsDone = {
            ...Object.fromEntries(ctx.units.slice(0, u).map((x) => [x.id, anterior])),
            [unit.id]: hechas,
          };
          for (const lessonId of unit.lessonIds) {
            const [, , n] = lessonId.match(/^(.*)-l(\d)$/) ?? [];
            const inicial = { ...initialProgress(), lessonsDone };
            const jugada = foldEvents([leccion(unit.id, Number(n))], ctx, { initial: inicial });
            const pago = jugada.xp > inicial.xp;
            expect(pago, `${lessonId} con ${JSON.stringify(lessonsDone)}`).toBe(
              isLessonUnlocked(unidades, lessonsDone, unit.id, lessonId),
            );
          }
        }
      }
    }
  });
});

describe('pliegue: calendario de repaso espaciado', () => {
  const E = 'u-saludos-e03';
  const resp = (correct: boolean, at: string, extra: { skipped?: boolean } = {}, id = E) =>
    evento('exercise_answered@1', { exerciseId: id, correct, mode: 'lesson', ...extra }, at);
  const dia = (d: string) => `2026-11-${d}T10:00:00.000Z`;

  it('primer acierto vence al día siguiente (etapa 0)', () => {
    expect(foldEvents([resp(true, dia('01'))], ctx).reviews[E]).toEqual({
      stage: 0,
      due: '2026-11-02',
    });
  });

  it('aciertos al vencer suben +7, +30 y se quedan en +30', () => {
    const s = foldEvents(
      [resp(true, dia('01')), resp(true, dia('02')), resp(true, dia('09')), resp(true, dia('10'))],
      ctx,
    );
    expect(s.reviews[E]).toEqual({ stage: 2, due: '2026-12-10' });
    const e1 = foldEvents([resp(true, dia('01')), resp(true, dia('02'))], ctx);
    expect(e1.reviews[E]).toEqual({ stage: 1, due: '2026-11-09' });
    const e2 = foldEvents(
      [resp(true, dia('01')), resp(true, dia('02')), resp(true, dia('09'))],
      ctx,
    );
    expect(e2.reviews[E]).toEqual({ stage: 2, due: '2026-12-09' });
  });

  it('un acierto antes de vencer mantiene la etapa y re-ancla el vencimiento', () => {
    const s = foldEvents(
      [resp(true, dia('01')), resp(true, dia('02')), resp(true, dia('03'))],
      ctx,
    );
    expect(s.reviews[E]).toEqual({ stage: 1, due: '2026-11-10' });
  });

  it('un fallo vuelve a la etapa 0 con +1', () => {
    const s = foldEvents(
      [resp(true, dia('01')), resp(true, dia('02')), resp(false, dia('05'))],
      ctx,
    );
    expect(s.reviews[E]).toEqual({ stage: 0, due: '2026-11-06' });
  });

  it('un ejercicio omitido no mueve el calendario', () => {
    const s = foldEvents([resp(true, dia('01')), resp(false, dia('05'), { skipped: true })], ctx);
    expect(s.reviews[E]).toEqual({ stage: 0, due: '2026-11-02' });
  });

  it('las palabras sueltas no entran en el calendario', () => {
    const s = foldEvents([resp(true, dia('01'), {}, 'w-hello')], ctx);
    expect(s.reviews).toEqual({});
  });

  it('un acierto en modo repaso sube la etapa y quita el error: el repaso avanza el calendario', () => {
    const repaso = (correct: boolean, at: string) =>
      evento('exercise_answered@1', { exerciseId: E, correct, mode: 'review' }, at);
    const s = foldEvents([resp(false, dia('01')), repaso(true, dia('02'))], ctx);
    expect(s.reviews[E]).toEqual({ stage: 1, due: '2026-11-09' });
    expect(s.errors).not.toContain(E);
  });

  it('el mismo historial da el mismo calendario', () => {
    const evs = [resp(true, dia('01')), resp(true, dia('02')), resp(false, dia('04'))];
    expect(foldEvents(evs, ctx).reviews).toEqual(foldEvents(evs, ctx).reviews);
  });
});

describe('pliegue: dominio y retención a +7', () => {
  const E = 'u-saludos-e03';
  const resp = (correct: boolean, at: string, extra: { skipped?: boolean } = {}, id = E) =>
    evento('exercise_answered@1', { exerciseId: id, correct, mode: 'lesson', ...extra }, at);
  const f = (d: string) => `${d}T10:00:00.000Z`;
  const hasta30 = [
    resp(true, f('2026-11-01')),
    resp(true, f('2026-11-02')),
    resp(true, f('2026-11-09')),
  ];

  it('nace vacío', () => {
    expect(initialProgress().retention7).toEqual([]);
    expect(foldEvents([resp(true, f('2026-11-01'))], ctx).reviews[E]?.mastered).toBeFalsy();
  });

  it('acertar en etapa 2 con el vencimiento cumplido domina y vence a +30', () => {
    const s = foldEvents([...hasta30, resp(true, f('2026-12-09'))], ctx);
    expect(s.reviews[E]).toEqual({ stage: 2, due: '2027-01-08', mastered: true });
  });

  it('un acierto anticipado en etapa 2 conserva el dominio y re-ancla; sin dominio no lo da', () => {
    const dominado = foldEvents([...hasta30, resp(true, f('2026-12-09'))], ctx);
    const antes = foldEvents(
      [...hasta30, resp(true, f('2026-12-09')), resp(true, f('2026-12-20'))],
      ctx,
    );
    expect(antes.reviews[E]).toEqual({ stage: 2, due: '2027-01-19', mastered: true });
    expect(dominado.reviews[E]?.mastered).toBe(true);
    const sin = foldEvents([...hasta30, resp(true, f('2026-11-20'))], ctx);
    expect(sin.reviews[E]?.mastered).toBeFalsy();
  });

  it('un fallo pierde el dominio y vuelve a la etapa 0', () => {
    const s = foldEvents(
      [...hasta30, resp(true, f('2026-12-09')), resp(false, f('2027-01-10'))],
      ctx,
    );
    expect(s.reviews[E]?.stage).toBe(0);
    expect(s.reviews[E]?.mastered).toBeFalsy();
  });

  it('anota la retención en respuestas de etapa 1 vencidas, acierto o fallo', () => {
    const ok = foldEvents(hasta30, ctx);
    expect(ok.retention7).toEqual([true]);
    const mal = foldEvents(
      [resp(true, f('2026-11-01')), resp(true, f('2026-11-02')), resp(false, f('2026-11-09'))],
      ctx,
    );
    expect(mal.retention7).toEqual([false]);
    // Etapa 1 pero antes de vencer: no cuenta.
    const pronto = foldEvents(
      [resp(true, f('2026-11-01')), resp(true, f('2026-11-02')), resp(true, f('2026-11-04'))],
      ctx,
    );
    expect(pronto.retention7).toEqual([]);
  });

  it('guarda solo los últimos 20 resultados', () => {
    const evs = [];
    for (let i = 0; i < 25; i++) {
      const id = `u-saludos-x${i}`;
      evs.push(resp(true, f('2026-11-01'), {}, id), resp(true, f('2026-11-02'), {}, id));
      evs.push(resp(i % 2 === 0, f('2026-11-09'), {}, id));
    }
    const s = foldEvents(evs, ctx);
    expect(s.retention7).toHaveLength(20);
    expect(s.retention7[0]).toBe(false); // el ejercicio 5 (impar) es el más antiguo que queda
  });

  it('omitidos y palabras sueltas no cambian nada', () => {
    const base = foldEvents(hasta30, ctx);
    const s = foldEvents(
      [
        ...hasta30,
        resp(false, f('2026-12-20'), { skipped: true }),
        resp(true, f('2026-11-09'), {}, 'w-hi'),
      ],
      ctx,
    );
    expect(s.retention7).toEqual(base.retention7);
    expect(s.reviews).toEqual(base.reviews);
  });
});

describe('pliegue: pares mínimos (Entrena tu oído)', () => {
  it('sus respuestas no cambian errores, vidas, calendario ni dominio', () => {
    const antes = foldEvents([], ctx);
    const respuestas = [false, true, false].map((correct) =>
      evento('exercise_answered@1', { exerciseId: 'pair-berry-very', correct, mode: 'practice' }),
    );
    const despues = foldEvents(respuestas, ctx);
    expect(despues).toEqual(antes);
    expect(despues.hearts).toBe(MAX_HEARTS);
    expect(despues.errors).toEqual([]);
    expect(despues.reviews).toEqual({});
    expect(despues.words).toEqual({});
    expect(despues.weak).toEqual({});
  });
});

describe('preguntas de lectura en el pliegue', () => {
  const contestar = (
    correct: boolean,
    plan: 'free' | 'pro' = 'free',
    mode: 'practice' | 'review' | 'lesson' = 'practice',
  ) =>
    foldEvents(
      [
        evento('settings_changed@1', { plan }, '2026-10-27T09:00:00.000Z'),
        evento(
          'exercise_answered@1',
          { exerciseId: 'read-saludos-1-q1', correct, mode },
          '2026-10-27T10:00:00.000Z',
        ),
      ],
      ctx,
    );

  it('un acierto entra al calendario a +1 día sin tocar errores', () => {
    const s = contestar(true);
    expect(s.reviews['read-saludos-1-q1']).toEqual({ stage: 0, due: '2026-10-28' });
    expect(s.errors).toEqual([]);
  });

  it('en el repaso o en una lección un fallo tampoco gasta vidas ni suma errores', () => {
    for (const mode of ['review', 'lesson'] as const) {
      const s = contestar(false, 'free', mode);
      expect(s.errors).toEqual([]);
      expect(s.weak).toEqual({});
      expect(s.hearts).toBe(MAX_HEARTS);
      expect(s.reviews['read-saludos-1-q1']).toEqual({ stage: 0, due: '2026-10-28' });
    }
  });

  it('los prefijos que el pliegue trata aparte son los que el validador reserva', () => {
    expect([...RESERVED_EXERCISE_PREFIXES].sort()).toEqual(
      [
        WORD_EXERCISE_PREFIX,
        PAIR_EXERCISE_PREFIX,
        READING_EXERCISE_PREFIX,
        CLIP_EXERCISE_PREFIX,
      ].sort(),
    );
  });

  it('el prefijo del pliegue es el mismo que el de los textos de lectura', () => {
    expect(READING_EXERCISE_PREFIX).toBe(READING_ID_PREFIX);
    expect(CLIP_EXERCISE_PREFIX).toBe(CLIP_ID_PREFIX);
  });

  it('un fallo también se programa a +1 día, pero no gasta vidas ni suma errores', () => {
    const s = contestar(false);
    expect(s.reviews['read-saludos-1-q1']).toEqual({ stage: 0, due: '2026-10-28' });
    expect(s.errors).toEqual([]);
    expect(s.weak).toEqual({});
    expect(s.hearts).toBe(MAX_HEARTS);
  });
});

describe('nivel aprobado (server.level_passed@1)', () => {
  it('sin eventos del servidor no hay niveles aprobados', () => {
    expect(foldEvents([], ctx).levelsPassed).toEqual([]);
  });

  it('agrega el nivel una vez, en el orden de los niveles', () => {
    const b1 = evento('server.level_passed@1', { level: 'B1' }, '2026-10-27T10:00:00.000Z');
    const a1 = evento('server.level_passed@1', { level: 'A1' }, '2026-10-27T11:00:00.000Z');
    const otraVezA1 = evento('server.level_passed@1', { level: 'A1' }, '2026-10-27T12:00:00.000Z');
    expect(foldEvents([b1, a1, otraVezA1], ctx).levelsPassed).toEqual(['A1', 'B1']);
  });

  it('un nivel repetido no cambia el estado', () => {
    const a1 = evento('server.level_passed@1', { level: 'A1' });
    const una = foldEvents([a1], ctx);
    expect(applyEvent(una, { ...a1, id: '00000000-0000-4000-8000-0000000000c9' }, ctx)).toBe(una);
  });

  it('un nivel inválido se ignora como evento desconocido', () => {
    const valido = evento('server.level_passed@1', { level: 'A1' });
    const invalido = {
      ...valido,
      id: '00000000-0000-4000-8000-0000000000c8',
      payload: { level: 'Z9' },
    };
    expect(parseKnownEvents([invalido])).toEqual([]);
  });
});

describe('intentos del examen (server.exam_attempt@1) y simulacro (server.mock_passed@1)', () => {
  const INTENTO = '3f2b8c4e-9a1d-4e6f-8b7a-1c2d3e4f5a6b';
  const intento = (revision: number, total: number, occurredAt: string) =>
    evento(
      'server.exam_attempt@1',
      {
        attempt_id: INTENTO,
        level: 'B1',
        modo: 'examen',
        revision,
        scores: { read: total, write: null, listen: null, speak: null, total },
        passed: total >= 75,
      },
      occurredAt,
    );

  it('sin eventos del servidor no hay intentos ni simulacros', () => {
    const s = foldEvents([], ctx);
    expect(s.examAttempts).toEqual({});
    expect(s.mockPassed).toEqual([]);
  });

  it('guarda el intento por id con sus notas', () => {
    const s = foldEvents([intento(1, 80, '2026-10-27T10:00:00.000Z')], ctx);
    expect(s.examAttempts).toEqual({
      [INTENTO]: {
        level: 'B1',
        modo: 'examen',
        revision: 1,
        scores: { read: 80, write: null, listen: null, speak: null, total: 80 },
        passed: true,
      },
    });
  });

  it('de dos revisiones del mismo intento queda la más alta, aunque llegue antes', () => {
    const r1 = intento(1, 70, '2026-10-27T11:00:00.000Z');
    const r2 = intento(2, 80, '2026-10-27T10:00:00.000Z');
    for (const orden of [
      [r1, r2],
      [r2, r1],
    ]) {
      const s = foldEvents(orden, ctx);
      expect(s.examAttempts[INTENTO]?.revision).toBe(2);
      expect(s.examAttempts[INTENTO]?.passed).toBe(true);
    }
  });

  it('una revisión que no es más alta no cambia el estado', () => {
    const una = foldEvents([intento(2, 80, '2026-10-27T10:00:00.000Z')], ctx);
    expect(applyEvent(una, intento(2, 50, '2026-10-27T12:00:00.000Z'), ctx)).toBe(una);
  });

  it('simulacro aprobado: el nivel una vez, en el orden de los niveles', () => {
    const b1 = evento('server.mock_passed@1', { attempt_id: INTENTO, level: 'B1' });
    const a2 = evento('server.mock_passed@1', {
      attempt_id: '00000000-0000-4000-8000-0000000000d1',
      level: 'A2',
    });
    const s = foldEvents([b1, a2, { ...b1, id: '00000000-0000-4000-8000-0000000000d2' }], ctx);
    expect(s.mockPassed).toEqual(['A2', 'B1']);
    expect(s.levelsPassed).toEqual([]);
  });
});

describe('lección de un mundo: 80 % y unidades del paquete', () => {
  // Paquete A1 con una unidad que no está en el curso de siempre y otra después.
  const conNivel = {
    ...ctx,
    levelUnits: {
      A1: [
        { id: 'u-a1-hola', lessonIds: ['u-a1-hola-l1', 'u-a1-hola-l2'] },
        { id: 'u-a1-casa', lessonIds: ['u-a1-casa-l1'] },
      ],
    },
  };
  const deMundo = (
    lessonId: string,
    correct: number,
    at = '2026-10-27T12:00:00.000Z',
    extra: { outOfHearts?: boolean; unitId?: string } = {},
  ) =>
    sesion(
      {
        mode: 'lesson',
        level: 'A1',
        unitId: extra.unitId ?? 'u-a1-hola',
        lessonId,
        correct,
        wrong: 10 - correct,
        answered: 10,
        ...(extra.outOfHearts ? { outOfHearts: true } : {}),
      },
      at,
    );

  it('aprueba con 8 de 10: la siguiente se abre', () => {
    const s = foldEvents([deMundo('u-a1-hola-l1', 8)], conNivel);
    expect(s.lessonsDone['u-a1-hola']).toBe(1);
  });

  it('con 7 de 10 no avanza, pero da XP, gemas y racha', () => {
    const s = foldEvents([deMundo('u-a1-hola-l1', 7)], conNivel);
    const inicial = initialProgress();
    expect(s.lessonsDone['u-a1-hola'] ?? 0).toBe(0);
    expect(s.xp).toBe(70);
    expect(s.gems).toBeGreaterThan(inicial.gems);
    expect(s.streak.streak).toBe(1);
    expect(s.stats.lessons).toBe(1);
  });

  it('39 de 49 (79,6 %) no aprueba aunque redondeado dé 80 %; 40 de 50 sí', () => {
    const con = (correct: number, answered: number) =>
      foldEvents(
        [
          sesion({
            mode: 'lesson',
            level: 'A1',
            unitId: 'u-a1-hola',
            lessonId: 'u-a1-hola-l1',
            correct,
            wrong: answered - correct,
            answered,
          }),
        ],
        conNivel,
      ).lessonsDone['u-a1-hola'] ?? 0;
    expect(con(39, 49)).toBe(0);
    expect(con(40, 50)).toBe(1);
  });

  it('una lección aprobada sigue aprobada si se repite con menos de 80 %', () => {
    const s = foldEvents(
      [deMundo('u-a1-hola-l1', 9), deMundo('u-a1-hola-l1', 5, '2026-10-27T13:00:00.000Z')],
      conNivel,
    );
    expect(s.lessonsDone['u-a1-hola']).toBe(1);
  });

  it('sin vidas no avanza', () => {
    const s = foldEvents([deMundo('u-a1-hola-l1', 9, undefined, { outOfHearts: true })], conNivel);
    expect(s.lessonsDone['u-a1-hola'] ?? 0).toBe(0);
  });

  it('la unidad siguiente del paquete se abre por la anterior del mismo paquete', () => {
    const casa = (at: string) => deMundo('u-a1-casa-l1', 10, at, { unitId: 'u-a1-casa' });
    const cerrada = foldEvents([casa('2026-10-27T10:00:00.000Z')], conNivel);
    expect(cerrada.lessonsDone['u-a1-casa'] ?? 0).toBe(0);
    const abierta = foldEvents(
      [
        deMundo('u-a1-hola-l1', 10, '2026-10-27T10:00:00.000Z'),
        deMundo('u-a1-hola-l2', 8, '2026-10-27T11:00:00.000Z'),
        casa('2026-10-27T12:00:00.000Z'),
      ],
      conNivel,
    );
    expect(abierta.lessonsDone['u-a1-casa']).toBe(1);
  });

  it('con el paquete aún sin leer no avanza; al replegar con él, sí', () => {
    const eventos = [deMundo('u-a1-hola-l1', 9)];
    expect(foldEvents(eventos, ctx).lessonsDone['u-a1-hola'] ?? 0).toBe(0);
    expect(foldEvents(eventos, conNivel).lessonsDone['u-a1-hola']).toBe(1);
  });

  it('el curso de siempre avanza como hoy con 5 de 10', () => {
    const s = foldEvents(
      [
        sesion({
          mode: 'lesson',
          unitId: 'u-saludos',
          lessonId: 'u-saludos-l1',
          correct: 5,
          wrong: 5,
          answered: 10,
        }),
      ],
      conNivel,
    );
    expect(s.lessonsDone['u-saludos']).toBe(1);
  });

  it('una lección de mundo con id del curso de siempre usa la regla del 80 %', () => {
    const v1EnA1 = { ...ctx, levelUnits: { A1: ctx.units.slice(0, 1) } };
    const s = foldEvents(
      [
        sesion({
          mode: 'lesson',
          level: 'A1',
          unitId: 'u-saludos',
          lessonId: 'u-saludos-l1',
          correct: 7,
          wrong: 3,
          answered: 10,
        }),
      ],
      v1EnA1,
    );
    expect(s.lessonsDone['u-saludos'] ?? 0).toBe(0);
  });

  it('el cofre de una unidad de paquete se abre con la unidad completa', () => {
    const s = foldEvents(
      [
        deMundo('u-a1-hola-l1', 10, '2026-10-27T10:00:00.000Z'),
        deMundo('u-a1-hola-l2', 10, '2026-10-27T11:00:00.000Z'),
        evento(
          'chest_opened@1',
          { unitId: 'u-a1-hola', gems: 40, xp: 20 },
          '2026-10-27T12:00:00.000Z',
        ),
      ],
      conNivel,
    );
    expect(s.chestsOpened).toEqual(['u-a1-hola']);
  });
});

describe('repaso libre tras C2: lecciones de mundo adelantadas', () => {
  // Paquete B1 con tres unidades; nada hecho.
  const conB1 = {
    ...ctx,
    levelUnits: {
      B1: [
        { id: 'u-b1-uno', lessonIds: ['u-b1-uno-l1', 'u-b1-uno-l2', 'u-b1-uno-l3'] },
        { id: 'u-b1-dos', lessonIds: ['u-b1-dos-l1'] },
        { id: 'u-b1-tres', lessonIds: ['u-b1-tres-l1', 'u-b1-tres-l2'] },
      ],
    },
  };
  // Meta diaria alta para que el bono de la meta no mueva las gemas.
  const base = initialProgress();
  const inicial: ProgressState = {
    ...base,
    settings: { ...base.settings, dailyGoalXp: 100000 },
  };
  const c2 = (at = '2026-10-27T10:00:00.000Z') =>
    evento('server.level_passed@1', { level: 'C2' }, at);
  const c1 = evento('server.level_passed@1', { level: 'C1' }, '2026-10-27T10:00:00.000Z');
  const deB1 = (unitId: string, lessonId: string, correct: number, at: string) =>
    sesion(
      {
        mode: 'lesson',
        level: 'B1',
        unitId,
        lessonId,
        correct,
        wrong: 10 - correct,
        answered: 10,
      },
      at,
    );
  const plegar = (eventos: Parameters<typeof foldEvents>[0]) =>
    foldEvents(eventos, conB1, { initial: inicial });

  it('acepta la lección 3 de una unidad sin nada hecho como repetición, sin subir lessonsDone', () => {
    const antes = plegar([c2()]);
    const s = plegar([c2(), deB1('u-b1-uno', 'u-b1-uno-l3', 8, '2026-10-27T12:00:00.000Z')]);
    expect(s.lessonsDone['u-b1-uno'] ?? 0).toBe(0);
    expect(s.stats.lessons).toBe(1);
    expect(s.stats.total).toBe(10);
    expect(s.xp - antes.xp).toBe(40); // 8 × 10 a la mitad
    expect(s.streak.streak).toBe(1);
  });

  it('la primera lección de una unidad adelantada no la marca y no da gemas', () => {
    // Sin logros, las gemas solo pueden venir de la sesión.
    const sinLogros = { ...conB1, achievements: [] };
    const antes = foldEvents([c2()], sinLogros, { initial: inicial });
    const s = foldEvents(
      [c2(), deB1('u-b1-tres', 'u-b1-tres-l1', 10, '2026-10-27T12:00:00.000Z')],
      sinLogros,
      { initial: inicial },
    );
    expect(s.lessonsDone['u-b1-tres'] ?? 0).toBe(0);
    expect(s.xp - antes.xp).toBe(60); // (100 + 20) a la mitad
    expect(s.gems).toBe(antes.gems);
  });

  it('repetir una lección hecha con 50 % no baja lessonsDone', () => {
    const s = plegar([
      c2(),
      deB1('u-b1-uno', 'u-b1-uno-l1', 9, '2026-10-27T11:00:00.000Z'),
      deB1('u-b1-uno', 'u-b1-uno-l1', 5, '2026-10-27T12:00:00.000Z'),
    ]);
    expect(s.lessonsDone['u-b1-uno']).toBe(1);
  });

  it('en orden avanza como siempre con 80 %', () => {
    const s = plegar([c2(), deB1('u-b1-uno', 'u-b1-uno-l1', 8, '2026-10-27T12:00:00.000Z')]);
    expect(s.lessonsDone['u-b1-uno']).toBe(1);
  });

  it('una adelantada plegada antes del C2 se descarta', () => {
    const antes = deB1('u-b1-uno', 'u-b1-uno-l3', 8, '2026-10-27T09:00:00.000Z');
    const s = plegar([antes, c2()]);
    expect(s.stats.lessons).toBe(0);
    expect(s.xp).toBe(0);
  });

  it('sin C2 (C1 aprobado) la adelantada se ignora como hoy', () => {
    const s = plegar([c1, deB1('u-b1-uno', 'u-b1-uno-l3', 8, '2026-10-27T12:00:00.000Z')]);
    expect(s.stats.lessons).toBe(0);
    expect(s.xp).toBe(0);
  });

  it('el curso de siempre no se abre con C2 aprobado', () => {
    const s = plegar([
      c2(),
      sesion(
        {
          mode: 'lesson',
          unitId: 'u-comida',
          lessonId: 'u-comida-l1',
          correct: 10,
          wrong: 0,
          answered: 10,
        },
        '2026-10-27T12:00:00.000Z',
      ),
    ]);
    expect(s.stats.lessons).toBe(0);
  });
});

describe('pliegue: racha reparable con el repaso extra', () => {
  // Lunes 30 de noviembre con la gracia de 2026-W49 gastada: en el plan gratis se ve rota el miércoles 2.
  const rota: ProgressState = {
    ...initialProgress(),
    settings: { ...initialProgress().settings, plan: 'free' },
    streak: {
      streak: 12,
      best: 12,
      lastDay: '2026-11-30',
      shieldMonth: '',
      graceWeek: weekKey('2026-12-01'),
    },
  };
  const repaso = (occurredAt: string, extra: { outOfHearts?: boolean } = {}) =>
    evento(
      'session_completed@1',
      {
        mode: 'review',
        correct: 5,
        wrong: 0,
        answered: 5,
        durationSec: 60,
        outOfHearts: extra.outOfHearts ?? false,
        streakRepair: true,
      },
      occurredAt,
    );
  const otraLeccion = (occurredAt: string) =>
    evento(
      'session_completed@1',
      { mode: 'review', correct: 5, wrong: 0, answered: 5, durationSec: 60, outOfHearts: false },
      occurredAt,
    );

  it('dentro de 48 h recupera la racha rellenando el hueco', () => {
    const ese = foldEvents([repaso('2026-12-02T10:00:00.000Z')], ctx, { initial: rota });
    expect(ese.streak).toMatchObject({ streak: 13, repairWeek: '2026-W49' });
    const siguiente = foldEvents([repaso('2026-12-03T10:00:00.000Z')], ctx, { initial: rota });
    expect(siguiente.streak.streak).toBe(14);
  });

  it('también si antes se hizo otra lección', () => {
    const s = foldEvents(
      [otraLeccion('2026-12-02T09:00:00.000Z'), repaso('2026-12-03T10:00:00.000Z')],
      ctx,
      { initial: rota },
    );
    expect(s.streak.streak).toBe(14);
    expect(s.streak.lost).toBeUndefined();
  });

  it('fuera de plazo no repara: cuenta como actividad normal', () => {
    const s = foldEvents([repaso('2026-12-04T10:00:00.000Z')], ctx, { initial: rota });
    expect(s.streak.streak).toBe(1);
    expect(s.streak.repairWeek).toBeUndefined();
  });

  it('no repara dos veces por roturas de la misma semana (la del día en que se rompió)', () => {
    const s = foldEvents(
      [repaso('2026-12-02T10:00:00.000Z'), repaso('2026-12-04T10:00:00.000Z')],
      ctx,
      { initial: rota },
    );
    expect(s.streak.streak).toBe(1);
  });

  it('sin la marca, o sin terminar por quedarse sin vidas, no repara', () => {
    const sinMarca = foldEvents([otraLeccion('2026-12-02T10:00:00.000Z')], ctx, { initial: rota });
    expect(sinMarca.streak.streak).toBe(1);
    const sinVidas = foldEvents([repaso('2026-12-02T10:00:00.000Z', { outOfHearts: true })], ctx, {
      initial: rota,
    });
    expect(sinVidas.streak.streak).toBe(1);
  });
});

describe('preguntas de clips', () => {
  const ID = 'clip-u-saludos-c1-q1';
  const responder = (...pasos: Array<[boolean, 'practice' | 'review']>) =>
    foldEvents(
      [
        evento('settings_changed@1', { plan: 'free' }, '2026-10-27T09:00:00.000Z'),
        ...pasos.map(([correct, mode], i) =>
          evento(
            'exercise_answered@1',
            { exerciseId: ID, correct, mode },
            `2026-10-27T10:0${i}:00.000Z`,
          ),
        ),
      ],
      ctx,
    );

  it('un fallo queda pendiente y vence mañana, sin gastar vidas en ningún modo', () => {
    for (const mode of ['practice', 'review'] as const) {
      const s = responder([false, mode]);
      expect(s.settings.plan).toBe('free');
      expect(s.errors).toEqual([ID]);
      expect(s.hearts).toBe(MAX_HEARTS);
      expect(s.reviews[ID]).toEqual({ stage: 0, due: '2026-10-28' });
      expect(s.xpByDay).toEqual({});
    }
  });

  it('solo sale de errores al acertarla en un repaso, no al repetir las preguntas', () => {
    expect(responder([false, 'practice'], [true, 'practice']).errors).toEqual([ID]);
    expect(responder([false, 'practice'], [true, 'review']).errors).toEqual([]);
  });
});
