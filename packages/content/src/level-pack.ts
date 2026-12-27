import { z } from 'zod';
import {
  RemoteAudioSchema,
  audioKey,
  collectSpokenTexts,
  inBritish,
  type Accent,
  type RemoteAudio,
  type SpokenText,
} from './audio';
import {
  CLIP_QUESTIONS_MAX,
  CLIP_QUESTIONS_MIN,
  ClipSchema,
  clipAccent,
  clipGlosses,
  clipTokens,
  collectClipTexts,
  type Clip,
} from './clip';
import {
  AchievementSchema,
  DialogueTopicSchema,
  LEVELS,
  UnitShape,
  checkUnit,
  type Exercise,
  type ExerciseSkill,
  type Level,
  type Unit,
} from './schema';
import saludosA1 from '../seed/level-units/saludos.json';
import { seedAchievements, seedClips, seedDialogues, seedUnits, seedVideos } from './seed';
import { findUntaughtTerms, type UntaughtTerm } from './teach';
import { missingUnitTranslations } from './translations';
import { RESERVED_EXERCISE_PREFIXES } from './validate';
import { VideoSchema, collectVideoTexts, videoIssues, type Video } from './video';

/** Ejercicio de un paquete: la habilidad es obligatoria (AD-35). */
export type LevelPackExercise = Exercise & { skill: ExerciseSkill };

/** Unidad de un paquete: declara su nivel (AD-18) y la habilidad de cada ejercicio. */
export type LevelPackUnit = Omit<Unit, 'level' | 'exercises'> & {
  level: Level;
  exercises: LevelPackExercise[];
  /** Clips para escuchar; una app anterior los ignora. */
  clips?: Clip[];
  /** Videos de YouTube para mirar; una app anterior los ignora. */
  videos?: Video[];
};

/** La unidad de un paquete: la del curso más sus clips y videos, cada uno tras una lección de la unidad. */
const PackUnitSchema = UnitShape.extend({
  clips: z.array(ClipSchema).max(10).optional(),
  videos: z.array(VideoSchema).max(5).optional(),
}).superRefine((unit, ctx) => {
  checkUnit(unit, ctx);
  for (const [list, name] of [
    ['clips', 'clip'],
    ['videos', 'video'],
  ] as const) {
    const ids = new Set<string>();
    unit[list]?.forEach((item, i) => {
      const issue = (message: string, field: string) =>
        ctx.addIssue({ code: 'custom', message, path: [list, i, field] });
      if (ids.has(item.id)) issue(`id de ${name} repetido: ${item.id}`, 'id');
      ids.add(item.id);
      if (!item.id.startsWith(`${unit.id}-`)) {
        issue(`el id ${item.id} debe empezar por ${unit.id}-`, 'id');
      }
      if (!unit.lessons.some((l) => l.id === item.afterLessonId)) {
        issue(
          `el ${name} ${item.id} va tras una lección inexistente: ${item.afterLessonId}`,
          'afterLessonId',
        );
      }
    });
  }
});

const RawLevelPackSchema = z.object({
  schemaVersion: z.literal(2),
  from: z.literal('es'),
  to: z.literal('en'),
  level: z.enum(LEVELS),
  units: z.array(PackUnitSchema).min(1),
  dialogues: z.array(DialogueTopicSchema),
  achievements: z.array(AchievementSchema),
  /** El audio que el paquete publica aparte de lo empaquetado en la app (aditivo). */
  audio: RemoteAudioSchema.optional(),
  /** Lo mismo con acento británico: va aparte para que solo lo baje quien lo elige (aditivo). */
  audioGb: RemoteAudioSchema.optional(),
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
 * trabajo), más los clips y videos de prueba (`seed/clips.json`,
 * `seed/videos.json`), que el curso v1 no lleva. Los logros cuentan estadísticas globales, así que van en A1, que todos tienen.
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
        ...(seedClips[u.id] ? { clips: seedClips[u.id] } : {}),
        ...(seedVideos[u.id] ? { videos: seedVideos[u.id] } : {}),
      })),
      dialogues: seedDialogues.filter((d) => unitIds.has(d.unitId)),
      achievements: withAchievements ? seedAchievements : [],
    });
  });
}

/**
 * Unidades escritas para un nivel, con sus clips y videos, por el id de la unidad de siempre a la que
 * reemplazan allí. El curso v1 no cambia. Sus ejercicios llevan ids propios: en el progreso de una
 * persona un mismo id no puede ser dos ejercicios distintos.
 */
const levelUnits: ReadonlyMap<string, unknown> = new Map([[saludosA1.id, saludosA1]]);

/**
 * Los paquetes que publica `pnpm contenido --nivel`: los de prueba, con las unidades que ya se
 * escribieron para su nivel. Los de prueba quedan como estaban porque de ellos dependen las pruebas.
 */
export const buildLevelPacks = (): LevelPack[] =>
  buildTestLevelPacks().map((pack) =>
    LevelPackSchema.parse({ ...pack, units: pack.units.map((u) => levelUnits.get(u.id) ?? u) }),
  );

const packClips = (pack: Pick<LevelPack, 'units'>): Clip[] =>
  pack.units.flatMap((u) => u.clips ?? []);

const byKey = (texts: readonly SpokenText[]): Map<string, SpokenText> =>
  new Map(texts.map((s) => [audioKey(s.text, s.speed, s.voice), s]));

/**
 * El audio de los clips y de las frases de los videos del paquete, por clave. Se publica siempre con el paquete, aunque una línea
 * coincida con algo empaquetado en la app: así la app sabe si el clip entero está en el dispositivo.
 */
