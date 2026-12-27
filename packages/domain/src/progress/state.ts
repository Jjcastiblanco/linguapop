import type { Level } from '@linguapop/content';
import { INITIAL_STREAK, type DayKey, type StreakPlan, type StreakState } from '../streak';
import type { ExamScores } from '../ports/exam-remote';

/** Prefijo de los ids de ejercicios de palabra suelta (repaso de palabras a mejorar). */
export const WORD_EXERCISE_PREFIX = 'w-';
/** Prefijo de los ids de pares mínimos («Entrena tu oído»): el pliegue los ignora. */
export const PAIR_EXERCISE_PREFIX = 'pair-';
/** Prefijo de los ids de las preguntas de «Lectura corta»: cuentan para el calendario y el dominio, no para errores ni vidas. */
export const READING_EXERCISE_PREFIX = 'read-';
/** Prefijo de los ids de las preguntas de clips: lo fallado va a errores, pero nunca gasta vidas. */
export const CLIP_EXERCISE_PREFIX = 'clip-';
/** Prefijo de los errores de un resumen: cada uno es un ejercicio de escribir bien el trozo; nunca gastan vidas. */
export const SUMMARY_EXERCISE_PREFIX = 'sum-';
/** Cuántos errores de resúmenes se guardan para el repaso; al pasar sale el más viejo. */
export const MAX_SUMMARY_MISTAKES = 50;
/** ¿Fallar este ejercicio nunca gasta vidas? Las preguntas de clips y los errores de resúmenes. */
export const keepsHearts = (exerciseId: string): boolean =>
  exerciseId.startsWith(CLIP_EXERCISE_PREFIX) || exerciseId.startsWith(SUMMARY_EXERCISE_PREFIX);
/** Vidas del plan gratis. */
export const MAX_HEARTS = 5;
/** Meta diaria de XP por defecto. */
export const DEFAULT_DAILY_GOAL_XP = 50;
/** Máximo de errores pendientes de repaso. */
export const MAX_PENDING_ERRORS = 200;
/** Días hasta el siguiente repaso según la etapa del calendario (+1, +7, +30). */
export const REVIEW_INTERVALS = [1, 7, 30] as const;
/** Cuántos resultados de repasos a +7 días se guardan. */
export const RETENTION7_WINDOW = 20;
/** Mínimo de resultados a +7 días para mostrar el porcentaje de retención. */
export const RETENTION7_MIN = 5;
/** Precios de la tienda de gemas. */
export const PRICES = { hearts: 30, streak_shield: 60 } as const;

/** Etapa del calendario de repaso de un ejercicio y el día en que vence. */
export type ReviewSlot = {
  stage: 0 | 1 | 2;
  due: DayKey;
  /** Acertado cuando ya tocaba el repaso de +30 días; solo se guarda cuando es verdadero. */
  mastered?: boolean;
};

export type ProgressStats = {
  lessons: number;
  correct: number;
  total: number;
  perfect: number;
  timedBest: number;
  calls: number;
  seconds: number;
  callSeconds: number;
};

export type ProgressSettings = {
  dailyGoalXp: number;
  plan: StreakPlan;
  timeZone: string;
  displayName: string;
  /** Modo inmersión (interfaz en inglés); ausente es lo mismo que desactivado. */
  immersion?: boolean;
};

/** Todo el estado del estudiante; siempre se reconstruye plegando eventos (AD-6). */
export type ProgressState = {
  xp: number;
  gems: number;
  /** Vidas actuales; solo cuentan en el plan gratis. */
  hearts: number;
  /** Día de la última actualización de vidas (se recargan al empezar un día nuevo). */
  heartsDay: DayKey;
  /** Lecciones completadas por id de unidad. */
  lessonsDone: Record<string, number>;
  /** Unidades cuyo cofre ya se abrió. */
  chestsOpened: string[];
  stats: ProgressStats;
  streak: StreakState;
  /** XP ganado por día calendario. */
  xpByDay: Record<DayKey, number>;
  /** Ejercicios fallados pendientes de repaso. */
  errors: string[];
  /** Cuántas veces se falló cada ejercicio. */
  weak: Record<string, number>;
  /** Calendario de repaso espaciado por ejercicio. */
  reviews: Record<string, ReviewSlot>;
  /** Resultados (acierto o fallo) de los últimos repasos a +7 días, los más recientes al final. */
  retention7: boolean[];
  /** Palabras a mejorar y cuántas veces se fallaron. */
  words: Record<string, number>;
  /** Trozos de resúmenes por escribir bien, por id de ejercicio, del más viejo al más nuevo. */
  summaryMistakes: Record<string, { wrong: string; correct: string }>;
  /** Logros desbloqueados y cuándo (fecha ISO del evento). */
  achievements: Record<string, string>;
  /**
   * Ejercicios de hablar cuyo último acierto fue escribiendo la frase (`typed`): cuentan para la
   * lección pero no como aprendidos en habla. Un acierto en voz alta los quita.
   */
  speakTyped: string[];
  /** Niveles aprobados (`server.level_passed@1`), sin repetir y en orden de `LEVELS`. */
  levelsPassed: Level[];
  /** Intentos del examen y del simulacro calificados (`server.exam_attempt@1`), con su revisión más alta. */
  examAttempts: Record<string, ExamAttemptRecord>;
  /** Niveles con el simulacro aprobado (`server.mock_passed@1`), sin repetir y en orden de `LEVELS`. */
  mockPassed: Level[];
  settings: ProgressSettings;
};

/** Un intento calificado del examen o del simulacro, como lo dice su revisión más alta. */
export type ExamAttemptRecord = {
  level: Level;
  modo: 'examen' | 'simulacro';
  revision: number;
  scores: ExamScores;
  passed: boolean;
};

export function initialProgress(): ProgressState {
  return {
    xp: 0,
    gems: 50,
    hearts: MAX_HEARTS,
    heartsDay: '',
    lessonsDone: {},
    chestsOpened: [],
    stats: {
      lessons: 0,
      correct: 0,
      total: 0,
      perfect: 0,
      timedBest: 0,
      calls: 0,
      seconds: 0,
      callSeconds: 0,
    },
    streak: INITIAL_STREAK,
    xpByDay: {},
    errors: [],
    weak: {},
    reviews: {},
    retention7: [],
    words: {},
    summaryMistakes: {},
    achievements: {},
    speakTyped: [],
    levelsPassed: [],
    examAttempts: {},
    mockPassed: [],
    settings: {
      dailyGoalXp: DEFAULT_DAILY_GOAL_XP,
      plan: 'pro',
      timeZone: 'UTC',
      displayName: 'Explorador',
    },
  };
}

/** Vidas que tiene el estudiante hoy: se recargan al empezar un día nuevo. */
export function currentHearts(state: ProgressState, today: DayKey): number {
  return state.heartsDay === today ? state.hearts : MAX_HEARTS;
}
