import { LEVELS, type Achievement, type Level } from '@linguapop/content';
import { ProgressEventSchema, type ProgressEvent } from '../events';
import { canPlayLesson } from '../practice/unlock';
import {
  ACHIEVEMENT_GEM_BONUS,
  dailyGoalBonus,
  passesLesson,
  scoreCall,
  scoreSession,
} from '../scoring';
import {
  addDays,
  brokenStreak,
  dayKey,
  monthKey,
  registerActivity,
  repairStreak,
  type DayKey,
} from '../streak';
import {
  MAX_HEARTS,
  MAX_PENDING_ERRORS,
  PRICES,
  RETENTION7_WINDOW,
  REVIEW_INTERVALS,
  PAIR_EXERCISE_PREFIX,
  READING_EXERCISE_PREFIX,
  MAX_SUMMARY_MISTAKES,
  WORD_EXERCISE_PREFIX,
  initialProgress,
  keepsHearts,
  type ProgressState,
  type ReviewSlot,
} from './state';
import { freeReview } from './levels';

/** Estructura de unidades que mira el pliegue: el id y las lecciones en orden. */
export type ProgressUnits = ReadonlyArray<{ id: string; lessonIds: readonly string[] }>;

/** Lo que el pliegue necesita saber del contenido: la estructura de las unidades y los logros. */
export type ProgressContext = {
  /** Unidades del curso de siempre (v1). */
  units: ProgressUnits;
  achievements: readonly Achievement[];
  /**
   * Unidades del paquete de cada nivel ya leído (currículo nuevo). Una lección jugada desde un mundo
   * (`session_completed@1` con `level`) se busca aquí y no en `units`.
   */
  levelUnits?: Partial<Record<Level, ProgressUnits>>;
};

const eventDay = (state: ProgressState, event: ProgressEvent): DayKey =>
  dayKey(Date.parse(event.occurredAt), state.settings.timeZone);

/** Al empezar un día nuevo las vidas se recargan. */
function refreshHearts(state: ProgressState, day: DayKey): ProgressState {
  return state.heartsDay === day ? state : { ...state, hearts: MAX_HEARTS, heartsDay: day };
}

/** Suma XP al día y paga el bono de gemas si cruza la meta diaria. */
function addXp(state: ProgressState, day: DayKey, amount: number): ProgressState {
  const before = state.xpByDay[day] ?? 0;
  return {
    ...state,
    xp: state.xp + amount,
    gems: state.gems + dailyGoalBonus(before, amount, state.settings.dailyGoalXp),
    xpByDay: { ...state.xpByDay, [day]: before + amount },
  };
}

function unitsCompleted(state: ProgressState, ctx: ProgressContext): number {
  return ctx.units.filter((u) => (state.lessonsDone[u.id] ?? 0) >= u.lessonIds.length).length;
}

function statValue(
  stat: Achievement['condition']['stat'],
  state: ProgressState,
  ctx: ProgressContext,
  day: DayKey,
): number {
  switch (stat) {
    case 'lessons':
      return state.stats.lessons;
    case 'streak':
      return state.streak.streak;
    case 'xp':
      return state.xp;
    case 'perfectLessons':
      return state.stats.perfect;
    case 'unitsCompleted':
      return unitsCompleted(state, ctx);
    case 'calls':
      return state.stats.calls;
    case 'correctAnswers':
      return state.stats.correct;
    case 'gems':
      return state.gems;
    case 'dailyGoalReached':
      return (state.xpByDay[day] ?? 0) >= state.settings.dailyGoalXp ? 1 : 0;
    case 'timedBest':
      return state.stats.timedBest;
  }
}

