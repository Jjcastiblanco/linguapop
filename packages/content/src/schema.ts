import { z } from 'zod';
import { Slug, Texto } from './fields';
import { findUntaughtTerms } from './teach';

const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'color hexadecimal de 6 dígitos');

/** Niveles del MCER que puede declarar una unidad (AD-18). */
export const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;
export type Level = (typeof LEVELS)[number];

/**
 * Habilidad que trabaja un ejercicio (AD-35). No se llama `SKILLS`: `@linguapop/domain` ya tiene
 * `SKILLS`/`Skill` (con `recognize`) para el dominio por habilidad; se reconcilian más adelante.
 */
export const EXERCISE_SKILLS = ['read', 'write', 'listen', 'speak'] as const;
export type ExerciseSkill = (typeof EXERCISE_SKILLS)[number];

const base = {
  id: Slug,
  /** Explicación breve que se muestra al responder. */
  tip: Texto.optional(),
  /** La explicación en inglés, para el modo inmersión; sin ella se muestra `tip`. */
  tipEn: Texto.optional(),
  /** Un ejercicio retirado sigue resolviendo en versiones históricas pero no se muestra. */
  retired: z.boolean().optional(),
  /** Habilidad que trabaja; opcional en v1 (aditivo), obligatoria en un `LevelPack`. */
  skill: z.enum(EXERCISE_SKILLS).optional(),
};

const MultipleChoice = z
  .object({
    ...base,
    type: z.literal('mc'),
    /** El enunciado en español: es el canónico, el que lee la lógica («¿Cómo se dice…?»). */
    prompt: Texto,
    /** El enunciado en inglés, solo para mostrarlo con el modo inmersión. */
    promptEn: Texto.optional(),
    /** Línea de un texto que cita la pregunta (lectura corta); la app le pone el prefijo traducido. */
    quote: Texto.optional(),
    /** La línea citada en español, para «¿Qué quiere decir?» tras responder. */
    quoteEs: Texto.optional(),
    /**
     * Línea de un clip que se oye con la pregunta. Escrita solo se ve después de responder, o si su
     * audio no puede sonar.
     */
    heard: z.object({ text: Texto, es: Texto, voice: Texto, voiceGb: Texto.optional() }).optional(),
    options: z
      .array(
        z.object({
          emoji: Texto,
          text: Texto,
          /** La opción en inglés, para el modo inmersión, cuando no es una glosa. */
          textEn: Texto.optional(),
        }),
      )
      .min(2)
      .max(6),
    answerIndex: z.number().int().min(0),
  })
  .refine((e) => e.answerIndex < e.options.length, {
    message: 'answerIndex debe apuntar a una opción existente',
    path: ['answerIndex'],
  });

const Order = z.object({
  ...base,
  type: z.literal('order'),
  es: Texto,
  en: Texto,
  extraWords: z.array(Texto),
});

const Write = z.object({
  ...base,
  type: z.literal('write'),
  es: Texto,
  en: Texto,
  alternatives: z.array(Texto),
  /**
   * Trozo con error que la persona escribió en un resumen: se ve en lugar de `es` y hay que
   * escribirlo bien, sin erratas. No va en el contenido publicado.
   */
  fix: Texto.optional(),
});

const Match = z
  .object({
    ...base,
    type: z.literal('match'),
    pairs: z
      .array(z.object({ es: Texto, en: Texto }))
      .min(2)
      .max(8),
  })
  .refine((e) => new Set(e.pairs.map((p) => p.es)).size === e.pairs.length, {
    message: 'las palabras en español de los pares deben ser distintas',
    path: ['pairs'],
  })
  .refine((e) => new Set(e.pairs.map((p) => p.en)).size === e.pairs.length, {
    message: 'las palabras en inglés de los pares deben ser distintas',
    path: ['pairs'],
  });

const Listen = z.object({ ...base, type: z.literal('listen'), en: Texto, es: Texto });
const Speak = z.object({ ...base, type: z.literal('speak'), en: Texto, es: Texto });

export const ExerciseSchema = z.discriminatedUnion('type', [
  MultipleChoice,
  Order,
  Write,
  Match,
  Listen,
  Speak,
]);

/** Tarjeta de «Palabras nuevas»: lo que la lección enseña antes de evaluarlo. */
export const TeachCardSchema = z.object({
  en: Texto,
  es: Texto,
  emoji: Texto.optional(),
});

