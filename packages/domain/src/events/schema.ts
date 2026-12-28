import { LEVELS } from '@linguapop/content';
import { z } from 'zod';

const Id = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const Entero = z.number().int().min(0);
/** Lo que cabe de cada trozo de un error de resumen. */
export const MAX_SUMMARY_FRAGMENT = 80;
const Trozo = z.string().trim().min(1).max(MAX_SUMMARY_FRAGMENT);
const Nota = z.number().int().min(0).max(100);

export const SESSION_MODES = ['lesson', 'review', 'practice', 'timed', 'test'] as const;
export const SessionModeSchema = z.enum(SESSION_MODES);

const Payloads = {
  exercise_answered: z.object({
    exerciseId: Id,
    correct: z.boolean(),
    mode: SessionModeSchema,
    /** El estudiante omitió el ejercicio (por ejemplo, sin micrófono); no cuenta como acierto ni fallo. */
    skipped: z.boolean().optional(),
    /**
     * Ejercicio de hablar respondido escribiendo la frase (sin reconocimiento de voz): cuenta para la
     * lección pero no como aprendido en habla. Sin la clave, se dijo en voz alta (eventos viejos).
     */
    typed: z.boolean().optional(),
  }),
  session_completed: z.object({
    mode: SessionModeSchema,
    unitId: Id.optional(),
    lessonId: Id.optional(),
    correct: Entero,
    wrong: Entero,
    answered: Entero,
    durationSec: Entero,
    outOfHearts: z.boolean(),
    /** XP que dio la sesión; el servidor lo valida contra un tope (AD-7). Los eventos viejos no lo traen. */
    xp: Entero.optional(),
    /**
     * Nivel del mundo desde el que se jugó la lección (currículo nuevo): el pliegue busca la unidad
     * en el paquete de ese nivel y la lección solo se aprueba con `LESSON_PASS_PERCENT`. Sin nivel,
     * las reglas del curso de siempre.
     */
    level: z.enum(LEVELS).optional(),
    /**
     * Repaso extra para reparar una racha rota (currículo nuevo): el pliegue la recupera si sigue
     * en plazo. El servidor no lo mira (solo valida `xp`).
     */
    streakRepair: z.boolean().optional(),
  }),
  chest_opened: z.object({
    unitId: Id,
    gems: Entero,
    xp: Entero,
  }),
  call_completed: z.object({
    topicId: Id,
    durationSec: Entero,
    completed: z.boolean(),
    firstTry: Entero,
    later: Entero,
    gaveUp: Entero,
    weakWords: z.array(z.string().trim().min(1)),
    /** Intercambios de la conversación libre con IA; 0 si se usó el árbol de diálogo. */
    aiExchanges: Entero,
    /** XP que dio la llamada; el servidor lo valida contra un tope (AD-7). Los eventos viejos no lo traen. */
    xp: Entero.optional(),
  }),
  /**
   * Error de un resumen que la persona no logró corregir: entra al repaso. Lleva solo el trozo y su
   * corrección, nunca el texto completo.
   */
  summary_mistake: z.object({
    exerciseId: Id.startsWith('sum-'),
    clipId: Id,
    wrong: Trozo,
    correct: Trozo,
  }),
  settings_changed: z
    .object({
      dailyGoalXp: z.number().int().min(1).optional(),
      plan: z.enum(['free', 'pro']).optional(),
      timeZone: z.string().min(1).optional(),
      displayName: z.string().trim().min(1).max(40).optional(),
      /** Modo inmersión: la interfaz entera en inglés. Quedan en los eventos cuándo se activa y se desactiva. */
      immersion: z.boolean().optional(),
    })
    .refine((p) => Object.keys(p).length > 0, {
      message: 'settings_changed necesita al menos un campo',
    }),
  purchase: z.object({
    item: z.enum(['hearts', 'streak_shield']),
    costGems: Entero,
  }),
  /** Progreso de la versión heredada (`linguapop.html`) convertido, importado una vez por cuenta (AD-15). */
  legacy_imported: z.object({
    displayName: z.string().trim().min(1).max(40).optional(),
    dailyGoalXp: z.number().int().min(1).optional(),
    xp: Entero,
    /** Gemas que tenía la versión heredada; se suman a las de la app descontando las iniciales. */
    gems: Entero,
    /** Lecciones completadas por id de unidad. */
    lessonsDone: z.record(Id, Entero),
    chestsOpened: z.array(Id),
    stats: z.object({
      lessons: Entero,
      correct: Entero,
      total: Entero,
      perfect: Entero,
      timedBest: Entero,
      calls: Entero,
      seconds: Entero,
      callSeconds: Entero,
    }),
    streak: z.object({
      streak: Entero,
      best: Entero,
      /** Último día con actividad (`AAAA-MM-DD`); vacío si nunca hubo. */
      lastDay: z.string(),
      shieldMonth: z.string(),
    }),
    xpByDay: z.record(z.string(), Entero),
    /** Palabras a mejorar y cuántas veces se fallaron. */
    words: z.record(z.string().min(1), Entero),
    /** Logros desbloqueados y cuándo (fecha ISO). */
    achievements: z.record(Id, z.string()),
  }),
  /**
   * Nivel aprobado: solo lo escribe el servidor (AD-21); la app nunca lo sube. Con el examen trae el intento
   * (AD-40); los del guion de la épica 1 no.
   */
  'server.level_passed': z.object({
    level: z.enum(LEVELS),
    attempt_id: z.uuid().optional(),
  }),
  /**
   * Intento de examen calificado (AD-40): solo lo escribe el servidor. Notas enteras 0–100 por habilidad
   * (`null` si el intento no la evalúa) y total. Una nueva calificación del mismo intento sube `revision`; el
   * estado guarda la revisión más alta.
   */
  'server.exam_attempt': z.object({
    attempt_id: z.uuid(),
    level: z.enum(LEVELS),
    modo: z.enum(['examen', 'simulacro']),
    revision: z.number().int().min(1),
    scores: z.object({
      read: Nota.nullable(),
      write: Nota.nullable(),
      listen: Nota.nullable(),
      speak: Nota.nullable(),
      total: Nota,
    }),
    passed: z.boolean(),
  }),
  /** Simulacro aprobado (AD-40): solo lo escribe el servidor. */
  'server.mock_passed': z.object({
    attempt_id: z.uuid(),
    level: z.enum(LEVELS),
  }),
} as const;

/** Sobre común de todo evento: el tipo lleva su versión (`nombre@1`). */
const envelope = <T extends keyof typeof Payloads>(nombre: T) =>
  z.object({
    /** UUID generado en el cliente: el servidor ignora ids repetidos (idempotencia). */
    id: z.uuid(),
    type: z.literal(`${nombre}@1`),
    occurredAt: z.iso.datetime(),
    /** Versión del contenido con la que se generó el evento. */
    contentVersion: Entero,
    payload: Payloads[nombre],
  });

export const ProgressEventSchema = z.discriminatedUnion('type', [
  envelope('exercise_answered'),
  envelope('session_completed'),
  envelope('chest_opened'),
  envelope('call_completed'),
  envelope('summary_mistake'),
  envelope('settings_changed'),
  envelope('purchase'),
  envelope('legacy_imported'),
  envelope('server.level_passed'),
  envelope('server.exam_attempt'),
  envelope('server.mock_passed'),
]);

export type ProgressEvent = z.infer<typeof ProgressEventSchema>;
export type ProgressEventType = ProgressEvent['type'];
export type SessionMode = z.infer<typeof SessionModeSchema>;
export const EVENT_TYPES = ProgressEventSchema.options.map((o) => o.shape.type.value);