/** Desbloquea los logros cumplidos, en orden; cada uno paga su bono, que puede desbloquear el siguiente. */
function unlockAchievements(
  state: ProgressState,
  ctx: ProgressContext,
  day: DayKey,
  at: string,
): ProgressState {
  let next = state;
  for (const a of ctx.achievements) {
    if (next.achievements[a.id]) continue;
    if (statValue(a.condition.stat, next, ctx, day) >= a.condition.atLeast) {
      next = {
        ...next,
        gems: next.gems + ACHIEVEMENT_GEM_BONUS,
        achievements: { ...next.achievements, [a.id]: at },
      };
    }
  }
  return next;
}

function addError(state: ProgressState, exerciseId: string): ProgressState {
  if (exerciseId.startsWith(WORD_EXERCISE_PREFIX)) {
    const word = exerciseId.slice(WORD_EXERCISE_PREFIX.length);
    return { ...state, words: { ...state.words, [word]: (state.words[word] ?? 0) + 1 } };
  }
  let errors = state.errors.includes(exerciseId) ? state.errors : [...state.errors, exerciseId];
  if (errors.length > MAX_PENDING_ERRORS) errors = errors.slice(errors.length - MAX_PENDING_ERRORS);
  return {
    ...state,
    errors,
    weak: { ...state.weak, [exerciseId]: (state.weak[exerciseId] ?? 0) + 1 },
  };
}

function removeError(state: ProgressState, exerciseId: string): ProgressState {
  if (exerciseId.startsWith(WORD_EXERCISE_PREFIX)) {
    const { [exerciseId.slice(WORD_EXERCISE_PREFIX.length)]: _quitada, ...words } = state.words;
    return { ...state, words };
  }
  return { ...state, errors: state.errors.filter((e) => e !== exerciseId) };
}

/** Calendario de repaso: acierto vencido sube de etapa, uno anticipado re-ancla; un fallo vuelve a +1. */
function scheduleReview(
  state: ProgressState,
  exerciseId: string,
  correct: boolean,
  day: DayKey,
): ProgressState {
  if (exerciseId.startsWith(WORD_EXERCISE_PREFIX)) return state;
  const prev = state.reviews[exerciseId];
  let stage: 0 | 1 | 2 = 0;
  let mastered = false;
  let retention7 = state.retention7;
  if (prev) {
    const overdue = day >= prev.due; // las claves YYYY-MM-DD se ordenan como texto
    if (prev.stage === 1 && overdue) {
      retention7 = [...retention7, correct].slice(-RETENTION7_WINDOW);
    }
    if (correct) {
      stage = overdue && prev.stage < 2 ? ((prev.stage + 1) as 1 | 2) : prev.stage;
      mastered = prev.stage === 2 && (overdue || prev.mastered === true);
    }
  }
  const slot: ReviewSlot = { stage, due: addDays(day, REVIEW_INTERVALS[stage]) };
  if (mastered) slot.mastered = true;
  return { ...state, retention7, reviews: { ...state.reviews, [exerciseId]: slot } };
}

/**
 * Habla escrita: un acierto escribiendo la frase la marca (no cuenta como aprendida en habla); un
 * acierto sin `typed` (en voz alta, o un evento viejo) la quita. Un fallo no cambia la marca.
 */
function markSpeakTyped(
  state: ProgressState,
  exerciseId: string,
  correct: boolean,
  typed: boolean,
): ProgressState {
  if (!correct || exerciseId.startsWith(WORD_EXERCISE_PREFIX)) return state;
  const has = state.speakTyped.includes(exerciseId);
  if (typed) return has ? state : { ...state, speakTyped: [...state.speakTyped, exerciseId] };
  return has ? { ...state, speakTyped: state.speakTyped.filter((id) => id !== exerciseId) } : state;
}

type Of<T extends ProgressEvent['type']> = Extract<ProgressEvent, { type: T }>;