export const LessonSchema = z.object({
  id: Slug,
  /** De qué trata, para el mapa; opcional (aditivo): sin él la lección solo lleva su número. */
  title: Texto.optional(),
  en: z.object({ title: Texto }).optional(),
  /** Palabras y frases que la lección enseña antes de sus ejercicios; opcional (aditivo, C6). */
  teach: z.array(TeachCardSchema).max(14).optional(),
  /** Lista ordenada de ids de ejercicio de la misma unidad. */
  exerciseIds: z.array(Slug).min(1).max(30),
});

/** Los campos de una unidad; un `LevelPack` los amplía sin cambiar los del curso v1. */
export const UnitShape = z.object({
  id: Slug,
  name: Texto,
  emoji: Texto,
  color: Color,
  colorDark: Color,
  description: Texto,
  /** Nivel de la unidad; opcional en v1 (aditivo), obligatorio en un `LevelPack` (AD-18). */
  level: z.enum(LEVELS).optional(),
  /** Nombre y descripción en inglés, para el modo inmersión. */
  en: z.object({ name: Texto, description: Texto }).optional(),
  exercises: z.array(ExerciseSchema).min(15, 'cada unidad necesita al menos 15 ejercicios'),
  lessons: z.array(LessonSchema).min(1),
});

/** Las referencias internas de una unidad: ids únicos y lecciones con ejercicios que existen. */
export function checkUnit(unit: z.infer<typeof UnitShape>, ctx: z.RefinementCtx): void {
  const ids = new Set<string>();
  unit.exercises.forEach((e, i) => {
    if (ids.has(e.id)) {
      ctx.addIssue({
        code: 'custom',
        message: `id de ejercicio repetido: ${e.id}`,
        path: ['exercises', i, 'id'],
      });
    }
    ids.add(e.id);
    if (!e.id.startsWith(`${unit.id}-`)) {
      ctx.addIssue({
        code: 'custom',
        message: `el id ${e.id} debe empezar por ${unit.id}-`,
        path: ['exercises', i, 'id'],
      });
    }
  });
  const lessonIds = new Set<string>();
  unit.lessons.forEach((l, i) => {
    if (lessonIds.has(l.id)) {
      ctx.addIssue({
        code: 'custom',
        message: `id de lección repetido: ${l.id}`,
        path: ['lessons', i, 'id'],
      });
    }
    lessonIds.add(l.id);
    l.exerciseIds.forEach((id, j) => {
      if (!ids.has(id)) {
        ctx.addIssue({
          code: 'custom',
          message: `la lección ${l.id} usa un ejercicio inexistente: ${id}`,
          path: ['lessons', i, 'exerciseIds', j],
        });
      }
    });
  });
}

export const UnitSchema = UnitShape.superRefine(checkUnit);

/** Turno del diálogo con Nova. `accepted` admite el comodín `*`. */
export const DialogueTurnSchema = z.object({
  nova: Texto,
  accepted: z.array(Texto).min(1),
  hint: Texto,
  comment: Texto,
  /** La pista en inglés, para el modo inmersión; Nova sigue leyendo la frase de `hint`. */
  en: z.object({ hint: Texto }).optional(),
  /** Palabras que invalidan una respuesta aunque coincida con un patrón. */
  rejectWords: z.array(Texto).optional(),
  /** Expresión regular que la respuesta normalizada también debe cumplir. */
  requiredPattern: Texto.optional(),
});

export const DialogueTopicSchema = z.object({
  id: Slug,
  unitId: Slug,
  title: Texto,
  /** El título en inglés, para el modo inmersión. */
  en: z.object({ title: Texto }).optional(),
  emoji: Texto,
  intro: Texto,
  outro: Texto,
  turns: z.array(DialogueTurnSchema).min(8, 'cada tema necesita al menos 8 turnos'),
});

/** Estadísticas que puede usar una condición de logro (lista cerrada). */
export const ACHIEVEMENT_STATS = [
  'lessons',
  'streak',
  'xp',
  'perfectLessons',
  'unitsCompleted',
  'calls',
  'correctAnswers',
  'gems',
  'dailyGoalReached',
  'timedBest',
] as const;

