import { z } from 'zod';
import {
  RemoteAudioSchema,
  audioKey,
  collectSpokenTexts,
  type RemoteAudio,
  type SpokenText,
} from './audio';
import {
  AchievementSchema,
  DialogueTopicSchema,
  LEVELS,
  UnitSchema,
  type Exercise,
  type ExerciseSkill,
  type Level,
  type Unit,
} from './schema';
import { seedAchievements, seedDialogues, seedUnits } from './seed';
import { findUntaughtTerms, type UntaughtTerm } from './teach';
import { missingUnitTranslations } from './translations';
import { RESERVED_EXERCISE_PREFIXES } from './validate';

/** Ejercicio de un paquete: la habilidad es obligatoria (AD-35). */
export type LevelPackExercise = Exercise & { skill: ExerciseSkill };

/** Unidad de un paquete: declara su nivel (AD-18) y la habilidad de cada ejercicio. */
export type LevelPackUnit = Omit<Unit, 'level' | 'exercises'> & {
  level: Level;
  exercises: LevelPackExercise[];
};

const RawLevelPackSchema = z.object({
  schemaVersion: z.literal(2),
  from: z.literal('es'),
  to: z.literal('en'),
  level: z.enum(LEVELS),
  units: z.array(UnitSchema).min(1),
  dialogues: z.array(DialogueTopicSchema),
  achievements: z.array(AchievementSchema),
  /** El audio que el paquete publica aparte de lo empaquetado en la app (aditivo). */
  audio: RemoteAudioSchema.optional(),
});

/** Paquete de un solo nivel, la forma `schema_version` 2 (AD-17, AD-19, AD-35). */
export type LevelPack = Omit<z.infer<typeof RawLevelPackSchema>, 'units'> & {
  units: LevelPackUnit[];
};

/**
 * Paquete de un solo nivel: sus unidades declaran ese nivel, cada ejercicio declara su habilidad,
 * y sus diálogos (que apuntan a unidades del paquete) y logros viven aquí.
 *
 * No revisa que lo evaluado se haya enseñado: un nivel solo no sabe lo que enseñaron los
 * anteriores (AD-19). Para eso está `findUntaughtTermsInPacks`, con los niveles inferiores.
 */
export const LevelPackSchema = RawLevelPackSchema.superRefine((pack, ctx) => {
  const unitIds = new Set<string>();
  pack.units.forEach((u, i) => {
    if (unitIds.has(u.id)) {
      ctx.addIssue({
        code: 'custom',
        message: `id de unidad repetido: ${u.id}`,
        path: ['units', i, 'id'],
      });
    }
    unitIds.add(u.id);
    if (u.level === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: `la unidad ${u.id} debe declarar su nivel (${pack.level})`,
        path: ['units', i, 'level'],
      });
    } else if (u.level !== pack.level) {
      ctx.addIssue({
        code: 'custom',
        message: `la unidad ${u.id} es de nivel ${u.level} y el paquete es ${pack.level}`,
        path: ['units', i, 'level'],
      });
    }
    u.exercises.forEach((e, j) => {
      if (e.skill === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `el ejercicio ${e.id} debe declarar su habilidad`,
          path: ['units', i, 'exercises', j, 'skill'],
        });
      }
    });
  });
  const topicIds = new Set<string>();
  pack.dialogues.forEach((d, i) => {
    if (topicIds.has(d.id)) {
      ctx.addIssue({
        code: 'custom',
        message: `id de tema repetido: ${d.id}`,
        path: ['dialogues', i, 'id'],
      });
    }
    topicIds.add(d.id);
    if (!unitIds.has(d.unitId)) {
      ctx.addIssue({
        code: 'custom',
        message: `el tema ${d.id} apunta a una unidad que no está en el paquete: ${d.unitId}`,
        path: ['dialogues', i, 'unitId'],
      });
    }
  });
  const achievementIds = new Set<string>();
  pack.achievements.forEach((a, i) => {
    if (achievementIds.has(a.id)) {
      ctx.addIssue({
        code: 'custom',
        message: `id de logro repetido: ${a.id}`,
        path: ['achievements', i, 'id'],
      });
    }
    achievementIds.add(a.id);
  });
}).transform((pack) => pack as LevelPack);

/** Un término sin enseñar entre paquetes, con el nivel de la unidad que lo evalúa. */
export type UntaughtTermInPack = UntaughtTerm & { level: Level };

/**
 * Términos evaluados sin enseñar a lo largo de varios paquetes: los ordena por `LEVELS` y recorre
 * sus unidades en ese orden, así lo enseñado en A1 cuenta como sabido en A2. La publicación de un
 * nivel la llama con ese nivel y los inferiores ya publicados.
 */
export function findUntaughtTermsInPacks(packs: readonly LevelPack[]): UntaughtTermInPack[] {
  const ordered = [...packs].sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
  const units = ordered.flatMap((p) => p.units);
  const levelOf = new Map(units.map((u) => [u.id, u.level]));
  return findUntaughtTerms(units).map((t) => ({ ...t, level: levelOf.get(t.unitId)! }));
}

/** Habilidad por defecto de cada tipo de ejercicio, para el contenido que aún no la declara. */
export const SKILL_BY_TYPE: Record<Exercise['type'], ExerciseSkill> = {
  mc: 'read',
  match: 'read',
  order: 'write',
  write: 'write',
  listen: 'listen',
  speak: 'speak',
};

/**
 * Paquetes de prueba hechos con las 5 unidades de hoy: A1 (saludos, comida, familia) y A2 (viajes,
 * trabajo). Los logros cuentan estadísticas globales, así que van en A1, que todos tienen.
 */