function onExerciseAnswered(
  state: ProgressState,
  e: Of<'exercise_answered@1'>,
  day: DayKey,
): ProgressState {
  // «Entrena tu oído» no es del curso: sus respuestas no tocan errores, vidas, calendario ni dominio.
  if (e.payload.exerciseId.startsWith(PAIR_EXERCISE_PREFIX)) return state;
  const s = refreshHearts(state, day);
  const { exerciseId, correct, mode, skipped, typed } = e.payload;
  if (skipped) return s;
  const scheduled = markSpeakTyped(
    scheduleReview(s, exerciseId, correct, day),
    exerciseId,
    correct,
    typed === true,
  );
  // Una pregunta de lectura fallada vuelve a +1 día en el calendario, sin errores ni vidas: el
  // repaso de errores no tiene el texto delante.
  if (exerciseId.startsWith(READING_EXERCISE_PREFIX)) return scheduled;
  if (correct) return mode === 'review' ? removeError(scheduled, exerciseId) : scheduled;
  const failed = addError(scheduled, exerciseId);
  // Una pregunta de un clip o un error de un resumen queda pendiente, pero no gasta vidas.
  if (keepsHearts(exerciseId)) return failed;
  const losesHeart = failed.settings.plan === 'free' && mode !== 'timed';
  return losesHeart ? { ...failed, hearts: Math.max(0, failed.hearts - 1) } : failed;
}

const without = <T>(record: Record<string, T>, id: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));

/** Un error de un resumen sin corregir queda pendiente y vence mañana; no toca XP, vidas ni racha. */
function onSummaryMistake(
  state: ProgressState,
  e: Of<'summary_mistake@1'>,
  day: DayKey,
): ProgressState {
  const { exerciseId, wrong, correct } = e.payload;
  if (state.summaryMistakes[exerciseId]) return state;
  let s = state;
  const [oldest, ...rest] = Object.keys(state.summaryMistakes);
  if (oldest !== undefined && rest.length + 1 >= MAX_SUMMARY_MISTAKES) {
    s = {
      ...s,
      summaryMistakes: without(s.summaryMistakes, oldest),
      reviews: without(s.reviews, oldest),
      weak: without(s.weak, oldest),
      errors: s.errors.filter((id) => id !== oldest),
    };
  }
  s = { ...s, summaryMistakes: { ...s.summaryMistakes, [exerciseId]: { wrong, correct } } };
  return addError(scheduleReview(s, exerciseId, false, day), exerciseId);
}

function onSessionCompleted(
  state: ProgressState,
  e: Of<'session_completed@1'>,
  ctx: ProgressContext,
  day: DayKey,
): ProgressState {
  const p = e.payload;
  // Una lección de un mundo usa las unidades del paquete de su nivel; si aún no se leyó, no avanza
  // nada y se vuelve a plegar al leerlo.
  const units = p.level ? (ctx.levelUnits?.[p.level] ?? []) : ctx.units;
  const unit = units.find((u) => u.id === p.unitId);
  const lessonIndex = unit && p.lessonId ? unit.lessonIds.indexOf(p.lessonId) : -1;
  const done = unit ? (state.lessonsDone[unit.id] ?? 0) : 0;
  // Una lección adelantada (o de una unidad cerrada) no se puede jugar: el evento no cambia nada.
  // En repaso libre (C2 aprobado) una lección de mundo adelantada sí cuenta, como repetición.
  let ahead = false;
  if (p.mode === 'lesson' && unit && lessonIndex >= 0) {
    const unitIndex = units.indexOf(unit);
    const before = units[unitIndex - 1];
    const unitOpen = !before || (state.lessonsDone[before.id] ?? 0) >= before.lessonIds.length;
    ahead = !canPlayLesson(lessonIndex, done, unitOpen);
    const open = Boolean(p.level) && freeReview(state);
    if (!canPlayLesson(lessonIndex, done, unitOpen, { open })) return state;
  }
  const score = scoreSession({
    mode: p.mode,
    correct: p.correct,
    wrong: p.wrong,
    answered: p.answered,
    outOfHearts: p.outOfHearts,
    isReplay: p.mode === 'lesson' && lessonIndex >= 0 && (lessonIndex < done || ahead),
  });

  let s = refreshHearts(state, day);
  const stats = {
    ...s.stats,
    correct: s.stats.correct + p.correct,
    total: s.stats.total + p.answered,
    seconds: s.stats.seconds + p.durationSec,
  };
  const lessonsDone = { ...s.lessonsDone };

  if (!p.outOfHearts) {
    if (p.mode === 'lesson') {
      stats.lessons += 1;
      if (score.perfect) stats.perfect += 1;
      // En un mundo, la lección se aprueba (y abre la siguiente) solo con el 80 % exacto;
      // una ya aprobada sigue aprobada aunque se repita con menos.
      const passed = !p.level || passesLesson(p.correct, p.answered);
      // Una adelantada en repaso libre no abre ni marca nada: la unidad solo se completa en orden.
      if (unit && !ahead && lessonIndex === done && passed) lessonsDone[unit.id] = done + 1;
    } else if (p.mode === 'review' || p.mode === 'practice') {
      stats.lessons += 1;
    } else if (p.mode === 'timed') {
      stats.timedBest = Math.max(stats.timedBest, p.correct);
    } else if (p.mode === 'test' && score.passed && unit) {
      const upTo = ctx.units.findIndex((u) => u.id === unit.id);
      ctx.units.slice(0, upTo + 1).forEach((u) => (lessonsDone[u.id] = u.lessonIds.length));
    }
  }

  s = { ...s, stats, lessonsDone, gems: s.gems + score.gems };
  s = addXp(s, day, score.xp);
  // El repaso extra completo repara la racha rota si sigue en plazo; si no, cuenta como actividad.
  const plan = s.settings.plan;
  const repairs = p.streakRepair === true && !p.outOfHearts && brokenStreak(s.streak, day, plan);
  s = {
    ...s,
    streak: repairs
      ? repairStreak(s.streak, day, plan)
      : registerActivity(s.streak, day, plan).state,
  };
  return unlockAchievements(s, ctx, day, e.occurredAt);
}

