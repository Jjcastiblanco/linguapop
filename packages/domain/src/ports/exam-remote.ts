import type { Level } from '@linguapop/content';

/** Habilidades del examen de nivel (AD-42). */
export type ExamSkill = 'read' | 'write' | 'listen' | 'speak';

/** Notas enteras 0–100 por habilidad (`null` si el intento no la evalúa) y total. */
export type ExamScores = Record<ExamSkill, number | null> & { total: number };

/**
 * Una pregunta como la entrega el servidor: sin clave ni ids de opciones; `answer` es la posición elegida. Las
 * tareas de escritura no tienen opciones: `text` es el texto guardado (o `null` si aún no hay). Las de escucha no
 * traen la frase ni su audio: `plays` dice cuántas veces se oyó (0–2) y el audio se pide con `listen`.
 */
export type ExamQuestion = {
  slot: number;
  skill: ExamSkill;
  passage: string | null;
  question: string;
  options: string[];
  answer: number | null;
  text: string | null;
  /** Solo en escucha: reproducciones ya contadas por el servidor (la primera y una repetición). */
  plays?: number;
};

/** Lo que devuelve `listen`: la URL firmada (de vida corta) del audio y las reproducciones contadas. */
export type ExamListen = { url: string; plays: number };

export type ExamAttemptStatus =
  'abierto' | 'enviado' | 'vencido' | 'calificando' | 'calificado' | 'pendiente_ia';

/** Estado del examen según el servidor (AD-38): toda pantalla del examen se arma solo con esto. */
export type ExamStatus = {
  /** TU NIVEL según el servidor. */
  level: Level;
  canStart: boolean;
  /**
   * Por qué no puede empezar: C2 aprobado, sin banco o sin calibrar (`not_eligible`, con `detail`), intento en
   * curso (también uno pendiente de calificar), o el intento de hoy ya se usó.
   */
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
 * Por qué falló una operación: sin sesión, interruptor apagado, sin el rol que pide la operación (calibrar), intento
 * en curso, intento del día usado, sin derecho a presentar (C2 aprobado, sin banco o sin calibrar), entrada
 * rechazada (también una escucha ya oída dos veces: `invalid` con `detail: 'listen_used'`), servidor caído o sin red.
 */
export type ExamFailure =
  | 'signed-out'
  | 'flag-off'
  | 'forbidden'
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
  /** Guarda el texto de una tarea de escritura (hasta 1.000 caracteres); solo confirma. */
  answerText(attemptId: string, slot: number, text: string): Promise<void>;
  /**
   * Pide el audio de un slot de escucha: el servidor cuenta la reproducción (a lo sumo 2) y devuelve su URL firmada.
   * `retry` tras un fallo (sin respuesta o el audio no sonó): dentro de 30 s del último conteo no cuenta otra vez.
   * La tercera vez falla con `invalid` y `detail: 'listen_used'`.
   */
  listen(attemptId: string, slot: number, retry?: boolean): Promise<ExamListen>;
  /** Envía el intento y devuelve el estado ya calificado (o pendiente, si la IA falló). */
  submit(attemptId: string): Promise<ExamStatus>;
}
