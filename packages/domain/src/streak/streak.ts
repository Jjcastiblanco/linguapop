import { addDays, daysBetween, monthKey, weekKey, type DayKey } from './day';

export type StreakPlan = 'free' | 'pro';

export type StreakState = {
  streak: number;
  best: number;
  /** Último día con actividad; cadena vacía si nunca hubo. */
  lastDay: DayKey;
  /** Mes (`AAAA-MM`) en que se usó el protector; cadena vacía si nunca. */
  shieldMonth: string;
  /** Semana ISO (`AAAA-Www`) del último día de gracia usado; cadena vacía si nunca. */
  graceWeek?: string;
  /**
   * Semana ISO (`AAAA-Www`) del día en que se rompió la última racha reparada; cadena vacía o
   * ausente si nunca. Una reparación por semana, la del día de la rotura.
   */
  repairWeek?: string;
  /**
   * Racha perdida al reiniciar a 1 y el día en que se vio rota: se guarda para poder repararla en
   * las 48 h siguientes aunque entretanto se haga otra lección.
   */
  lost?: { streak: number; brokenDay: DayKey };
};

export const INITIAL_STREAK: StreakState = { streak: 0, best: 0, lastDay: '', shieldMonth: '' };

/**
 * El día de gracia semanal (todos los planes): faltar un solo día no rompe la racha si en la semana
 * de ese día no se usó ya la gracia. Es una pausa amable, no un premio: se renueva sola cada semana.
 */
function graceAvailable(state: StreakState): boolean {
  const week = weekKey(addDays(state.lastDay, 1));
  return week !== '' && (state.graceWeek ?? '') !== week;
}

/** El protector mensual existe solo en el plan PRO y se usa una vez por mes. */
function shieldAvailable(state: StreakState, today: DayKey, plan: StreakPlan): boolean {
  return plan === 'pro' && state.shieldMonth !== monthKey(today);
}

/**
 * Día en que la racha de `state` se ve rota (`visibleStreak` da 0): dos días después del último con
 * actividad, o tres si la gracia o el protector la salvaban ese segundo día.
 */
function brokenDayOf(state: StreakState, plan: StreakPlan): DayKey {
  const second = addDays(state.lastDay, 2);
  return graceAvailable(state) || shieldAvailable(state, second, plan)
    ? addDays(state.lastDay, 3)
    : second;
}

/** Días para reparar una racha rota: el de la rotura y el siguiente (48 h desde su inicio). */
const REPAIR_DAYS = 2;

/** ¿Se puede reparar una racha rota en `brokenDay` hoy? Dentro de plazo y sin reparar en esa semana. */
function repairable(state: StreakState, brokenDay: DayKey, today: DayKey): boolean {
  const since = daysBetween(brokenDay, today);
  return (
    since !== null &&
    since >= 0 &&
    since < REPAIR_DAYS &&
    (state.repairWeek ?? '') !== weekKey(brokenDay)
  );
}

export type BrokenStreak = {
  /** Racha perdida (la que dice la hoja, no la que se ve). */
  lost: number;
  /** Día en que la racha se vio rota. */
  brokenDay: DayKey;
  /** Primer día en que ya no se puede reparar (el plazo vence al empezar este día). */
  deadline: DayKey;
};

/**
 * Racha rota que todavía se puede reparar hoy, o nulo. Sale de la racha perdida guardada al
 * reiniciar o, si aún no hubo actividad desde la rotura, de la racha actual.
 */
export function brokenStreak(
  state: StreakState,
  today: DayKey,
  plan: StreakPlan,
): BrokenStreak | null {
  const found = (lost: number, brokenDay: DayKey): BrokenStreak => ({
    lost,
    brokenDay,
    deadline: addDays(brokenDay, REPAIR_DAYS),
  });
  if (state.lost && state.lost.streak > 0 && repairable(state, state.lost.brokenDay, today)) {
    return found(state.lost.streak, state.lost.brokenDay);
  }
  if (state.lastDay && state.streak > 0 && visibleStreak(state, today, plan) === 0) {
    const brokenDay = brokenDayOf(state, plan);
    if (repairable(state, brokenDay, today)) return found(state.streak, brokenDay);
  }
  return null;
}

/**
 * Repara la racha rota con el repaso extra hecho `today`: la racha perdida más los días desde la
 * rotura, contando hoy, así el hueco queda relleno. Sin racha reparable, el estado no cambia.
 */
export function repairStreak(state: StreakState, today: DayKey, plan: StreakPlan): StreakState {
  const broken = brokenStreak(state, today, plan);
  if (!broken) return state;
  const streak = broken.lost + (daysBetween(broken.brokenDay, today) ?? 0) + 1;
  const next: StreakState = {
    ...state,
    streak,
    best: Math.max(state.best, streak),
    lastDay: today,
    repairWeek: weekKey(broken.brokenDay),
  };
  delete next.lost;
  return next;
}

/** Racha que se muestra hoy: se pierde si pasó más de un día sin actividad (salvo protector). */
export function visibleStreak(state: StreakState, today: DayKey, plan: StreakPlan): number {
  if (!state.lastDay) return 0;
  const gap = daysBetween(state.lastDay, today);
  if (gap === null) return 0;
  if (gap <= 1) return state.streak;
  if (gap === 2 && (graceAvailable(state) || shieldAvailable(state, today, plan))) {
    return state.streak;
  }
  return 0;
}

/**
 * Registra actividad en `today`: suma, mantiene (con el día de gracia semanal o, en PRO, el
 * protector mensual) o reinicia la racha. Con un solo día perdido se gasta primero la gracia.
 */
export function registerActivity(
  state: StreakState,
  today: DayKey,
  plan: StreakPlan,
): { state: StreakState; shieldUsed: boolean } {
  if (state.lastDay === today) return { state, shieldUsed: false };
  let { streak, shieldMonth } = state;
  let graceWeek = state.graceWeek ?? '';
  let shieldUsed = false;
  // La racha perdida solo se guarda mientras se pueda reparar.
  let lost =
    state.lost && (daysBetween(state.lost.brokenDay, today) ?? REPAIR_DAYS) < REPAIR_DAYS
      ? state.lost
      : undefined;
  const gap = state.lastDay ? daysBetween(state.lastDay, today) : null;
  // El día retrocedió (zona horaria al oeste o reloj atrasado): la racha y el último día no cambian.
  if (gap !== null && gap < 0) return { state, shieldUsed: false };
  if (!state.lastDay || gap === null) {
    streak = 1;
  } else if (gap === 1) {
    streak += 1;
  } else if (gap === 2 && graceAvailable(state)) {
    graceWeek = weekKey(addDays(state.lastDay, 1));
    streak += 1;
  } else if (gap === 2 && shieldAvailable(state, today, plan)) {
    shieldMonth = monthKey(today);
    streak += 1;
    shieldUsed = true;
  } else {
    const brokenDay = brokenDayOf(state, plan);
    const since = daysBetween(brokenDay, today) ?? REPAIR_DAYS;
    // Solo se guarda si todavía se puede reparar (al volver tarde se descarta).
    lost =
      state.streak > 0 && since < REPAIR_DAYS ? { streak: state.streak, brokenDay } : undefined;
    streak = 1;
  }
  return {
    state: {
      streak,
      best: Math.max(state.best, streak),
      lastDay: today,
      shieldMonth,
      ...(graceWeek ? { graceWeek } : {}),
      ...(state.repairWeek ? { repairWeek: state.repairWeek } : {}),
      ...(lost ? { lost } : {}),
    },
    shieldUsed,
  };
}