function onChestOpened(
  state: ProgressState,
  e: Of<'chest_opened@1'>,
  ctx: ProgressContext,
  day: DayKey,
): ProgressState {
  const { unitId, gems, xp } = e.payload;
  // La unidad puede ser del curso de siempre o del paquete de un nivel (el cofre se abre en el mundo).
  const candidates = [ctx.units, ...Object.values(ctx.levelUnits ?? {})].flatMap((us) =>
    (us ?? []).filter((u) => u.id === unitId),
  );
  const complete = candidates.some((u) => (state.lessonsDone[unitId] ?? 0) >= u.lessonIds.length);
  if (!complete || state.chestsOpened.includes(unitId)) return state; // solo se abre una vez y con la unidad completa
  let s = refreshHearts(state, day);
  s = addXp({ ...s, gems: s.gems + gems, chestsOpened: [...s.chestsOpened, unitId] }, day, xp);
  return unlockAchievements(s, ctx, day, e.occurredAt);
}

function onCallCompleted(
  state: ProgressState,
  e: Of<'call_completed@1'>,
  ctx: ProgressContext,
  day: DayKey,
): ProgressState {
  const p = e.payload;
  const score = scoreCall(p);
  let s = refreshHearts(state, day);
  const words = { ...s.words };
  for (const w of p.weakWords) words[w] = (words[w] ?? 0) + 1;
  s = {
    ...s,
    words,
    stats: {
      ...s.stats,
      calls: s.stats.calls + (score.counted ? 1 : 0),
      callSeconds: s.stats.callSeconds + p.durationSec,
    },
  };
  s = addXp(s, day, score.xp);
  // Una llamada que no cuenta (colgar al instante, sin intentos) no es práctica y no extiende la racha.
  if (score.counted) s = { ...s, streak: registerActivity(s.streak, day, s.settings.plan).state };
  return unlockAchievements(s, ctx, day, e.occurredAt);
}

