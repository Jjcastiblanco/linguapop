import { describe, expect, it } from 'vitest';
import {
  buildTestLevelPacks,
  findUntaughtTermsInPacks,
  LevelPackSchema,
  type LevelPack,
} from './level-pack';
import { CourseSchema } from './schema';
import { seedCourse } from './seed';

/** Copia profunda de los paquetes de prueba para romperlos en cada caso. */
function packs(): LevelPack[] {
  return JSON.parse(JSON.stringify(buildTestLevelPacks())) as LevelPack[];
}

function issues(input: unknown) {
  const r = LevelPackSchema.safeParse(input);
  expect(r.success).toBe(false);
  return r.success ? [] : r.error.issues;
}

describe('LevelPack', () => {
  it('los paquetes de prueba: A1 con 3 unidades y A2 con 2, ambos válidos', () => {
    const [a1, a2, ...resto] = buildTestLevelPacks();
    expect(resto).toHaveLength(0);
    expect(a1!.level).toBe('A1');
    expect(a1!.units.map((u) => u.id)).toEqual(['u-saludos', 'u-comida', 'u-familia']);
    expect(a2!.level).toBe('A2');
    expect(a2!.units.map((u) => u.id)).toEqual(['u-viajes', 'u-trabajo']);
    for (const p of [a1!, a2!]) {
      expect(LevelPackSchema.safeParse(p).success).toBe(true);
      expect(p.schemaVersion).toBe(2);
      for (const u of p.units) {
        expect(u.level).toBe(p.level);
        for (const e of u.exercises) expect(e.skill).toBeDefined();
      }
    }
    expect(a1!.achievements.length).toBeGreaterThan(0);
    expect(a2!.achievements).toHaveLength(0);
    const dialogos = [...a1!.dialogues, ...a2!.dialogues].map((d) => d.id).sort();
    expect(dialogos).toEqual(seedCourse.dialogues.map((d) => d.id).sort());
  });

  it('rechaza un ejercicio sin habilidad y nombra el ejercicio', () => {
    const [a1] = packs();
    const e = a1!.units[1]!.exercises[2]! as { id: string; skill?: string };
    delete e.skill;
    const found = issues(a1).find((i) => i.message.includes(e.id));
    expect(found?.path).toEqual(['units', 1, 'exercises', 2, 'skill']);
  });

  it('rechaza una unidad de otro nivel', () => {
    const [a1] = packs();
    a1!.units[2]!.level = 'A2';
    expect(issues(a1).map((i) => i.path)).toContainEqual(['units', 2, 'level']);
  });

  it('rechaza una unidad sin nivel', () => {
    const [a1] = packs();
    delete (a1!.units[0]! as { level?: string }).level;
    expect(issues(a1).map((i) => i.path)).toContainEqual(['units', 0, 'level']);
  });

  it('rechaza un diálogo que apunta a una unidad fuera del paquete', () => {
    const [a1, a2] = packs();
    a1!.dialogues.push(a2!.dialogues[0]!);
    const i = a1!.dialogues.length - 1;
    expect(issues(a1).map((x) => x.path)).toContainEqual(['dialogues', i, 'unitId']);
  });

  it('una unidad v1 con nivel y habilidades sigue valiendo en el curso v1 y los conserva', () => {
    const [a1] = packs();
    const curso = CourseSchema.parse({ ...seedCourse, units: [a1!.units[0]!], dialogues: [] });
    expect(curso.units[0]!.level).toBe('A1');
    expect(curso.units[0]!.exercises.every((e) => e.skill !== undefined)).toBe(true);
  });

  it('rechaza una habilidad inválida en el paquete y en el curso v1, en la ruta del ejercicio', () => {
    const [a1] = packs();
    (a1!.units[0]!.exercises[0] as { skill: string }).skill = 'grammar';
    const ruta = ['units', 0, 'exercises', 0, 'skill'];
    const enPaquete = issues(a1).find((i) => i.code === 'invalid_value');
    expect(enPaquete?.path).toEqual(ruta);
    const curso = CourseSchema.safeParse({ ...seedCourse, units: a1!.units, dialogues: [] });
    expect(curso.success).toBe(false);
    const enCurso = curso.success
      ? undefined
      : curso.error.issues.find((i) => i.code === 'invalid_value');
    expect(enCurso?.path).toEqual(ruta);
  });
});

describe('findUntaughtTermsInPacks', () => {
  it('los paquetes de prueba no evalúan nada sin enseñar', () => {
    expect(findUntaughtTermsInPacks(buildTestLevelPacks())).toEqual([]);
  });

  it('lo enseñado en A1 cuenta en A2; lo nunca enseñado aparece con su nivel', () => {
    const [a1, a2] = packs();
    const enseñadoEnA1 = a1!.units[0]!.lessons[0]!.teach![4]!.en; // «Good night»
    const unidad = a2!.units[0]!;
    const leccion = unidad.lessons[0]!;
    unidad.exercises.push(
      {
        id: `${unidad.id}-x1`,
        type: 'write',
        es: 'x',
        en: enseñadoEnA1,
        alternatives: [],
        skill: 'write',
      },
      {
        id: `${unidad.id}-x2`,
        type: 'write',
        es: 'x',
        en: 'Zebra crossing',
        alternatives: [],
        skill: 'write',
      },
    );
    leccion.exerciseIds.push(`${unidad.id}-x1`, `${unidad.id}-x2`);

    // Pasados en desorden: la función los ordena por nivel.
    const faltan = findUntaughtTermsInPacks([a2!, a1!]);
    expect(faltan).toEqual([
      {
        unitId: unidad.id,
        lessonId: leccion.id,
        exerciseId: `${unidad.id}-x2`,
        term: 'Zebra crossing',
        level: 'A2',
      },
    ]);
    // Sin A1, la palabra de A1 sí falta: prueba que la enseñó A1 y no A2.
    expect(findUntaughtTermsInPacks([a2!]).map((t) => t.term)).toContain(enseñadoEnA1);
  });
});