export const AchievementSchema = z.object({
  id: Slug,
  icon: Texto,
  name: Texto,
  description: Texto,
  /** Nombre y descripción en inglés, para el modo inmersión. */
  en: z.object({ name: Texto, description: Texto }).optional(),
  condition: z.object({
    stat: z.enum(ACHIEVEMENT_STATS),
    atLeast: z.number().int().min(1),
  }),
});

/** Prefijo de los ids de pares mínimos; el dominio lo comparte como `PAIR_EXERCISE_PREFIX`. */
export const PAIR_ID_PREFIX = 'pair-';

/** Contrastes que trabajan los pares mínimos (todos con fuente en el informe de ciencia del aprendizaje). */
export const PAIR_CONTRASTS = ['b-v', 'i-ih', 's-cluster'] as const;

const PairWord = z.object({ en: Texto, es: Texto });

/** Dos palabras en inglés que se distinguen por un solo sonido, para entrenar el oído. */
export const MinimalPairSchema = z
  .object({
    id: Slug.refine((id) => id.startsWith(PAIR_ID_PREFIX), {
      message: `el id de un par debe empezar por ${PAIR_ID_PREFIX}`,
    }),
    a: PairWord,
    b: PairWord,
    contrast: z.enum(PAIR_CONTRASTS),
  })
  .refine((p) => p.a.en.toLowerCase() !== p.b.en.toLowerCase(), {
    message: 'las dos palabras del par deben ser distintas',
    path: ['b', 'en'],
  });

/** La lista de pares: ids repetidos no valen. */
export const MinimalPairsSchema = z.array(MinimalPairSchema).superRefine((pairs, ctx) => {
  const ids = new Set<string>();
  pairs.forEach((p, i) => {
    if (ids.has(p.id)) {
      ctx.addIssue({ code: 'custom', message: `id de par repetido: ${p.id}`, path: [i, 'id'] });
    }
    ids.add(p.id);
  });
});

export const CourseSchema = z
  .object({
    schemaVersion: z.literal(1),
    from: z.literal('es'),
    to: z.literal('en'),
    level: Texto,
    units: z.array(UnitSchema).min(1),
    dialogues: z.array(DialogueTopicSchema),
    achievements: z.array(AchievementSchema),
  })
  .superRefine((course, ctx) => {
    const unitIds = new Set<string>();
    course.units.forEach((u, i) => {
      if (unitIds.has(u.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `id de unidad repetido: ${u.id}`,
          path: ['units', i, 'id'],
        });
      }
      unitIds.add(u.id);
    });
    const topicIds = new Set<string>();
    course.dialogues.forEach((d, i) => {
      if (topicIds.has(d.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `id de tema repetido: ${d.id}`,
          path: ['dialogues', i, 'id'],
        });
      }
      topicIds.add(d.id);
    });
    const achievementIds = new Set<string>();
    course.achievements.forEach((a, i) => {
      if (achievementIds.has(a.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `id de logro repetido: ${a.id}`,
          path: ['achievements', i, 'id'],
        });
      }
      achievementIds.add(a.id);
    });
    findUntaughtTerms(course.units).forEach(({ unitId, lessonId, exerciseId, term }) => {
      ctx.addIssue({
        code: 'custom',
        message: `la lección ${lessonId} evalúa «${term}» (${exerciseId}) sin enseñarla antes`,
        path: ['units', course.units.findIndex((u) => u.id === unitId), 'lessons'],
      });
    });
    course.dialogues.forEach((d, i) => {
      if (!unitIds.has(d.unitId)) {
        ctx.addIssue({
          code: 'custom',
          message: `el tema ${d.id} apunta a una unidad inexistente: ${d.unitId}`,
          path: ['dialogues', i, 'unitId'],
        });
      }
    });
  });

export type Exercise = z.infer<typeof ExerciseSchema>;
export type Lesson = z.infer<typeof LessonSchema>;
export type TeachCard = z.infer<typeof TeachCardSchema>;
export type Unit = z.infer<typeof UnitSchema>;
export type DialogueTurn = z.infer<typeof DialogueTurnSchema>;
export type DialogueTopic = z.infer<typeof DialogueTopicSchema>;
export type Achievement = z.infer<typeof AchievementSchema>;
export type MinimalPair = z.infer<typeof MinimalPairSchema>;
export type PairContrast = (typeof PAIR_CONTRASTS)[number];
export type Course = z.infer<typeof CourseSchema>;
export type AchievementStat = (typeof ACHIEVEMENT_STATS)[number];