function onSettingsChanged(state: ProgressState, e: Of<'settings_changed@1'>): ProgressState {
  const p = e.payload;
  const settings = {
    dailyGoalXp: p.dailyGoalXp ?? state.settings.dailyGoalXp,
    plan: p.plan ?? state.settings.plan,
    timeZone: p.timeZone ?? state.settings.timeZone,
    displayName: p.displayName ?? state.settings.displayName,
  };
  const immersion = p.immersion ?? state.settings.immersion;
  return {
    ...state,
    settings: immersion === undefined ? settings : { ...settings, immersion },
  };
}

/** Una compra inválida (precio distinto, sin gemas o sin necesidad) no cambia nada. */
function onPurchase(state: ProgressState, e: Of<'purchase@1'>, day: DayKey): ProgressState {
  const { item, costGems } = e.payload;
  const s = refreshHearts(state, day);
  if (costGems !== PRICES[item] || s.gems < costGems) return s;
  if (item === 'hearts') {
    return s.hearts >= MAX_HEARTS ? s : { ...s, gems: s.gems - costGems, hearts: MAX_HEARTS };
  }
  // El protector de racha solo se repone si ya se usó este mes.
  if (s.streak.shieldMonth !== monthKey(day)) return s;
  return { ...s, gems: s.gems - costGems, streak: { ...s.streak, shieldMonth: '' } };
}

/**
 * Suma el progreso heredado al actual (AD-15). Es aditivo para que el orden de llegada no importe:
 * XP, gemas y estadísticas se suman, lo completado se une y la racha toma la más reciente. No
 * paga bonos: las gemas heredadas ya los incluyen.
 */
function onLegacyImported(state: ProgressState, e: Of<'legacy_imported@1'>): ProgressState {
  const p = e.payload;
  const sum = (a: Record<string, number>, b: Record<string, number>) => {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v;
    return out;
  };
  const lessonsDone = { ...state.lessonsDone };
  for (const [unit, n] of Object.entries(p.lessonsDone)) {
    lessonsDone[unit] = Math.max(lessonsDone[unit] ?? 0, n);
  }
  const mine = state.streak;
  const theirs = p.streak;
  // La gracia gastada de esta semana no se olvida al importar: se queda la local (el progreso heredado no la conoce).
  // Tampoco la reparación de racha gastada: sigue siendo una por semana.
  const graceWeek = mine.graceWeek ?? '';
  const repairWeek = mine.repairWeek ?? '';
  const streak = {
    ...(theirs.lastDay > mine.lastDay ? theirs : mine),
    best: Math.max(theirs.best, mine.best),
    ...(graceWeek ? { graceWeek } : {}),
    ...(repairWeek ? { repairWeek } : {}),
  };
  const start = initialProgress();
  return {
    ...state,
    xp: state.xp + p.xp,
    gems: Math.max(0, state.gems + p.gems - start.gems),
    lessonsDone,
    chestsOpened: [...new Set([...state.chestsOpened, ...p.chestsOpened])],
    stats: {
      lessons: state.stats.lessons + p.stats.lessons,
      correct: state.stats.correct + p.stats.correct,
      total: state.stats.total + p.stats.total,
      perfect: state.stats.perfect + p.stats.perfect,
      timedBest: Math.max(state.stats.timedBest, p.stats.timedBest),
      calls: state.stats.calls + p.stats.calls,
      seconds: state.stats.seconds + p.stats.seconds,
      callSeconds: state.stats.callSeconds + p.stats.callSeconds,
    },
    streak,
    xpByDay: sum(state.xpByDay, p.xpByDay),
    words: sum(state.words, p.words),
    achievements: { ...p.achievements, ...state.achievements },
    settings: {
      ...state.settings,
      displayName:
        state.settings.displayName === start.settings.displayName && p.displayName
          ? p.displayName
          : state.settings.displayName,
      dailyGoalXp:
        state.settings.dailyGoalXp === start.settings.dailyGoalXp && p.dailyGoalXp
          ? p.dailyGoalXp
          : state.settings.dailyGoalXp,
    },
  };
}

