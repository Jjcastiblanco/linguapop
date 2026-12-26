import { describe, expect, it } from 'vitest';
import { audioKey, collectSpokenTexts } from './audio';
import {
  buildPackContent,
  buildTestLevelPacks,
  findUntaughtTermsInPacks,
  LevelPackSchema,
  neededPackAudio,
  validatePack,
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

const BASE = 'https://proyecto.supabase.co/storage/v1/object/public/audio/';

/** A2 con un ejercicio que evalúa «Good night», enseñado solo en A1. */
function a2ConPalabraDeA1() {
  const [a1, a2] = packs();
  const enseñadoEnA1 = a1!.units[0]!.lessons[0]!.teach![4]!.en;
  const unidad = a2!.units[0]!;
  const leccion = unidad.lessons.find((l) => l.teach)!;
  unidad.exercises.push({
    id: `${unidad.id}-x1`,
    type: 'write',
    es: 'x',
    en: enseñadoEnA1,
    alternatives: [],
    skill: 'write',
  });
  leccion.exerciseIds.push(`${unidad.id}-x1`);
  return {
    a1: a1!,
    a2: a2!,
    term: enseñadoEnA1,
    where: `${unidad.id}.${leccion.id}.${unidad.id}-x1`,
  };
}

describe('neededPackAudio y buildPackContent', () => {
  it('el audio del paquete es lo que dicen sus unidades, por clave', () => {
    const [a1] = buildTestLevelPacks();
    const esperado = collectSpokenTexts(a1!.units).map((s) => audioKey(s.text, s.speed, s.voice));
    expect([...neededPackAudio(a1!).keys()].sort()).toEqual([...new Set(esperado)].sort());
  });

  it('agrega el audio calculado y nunca el que traiga el paquete', () => {
    const [a1] = packs();
    const conAudio = {
      ...a1!,
      audio: { baseUrl: 'https://otro.example/', keys: ['0123456789abcd'] },
    };
    const audio = { baseUrl: BASE, keys: ['abcdef0123456'] };
    expect(buildPackContent(conAudio, audio).audio).toEqual(audio);
    expect(buildPackContent(conAudio, null)).not.toHaveProperty('audio');
    expect(buildPackContent(conAudio, { baseUrl: BASE, keys: [] })).not.toHaveProperty('audio');
    expect(buildPackContent(a1!, null)).toEqual(a1);
  });

  it('el esquema acepta el audio opcional y rechaza uno mal formado', () => {
    const [a1] = packs();
    const audio = { baseUrl: BASE, keys: ['abcdef0123456'] };
    expect(LevelPackSchema.parse({ ...a1!, audio }).audio).toEqual(audio);
    expect(issues({ ...a1!, audio: { baseUrl: 'http://x/', keys: [] } })[0]?.path).toEqual([
      'audio',
      'baseUrl',
    ]);
  });
});

describe('validatePack', () => {
  it('los paquetes de prueba son válidos y lo validado se puede guardar tal cual', () => {
    const [a1, a2] = buildTestLevelPacks();
    const r1 = validatePack(a1, { audioKeys: new Set(neededPackAudio(a1!).keys()) });
    expect(r1).toEqual({ ok: true, pack: a1 });
    expect(validatePack(a2, { lowerPacks: [a1!] }).ok).toBe(true);
  });

  it('un campo desconocido no llega a lo validado', () => {
    const [a1] = packs();
    (a1!.units[0]!.exercises[0] as Record<string, unknown>).extra = 1;
    const r = validatePack(a1);
    expect(r.ok && r.pack.units[0]!.exercises[0]).not.toHaveProperty('extra');
  });

  it('un ejercicio sin habilidad se reporta con la ruta por ids', () => {
    const [a1] = packs();
    const unidad = a1!.units[1]!;
    const e = unidad.exercises[2]! as { id: string; skill?: string };
    delete e.skill;
    const r = validatePack(a1);
    expect(r.ok).toBe(false);
    expect(r.ok ? [] : r.problems).toContainEqual({
      code: 'pack-schema',
      where: `units.${unidad.id}.exercises.${e.id}.skill`,
      message: `el ejercicio ${e.id} debe declarar su habilidad`,
    });
  });

  it('sin A1 publicado, una palabra enseñada solo en A1 se reporta en A2', () => {
    const { a1, a2, term, where } = a2ConPalabraDeA1();
    const sin = validatePack(a2);
    expect(sin.ok ? [] : sin.problems).toEqual([
      expect.objectContaining({
        code: 'untaught-term',
        where,
        message: expect.stringContaining(term),
      }),
    ]);
    expect(validatePack(a2, { lowerPacks: [a1] }).ok).toBe(true);
  });

  it('solo cuentan los niveles inferiores, y no reporta los problemas de ellos', () => {
    const { a2 } = a2ConPalabraDeA1();
    const conZebra = (pack: LevelPack, enseña: boolean) => {
      const unidad = pack.units[0]!;
      const leccion = unidad.lessons.find((l) => l.teach)!;
      if (enseña) leccion.teach!.push({ en: 'Zebra crossing', es: 'Paso de cebra' });
      unidad.exercises.push({
        id: `${unidad.id}-x9`,
        type: 'write',
        es: 'x',
        en: 'Zebra crossing',
        alternatives: [],
        skill: 'write',
      });
      leccion.exerciseIds.push(`${unidad.id}-x9`);
      return pack;
    };
    // Un A1 viejo que enseña la palabra no cuenta como «inferior» del A1 nuevo: es su mismo nivel.
    const viejo = conZebra(packs()[0]!, true);
    const nuevo = conZebra(packs()[0]!, false);
    expect(validatePack(viejo).ok).toBe(true);
    const r = validatePack(nuevo, { lowerPacks: [viejo] });
    expect(
      r.ok ? [] : r.problems.map((p) => [p.code, p.message.includes('Zebra crossing')]),
    ).toEqual([['untaught-term', true]]);
    // Un inferior con un término sin enseñar no hace fallar al superior.
    expect(validatePack(a2, { lowerPacks: [nuevo] }).ok).toBe(true);
  });

  it('un id de unidad que ya existe en un nivel inferior se reporta', () => {
    const [a1, a2] = packs();
    const repetido = a1!.units[0]!.id;
    const unidad = a2!.units[0]!;
    const viejo = unidad.id;
    const cambiar = (id: string) =>
      id.startsWith(`${viejo}-`) ? repetido + id.slice(viejo.length) : id;
    unidad.id = repetido;
    for (const e of unidad.exercises) e.id = cambiar(e.id);
    for (const l of unidad.lessons) {
      l.id = cambiar(l.id);
      l.exerciseIds = l.exerciseIds.map(cambiar);
    }
    for (const d of a2!.dialogues) if (d.unitId === viejo) d.unitId = repetido;
    expect(validatePack(a2).ok).toBe(true);
    const r = validatePack(a2, { lowerPacks: [a1!] });
    expect(r.ok ? [] : r.problems.filter((p) => p.code === 'unit-id-collision')).toEqual([
      expect.objectContaining({ where: `units.${repetido}` }),
    ]);
  });

  it('un consejo sin inglés se reporta con su ejercicio; los de un nivel inferior no', () => {
    const [a1, a2] = packs();
    const unidad = a1!.units[0]!;
    const e = unidad.exercises.find((x) => x.tip)!;
    delete e.tipEn;
    const r = validatePack(a1);
    expect(r.ok ? [] : r.problems.map((p) => [p.code, p.where])).toEqual([
      ['missing-translation', `${unidad.id}.${e.id}`],
    ]);
    expect(validatePack(a2, { lowerPacks: [a1!] }).ok).toBe(true);
  });

  it('con las claves de audio, lo que no tiene grabación se reporta', () => {
    const [a1] = buildTestLevelPacks();
    const claves = new Set(neededPackAudio(a1!).keys());
    const una = [...claves][0]!;
    claves.delete(una);
    const r = validatePack(a1, { audioKeys: claves });
    expect(r.ok ? [] : r.problems.map((p) => p.code)).toEqual(['audio-missing']);
  });
});
