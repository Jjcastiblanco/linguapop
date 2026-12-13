import type { Level } from '@linguapop/content';

/** Habilidades del examen de nivel (AD-42). */
export type ExamSkill = 'read' | 'write' | 'listen' | 'speak';

/** Notas enteras 0–100 por habilidad (`null` si el intento no la evalúa) y total. */
export type ExamScores = Record<ExamSkill, number | null> & { total: number };

/** Una pregunta como la entrega el servidor: sin clave ni ids de opciones; `answer` es la posición elegida. */
export type ExamQuestion = {
  slot: number;
  skill: ExamSkill;
  passage: string | null;
  question: string;
  options: string[];
  answer: number | null;
};

export type ExamAttemptStatus =
  'abierto' | 'enviado' | 'vencido' | 'calificando' | 'calificado' | 'pendiente_ia';

/** Estado del examen según el servidor (AD-38): toda pantalla del examen se arma solo con esto. */
export type ExamStatus = {
  /** TU NIVEL según el servidor. */
  level: Level;
  canStart: boolean;
  /** Por qué no puede empezar: C2 aprobado o sin banco, intento en curso, o el intento de hoy ya se usó. */
  blocked: 'not_eligible' | 'attempt_open' | 'attempt_used' | null;
  detail: string | null;
  /** Cuándo vuelve a abrir (instante ISO) si el intento de hoy ya se usó. */
  reopensAt: string | null;
  /** El intento en curso (con sus preguntas si está abierto). */
  attempt: {
    id: string;
    status: ExamAttemptStatus;
    level: Level;
    questions: ExamQuestion[];
  } | null;
  /** El último intento calificado hoy. */
  result: { attemptId: string; level: Level; passed: boolean; scores: ExamScores | null } | null;
  /** Secciones del examen con su cantidad de preguntas y minutos. */
  sections: { skill: ExamSkill; count: number; minutes: number }[];
};

/**
 * Por qué falló una operación: sin sesión, interruptor apagado, intento en curso, intento del día usado, sin
 * derecho a presentar (C2 aprobado o sin banco), entrada rechazada, servidor caído o sin red.
 */
export type ExamFailure =
  | 'signed-out'
  | 'flag-off'
  | 'attempt-open'
  | 'attempt-used'
  | 'not-eligible'
  | 'invalid'
  | 'unavailable'
  | 'network';

/** Fallo tipado del examen; `reopensAt` llega con `attempt-used` y `detail` con `not-eligible`. */
export class ExamError extends Error {
  readonly reason: ExamFailure;
  readonly reopensAt: string | null;
  readonly detail: string | null;

  constructor(
    reason: ExamFailure,
    extra: { reopensAt?: string | null; detail?: string | null } = {},
  ) {
    super(`El examen no respondió: ${reason}`);
    this.name = 'ExamError';
    this.reason = reason;
    this.reopensAt = extra.reopensAt ?? null;
    this.detail = extra.detail ?? null;
  }
}

/** El examen de nivel a través del servidor (AD-38). Todo falla con `ExamError`. */
export interface ExamRemote {
  /** Hay un servidor al que preguntar. */
  available(): boolean;
  status(): Promise<ExamStatus>;
  /** Empieza un intento y devuelve el estado con sus preguntas. */
  start(): Promise<ExamStatus>;
  /** Guarda la opción elegida (posición en `options`); solo confirma. */
  answer(attemptId: string, slot: number, choice: number): Promise<void>;
  /** Envía el intento y devuelve el estado ya calificado. */
  submit(attemptId: string): Promise<ExamStatus>;
}
