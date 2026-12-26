import type { Level } from '@linguapop/content';

/** Habilidades del examen de nivel (AD-42). */
export type ExamSkill = 'read' | 'write' | 'listen' | 'speak';

/** El examen de nivel o su simulacro: el mismo motor de intentos con otras preguntas (AD-38). */
export type ExamMode = 'examen' | 'simulacro';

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
  /** Solo en habla: grabaciones ya subidas (0–2: la primera y una regrabación; vale la última). */
  takes?: number;
};

/**
 * La sección actual de un intento abierto. Los segundos los cuenta el servidor: la app solo cuenta hacia atrás desde
 * que los recibe, sin mirar la hora del teléfono.
 */
export type ExamSection = {
  skill: ExamSkill;
  /** ¿Se puede responder? Falso si la persona la terminó o se cumplió su plazo. */
  open: boolean;
  /** Segundos enteros que le quedan (0 si no está abierta). */
  remainingS: number;
  /** La que sigue y lo que duraría si empezara ahora; `null` en la última. */
  next: { skill: ExamSkill; seconds: number } | null;
};

/** Una grabación lista para subir (`Blob` del navegador). `type` puede traer `codecs`. */
export type ExamVoiceClip = {
  readonly type: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
};

/** Lo que devuelve `listen`: la URL firmada (de vida corta) del audio y las reproducciones contadas. */
export type ExamListen = { url: string; plays: number };

/** Habilidades que califica la IA: las únicas que se pueden apelar. */
export type ExamAiSkill = Extract<ExamSkill, 'write' | 'speak'>;

/** Largo de la razón de una apelación, en caracteres (sin los espacios de los extremos). */
export const APPEAL_REASON_MIN = 10;
export const APPEAL_REASON_MAX = 500;

/** Apelación de la nota de un intento (AD-48): una persona vuelve a revisar su escritura o su habla. */
export type ExamAppeal = {
  attemptId: string;
  level: Level;
  skills: ExamAiSkill[];
  /** Revisión vigente de la nota del intento en el servidor (como `ProgressState.examAttempts`). */
  revision: number;
  /** `null` mientras está en revisión. La nota nunca baja: `scores` es la vigente. */
  outcome: { reason: string; previous: ExamScores; scores: ExamScores; passed: boolean } | null;
};

export type ExamAttemptStatus =
  'abierto' | 'enviado' | 'vencido' | 'calificando' | 'calificado' | 'pendiente_ia';

/** Estado del examen según el servidor (AD-38): toda pantalla del examen se arma solo con esto. */
export type ExamStatus = {
  /** TU NIVEL según el servidor. */
  level: Level;
  canStart: boolean;
  /**
   * Por qué no puede empezar: C2 aprobado, sin banco, sin calibrar o, en el examen, sin un simulacro aprobado
   * (`not_eligible`, con `detail`: `c2`, `sin_banco`, `not_calibrated` o `sin_simulacro`), intento en curso (también uno
   * pendiente de calificar), o el intento de hoy (en el simulacro, los del día) ya se usó.
   */
  blocked: 'not_eligible' | 'attempt_open' | 'attempt_used' | null;
  detail: string | null;
  /** Cuándo vuelve a abrir (instante ISO) si el intento de hoy ya se usó. */
  reopensAt: string | null;
  /**
   * El intento en curso. `questions` son las de la sección abierta; entre secciones viene vacío. `section` es `null`
   * si el intento ya no está abierto, o si la función del servidor es anterior a las secciones.
   */
  attempt: {
    id: string;
    status: ExamAttemptStatus;
    level: Level;
    section: ExamSection | null;
    questions: ExamQuestion[];
  } | null;
  /** El último intento calificado hoy. */
  result: { attemptId: string; level: Level; passed: boolean; scores: ExamScores | null } | null;
  /**
   * El último intento, si se anuló porque su voz venció (48 h) sin poder calificarse; `null` desde que empieza otro.
   */
  annulled: { attemptId: string; level: Level } | null;
  /**
   * Simulacros empezados hoy (de cualquier nivel), los que caben por día y si ya aprobó uno de TU NIVEL (`level`);
   * `null` si la función del servidor es anterior a los simulacros.
   */
  mocks: { used: number; limit: number; passed: boolean } | null;
  /**
   * Apelaciones del progreso actual (hasta 5): primero las que esperan y luego las aplicadas, de la más nueva a la más
   * vieja; `null` si la función del servidor es anterior a las apelaciones.
   */
  appeals: ExamAppeal[] | null;
  /** Secciones del examen con su cantidad de preguntas y minutos. */
  sections: { skill: ExamSkill; count: number; minutes: number }[];
};