export const neededClipAudio = (
  pack: Pick<LevelPack, 'units'>,
  accent: Accent = 'us',
): Map<string, SpokenText> =>
  byKey([
    ...collectClipTexts(packClips(pack), accent),
    ...collectVideoTexts(
      pack.units.flatMap((u) => u.videos ?? []),
      accent,
    ),
  ]);

/** Todo lo que el paquete dice con las voces de la app, clips incluidos, por clave (sin repetidos). */
export function neededPackAudio(
  pack: Pick<LevelPack, 'units'>,
  accent: Accent = 'us',
): Map<string, SpokenText> {
  const course = collectSpokenTexts(pack.units);
  return new Map([
    ...byKey(accent === 'gb' ? inBritish(course) : course),
    ...neededClipAudio(pack, accent),
  ]);
}

/**
 * El objeto que se guarda como borrador de un nivel: el paquete con el audio calculado aparte. Un
 * `audio` o `audioGb` que ya traiga el paquete nunca se cuela; sin claves no se escriben.
 */
export function buildPackContent(
  pack: LevelPack,
  audio: RemoteAudio | null,
  audioGb: RemoteAudio | null = null,
): Record<string, unknown> {
  const { audio: _previo, audioGb: _previoGb, ...rest } = pack;
  void [_previo, _previoGb];
  return {
    ...rest,
    ...(audio && audio.keys.length > 0 ? { audio } : {}),
    ...(audioGb && audioGb.keys.length > 0 ? { audioGb } : {}),
  };
}

export type PackProblemCode =
  | 'pack-schema'
  | 'reserved-prefix'
  | 'unit-id-collision'
  | 'untaught-term'
  | 'audio-missing'
  | 'missing-translation'
  | 'clip-voice'
  | 'clip-gloss'
  | 'clip-accent'
  | 'clip-question'
  | 'video';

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

/** Lo que un clip debe cumplir para publicarse: una voz por acento para cada hablante, todas las glosas y sus preguntas. */
function clipProblems(pack: LevelPack): PackProblem[] {
  const problems: PackProblem[] = [];
  for (const unit of pack.units) {
    for (const clip of unit.clips ?? []) {
      const where = `${unit.id}.${clip.id}`;
      for (const speaker of clip.speakers) {
        for (const [accent, voice] of [
          ['us', speaker.voice],
          ['gb', speaker.voiceGb],
        ] as const) {
          const name = accent === 'us' ? 'estadounidense' : 'británica';
          if (voice !== undefined && !clipAccent(voice)) {
            problems.push({
              code: 'clip-voice',
              where: `${where}.${speaker.id}`,
              message: `la voz «${voice}» no existe`,
            });
          } else if (voice === undefined || clipAccent(voice) !== accent) {
            problems.push({
              code: 'clip-accent',
              where: `${where}.${speaker.id}`,
              message: `falta su voz ${name}${voice ? `: «${voice}» no lo es` : ''}`,
            });
          }
        }
      }
      const questions = clip.questions ?? [];
      if (questions.length < CLIP_QUESTIONS_MIN || questions.length > CLIP_QUESTIONS_MAX) {
        problems.push({
          code: 'clip-question',
          where,
          message: `debe traer de ${CLIP_QUESTIONS_MIN} a ${CLIP_QUESTIONS_MAX} preguntas y trae ${questions.length}`,
        });
      }
      questions.forEach((q, i) => {
        if (!q.en?.options) {
          problems.push({
            code: 'clip-question',
            where,
            message: `falta la pregunta ${i + 1} en inglés, con sus opciones (\`en\`)`,
          });
        }
      });
      const glosses = clipGlosses(clip);
      const words = new Set(
        clip.lines.flatMap((l) => clipTokens(l.en).flatMap((t) => (t.word ? [t.word] : []))),
      );
      for (const word of words) {
        if (!glosses.has(word)) {
          problems.push({ code: 'clip-gloss', where, message: `falta la glosa de «${word}»` });
        }
      }
    }
  }
  return problems;
}

/**
 * Valida un paquete antes de guardarlo o publicarlo: su esquema, que ningún ejercicio use un prefijo
 * reservado, que explicaciones y enunciados estén también en inglés, que no evalúe nada sin enseñar
 * contando lo que enseñan los niveles inferiores publicados (`lowerPacks`, uno por nivel; los de su
 * nivel o superiores se ignoran) y, si se pasan las claves de audio disponibles, que todo lo que
 * dice tenga su grabación. Los clips se revisan aparte (`clipProblems`) y sus grabaciones deben ir en
 * el `audio` del propio paquete. Con esas claves también exige la versión británica completa en
 * `audioGb`. Es pura y devuelve todos los problemas.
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
  problems.push(
    ...missingUnitTranslations(pack.units),
    ...clipProblems(pack),
    ...videoIssues(pack.units, pack.level).map((p): PackProblem => ({ code: 'video', ...p })),
  );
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
    const clipKeys = neededClipAudio(pack);
    const published = new Set(pack.audio?.keys);
    for (const [key, s] of neededPackAudio(pack)) {
      if (!options.audioKeys.has(key) || (clipKeys.has(key) && !published.has(key))) {
        problems.push({
          code: 'audio-missing',
          where: `audio: ${s.text}`,
          message: `falta la grabación de «${s.text}» (${s.speed}${s.voice ? `, voz ${s.voice}` : ''})`,
        });
      }
    }
    const british = new Set(pack.audioGb?.keys);
    for (const [key, s] of neededPackAudio(pack, 'gb')) {
      if (british.has(key)) continue;
      problems.push({
        code: 'audio-missing',
        where: `audioGb: ${s.text}`,
        message: `falta la grabación británica de «${s.text}» (${s.speed}, voz ${s.voice})`,
      });
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, pack };
}