/** Nivel aprobado por el servidor: se agrega una vez; los niveles quedan en el orden de `LEVELS`. */
function onLevelPassed(state: ProgressState, e: Of<'server.level_passed@1'>): ProgressState {
  if (state.levelsPassed.includes(e.payload.level)) return state;
  return {
    ...state,
    levelsPassed: LEVELS.filter((l) => l === e.payload.level || state.levelsPassed.includes(l)),
  };
}

/**
 * Intento calificado: se guarda por id con su revisión más alta. Una revisión menor o igual que la guardada no
 * cambia nada, aunque llegue con fecha posterior.
 */
function onExamAttempt(state: ProgressState, e: Of<'server.exam_attempt@1'>): ProgressState {
  const { attempt_id, level, modo, revision, scores, passed } = e.payload;
  const saved = state.examAttempts[attempt_id];
  if (saved && saved.revision >= revision) return state;
  return {
    ...state,
    examAttempts: {
      ...state.examAttempts,
      [attempt_id]: { level, modo, revision, scores: { ...scores }, passed },
    },
  };
}

/** Simulacro aprobado: el nivel se agrega una vez, en el orden de `LEVELS`. */
function onMockPassed(state: ProgressState, e: Of<'server.mock_passed@1'>): ProgressState {
  if (state.mockPassed.includes(e.payload.level)) return state;
  return {
    ...state,
    mockPassed: LEVELS.filter((l) => l === e.payload.level || state.mockPassed.includes(l)),
  };
}

/** Aplica un evento al estado. Pura: no modifica el estado recibido ni revisa ids repetidos. */
export function applyEvent(
  state: ProgressState,
  event: ProgressEvent,
  ctx: ProgressContext,
): ProgressState {
  const day = eventDay(state, event);
  switch (event.type) {
    case 'exercise_answered@1':
      return onExerciseAnswered(state, event, day);
    case 'session_completed@1':
      return onSessionCompleted(state, event, ctx, day);
    case 'chest_opened@1':
      return onChestOpened(state, event, ctx, day);
    case 'call_completed@1':
      return onCallCompleted(state, event, ctx, day);
    case 'summary_mistake@1':
      return onSummaryMistake(state, event, day);
    case 'settings_changed@1':
      return onSettingsChanged(state, event);
    case 'purchase@1':
      return onPurchase(state, event, day);
    case 'legacy_imported@1':
      return onLegacyImported(state, event);
    case 'server.level_passed@1':
      return onLevelPassed(state, event);
    case 'server.exam_attempt@1':
      return onExamAttempt(state, event);
    case 'server.mock_passed@1':
      return onMockPassed(state, event);
  }
}

export type FoldOptions = {
  /** Estado desde el que se empieza; por defecto, el inicial. */
  initial?: ProgressState;
  /** Eventos que el servidor rechazó (AD-7): no cuentan. */
  rejectedIds?: ReadonlySet<string>;
};

/**
 * Reconstruye el estado plegando eventos. Es idempotente (un id repetido cuenta una vez)
 * y no depende del orden de llegada: ordena por fecha y desempata por id.
 */
export function foldEvents(
  events: readonly ProgressEvent[],
  ctx: ProgressContext,
  options: FoldOptions = {},
): ProgressState {
  const seen = new Set<string>();
  const unique = events.filter((e) => {
    if (seen.has(e.id) || options.rejectedIds?.has(e.id)) return false;
    seen.add(e.id);
    return true;
  });
  unique.sort(
    (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || (a.id < b.id ? -1 : 1),
  );
  return unique.reduce((s, e) => applyEvent(s, e, ctx), options.initial ?? initialProgress());
}

/** Conserva solo los eventos que este cliente conoce; ignora tipos o versiones desconocidos. */
export function parseKnownEvents(raw: readonly unknown[]): ProgressEvent[] {
  const known: ProgressEvent[] = [];
  for (const item of raw) {
    const parsed = ProgressEventSchema.safeParse(item);
    if (parsed.success) known.push(parsed.data);
  }
  return known;
}