/**
 * Por qué falló una operación: sin sesión, interruptor apagado, sin el rol que pide la operación (calibrar), intento
 * en curso, intento del día usado, sin derecho a presentar (C2 aprobado, sin banco, sin calibrar o sin simulacro
 * aprobado), sin cupo de IA para empezar (`quota`; no gasta el intento), entrada
 * rechazada (`invalid`; su `detail` dice cuáles: `listen_used`, una escucha ya oída dos veces; `seccion_cerrada`, fuera
 * de la sección abierta; `cerrado`, el intento ya no está abierto; `faltan_secciones`, enviar antes de la última; `no_apelable`, un
 * intento o una habilidad que no se puede apelar),
 * servidor caído o sin red.
 */
export type ExamFailure =
  | 'signed-out'
  | 'flag-off'
  | 'forbidden'
  | 'attempt-open'
  | 'attempt-used'
  | 'not-eligible'
  | 'quota'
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

/**
 * El examen de nivel y su simulacro a través del servidor (AD-38). Todo falla con `ExamError`. `mode` dice de cuál es el
 * estado que se pide o se empieza; sin él, el del examen. Una función anterior a los simulacros rechaza `simulacro` con
 * `invalid`.
 */
export interface ExamRemote {
  /** Hay un servidor al que preguntar. */
  available(): boolean;
  status(mode?: ExamMode): Promise<ExamStatus>;
  /** Empieza un intento y devuelve el estado con sus preguntas. */
  start(mode?: ExamMode): Promise<ExamStatus>;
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
  /**
   * Sube la grabación de una tarea de habla y devuelve cuántas quedaron subidas. La ruta la fija el servidor.
   * `rerecord` pide reemplazar la que ya está (una sola vez). Repetir la llamada con la misma grabación tras un fallo
   * no gasta la regrabación, y si la anterior sí había llegado, cuenta como subida.
   */
  uploadVoice(
    attemptId: string,
    slot: number,
    clip: ExamVoiceClip,
    rerecord: boolean,
  ): Promise<{ takes: number }>;
  /**
   * Espera las subidas de voz en curso, también las de una pantalla que ya se cerró: leer el estado antes de que lleguen
   * daría la tarea sin su grabación. Nunca rechaza y tiene tope; sin subidas, sigue enseguida.
   */
  voiceSettled(): Promise<void>;
  /** Termina la sección actual y devuelve el estado nuevo. Repetirlo no cambia nada; no se vuelve a abrir. */
  closeSection(attemptId: string, skill: ExamSkill, mode?: ExamMode): Promise<ExamStatus>;
  /**
   * Empieza la sección que sigue y devuelve el estado con sus preguntas. El reloj arranca aquí; repetirlo no lo
   * reinicia.
   */
  startSection(attemptId: string, skill: ExamSkill, mode?: ExamMode): Promise<ExamStatus>;
  /** Envía el intento y devuelve el estado ya calificado (o pendiente, si la IA falló). */
  submit(attemptId: string, mode?: ExamMode): Promise<ExamStatus>;
  /**
   * Pide que una persona revise la nota de un examen reprobado hoy, una vez por intento, y devuelve el estado con la
   * apelación. Repetirla no cambia nada. Si no se puede apelar falla con `invalid` y `detail: 'no_apelable'`.
   */
  appeal(attemptId: string, skills: ExamAiSkill[], reason: string): Promise<ExamStatus>;
}