export function buildTestLevelPacks(): LevelPack[] {
  const plan: { level: Level; units: Unit[]; withAchievements: boolean }[] = [
    { level: 'A1', units: seedUnits.slice(0, 3), withAchievements: true },
    { level: 'A2', units: seedUnits.slice(3), withAchievements: false },
  ];
  return plan.map(({ level, units, withAchievements }) => {
    const unitIds = new Set(units.map((u) => u.id));
    return LevelPackSchema.parse({
      schemaVersion: 2,
      from: 'es',
      to: 'en',
      level,
      units: units.map((u) => ({
        ...u,
        level,
        exercises: u.exercises.map((e) => ({ ...e, skill: e.skill ?? SKILL_BY_TYPE[e.type] })),
      })),
      dialogues: seedDialogues.filter((d) => unitIds.has(d.unitId)),
      achievements: withAchievements ? seedAchievements : [],
    });
  });
}

/** Todo lo que el paquete dice con la voz del curso, por clave (sin repetidos). */
export function neededPackAudio(pack: Pick<LevelPack, 'units'>): Map<string, SpokenText> {
  return new Map(
    collectSpokenTexts(pack.units).map((s) => [audioKey(s.text, s.speed, s.voice), s]),
  );
}

/**
 * El objeto que se guarda como borrador de un nivel: el paquete con el audio calculado aparte. Un
 * `audio` que ya traiga el paquete nunca se cuela; sin claves remotas no lleva `audio`.
 */
export function buildPackContent(
  pack: LevelPack,
  audio: RemoteAudio | null,
): Record<string, unknown> {
  const { audio: _previo, ...rest } = pack;
  void _previo;
  return { ...rest, ...(audio && audio.keys.length > 0 ? { audio } : {}) };
}

export type PackProblemCode =
  | 'pack-schema'
  | 'reserved-prefix'
  | 'unit-id-collision'
  | 'untaught-term'
  | 'audio-missing'
  | 'missing-translation';

/** Un defecto de un paquete y dónde está, con la misma forma que los de `validateContent`. */
export type PackProblem = { code: PackProblemCode; where: string; message: string };

export type PackValidation = { ok: true; pack: LevelPack } | { ok: false; problems: PackProblem[] };

/** Ruta legible: en las listas, el id de la entrada cuando lo tiene (`units.u-comida.exercises.…`). */
function wherePath(raw: unknown, path: ReadonlyArray<PropertyKey>): string {
  const parts: string[] = [];
  let node: unknown = raw;
  for (const key of path) {
    const next =
      typeof node === 'object' && node !== null
        ? (node as Record<PropertyKey, unknown>)[key as never]
        : undefined;
    const id =
      typeof key === 'number' && typeof next === 'object' && next !== null && 'id' in next
        ? String((next as { id: unknown }).id)
        : null;
    parts.push(id ?? String(key));
    node = next;
  }
  return parts.join('.') || '(raíz)';
}

/**
 * Valida un paquete antes de guardarlo o publicarlo: su esquema, que ningún ejercicio use un prefijo
 * reservado, que explicaciones y enunciados estén también en inglés, que no evalúe nada sin enseñar
 * contando lo que enseñan los niveles inferiores publicados (`lowerPacks`, uno por nivel; los de su
 * nivel o superiores se ignoran) y, si se pasan las claves de audio disponibles, que todo lo que
 * dice tenga su grabación. Es pura y devuelve todos los problemas.
 */
export function validatePack(
  raw: unknown,
  options: { lowerPacks?: readonly LevelPack[]; audioKeys?: ReadonlySet<string> } = {},
): PackValidation {
  const parsed = LevelPackSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => ({
        code: 'pack-schema',
        where: wherePath(raw, issue.path),
        message: issue.message,
      })),
    };
  }
  const pack = parsed.data;
  const problems: PackProblem[] = [];
  for (const unit of pack.units) {
    for (const exercise of unit.exercises) {
      const prefix = RESERVED_EXERCISE_PREFIXES.find((p) => exercise.id.startsWith(p));
      if (prefix) {
        problems.push({
          code: 'reserved-prefix',
          where: `${unit.id}.${exercise.id}`,
          message: `el id de un ejercicio no puede empezar por «${prefix}»: está reservado`,
        });
      }
    }
  }
  problems.push(...missingUnitTranslations(pack.units));
  const rank = LEVELS.indexOf(pack.level);
  const lower = (options.lowerPacks ?? []).filter((p) => LEVELS.indexOf(p.level) < rank);
  // Un id de unidad repetido entre niveles confunde a qué nivel pertenece y choca al cargarlos juntos.
  const lowerUnitLevel = new Map(
    lower.flatMap((p) => p.units.map((u) => [u.id, p.level] as const)),
  );
  for (const unit of pack.units) {
    const other = lowerUnitLevel.get(unit.id);
    if (other) {
      problems.push({
        code: 'unit-id-collision',
        where: `units.${unit.id}`,
        message: `el id de unidad ${unit.id} ya existe en el paquete publicado de ${other}`,
      });
    }
  }
  for (const t of findUntaughtTermsInPacks([...lower, pack])) {
    if (t.level !== pack.level) continue;
    problems.push({
      code: 'untaught-term',
      where: `${t.unitId}.${t.lessonId}.${t.exerciseId}`,
      message: `evalúa «${t.term}», que no enseña esta lección, una anterior ni un nivel inferior publicado`,
    });
  }
  if (options.audioKeys) {
    for (const [key, s] of neededPackAudio(pack)) {
      if (!options.audioKeys.has(key)) {
        problems.push({
          code: 'audio-missing',
          where: `audio: ${s.text}`,
          message: `falta la grabación de «${s.text}» (${s.speed}${s.voice ? `, voz ${s.voice}` : ''})`,
        });
      }
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, pack };
}
