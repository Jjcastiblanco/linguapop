import { describe, expect, it } from 'vitest';
import { audioKey, collectSpokenTexts } from './audio';
import {
  buildPackContent,
  buildLevelPacks,
  buildTestLevelPacks,
  findUntaughtTermsInPacks,
  LevelPackSchema,
  neededClipAudio,
  neededPackAudio,
  validatePack,
  type LevelPack,
} from './level-pack';
import { clipAccent, clipExercises, clipSpokenLines, clipTokens, type Clip } from './clip';
import { CourseSchema, ExerciseSchema, UnitSchema, type Level } from './schema';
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

/** El paquete con las grabaciones de sus clips publicadas, como lo deja la herramienta. */
const conAudioDeClips = (pack: LevelPack): LevelPack => ({
  ...pack,
  audio: { baseUrl: BASE, keys: [...neededClipAudio(pack).keys()] },
  audioGb: { baseUrl: BASE, keys: [...neededPackAudio(pack, 'gb').keys()] },
});

describe('neededPackAudio y buildPackContent', () => {
  it('el audio del paquete es lo que dicen sus unidades, por clave', () => {
    const [a1] = buildTestLevelPacks();
    const delCurso = collectSpokenTexts(a1!.units).map((s) => audioKey(s.text, s.speed, s.voice));
    const deClips = [...neededClipAudio(a1!).keys()];
    expect(deClips).toHaveLength(17);
    expect([...neededPackAudio(a1!).keys()].sort()).toEqual(
      [...new Set([...delCurso, ...deClips])].sort(),
    );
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
    const [sinAudio, a2] = buildTestLevelPacks();
    const a1 = conAudioDeClips(sinAudio!);
    const r1 = validatePack(a1, { audioKeys: new Set(neededPackAudio(a1).keys()) });
    expect(r1).toEqual({ ok: true, pack: a1 });
    expect(validatePack(a2, { lowerPacks: [a1] }).ok).toBe(true);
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
    for (const v of unidad.videos ?? []) {
      v.id = cambiar(v.id);
      v.afterLessonId = cambiar(v.afterLessonId);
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
    const a1 = conAudioDeClips(buildTestLevelPacks()[0]!);
    const claves = new Set(neededPackAudio(a1).keys());
    const una = [...claves][0]!;
    claves.delete(una);
    const r = validatePack(a1, { audioKeys: claves });
    expect(r.ok ? [] : r.problems.map((p) => p.code)).toEqual(['audio-missing']);
  });
});

describe('clips en un paquete', () => {
  const codigos = (pack: unknown, opciones?: Parameters<typeof validatePack>[1]) => {
    const r = validatePack(pack, opciones);
    return r.ok ? [] : r.problems.map((p) => p.code);
  };
  const conClip = () => {
    const [a1] = packs();
    return { a1: a1!, clip: a1!.units[0]!.clips![0]! };
  };

  it('A1 trae dos clips y cada hablante tiene una voz por acento; el curso v1, ninguno', () => {
    const [a1] = buildTestLevelPacks();
    const acentos = a1!.units.flatMap((u) =>
      (u.clips ?? []).flatMap((c) =>
        c.speakers.map((s) => [clipAccent(s.voice), clipAccent(s.voiceGb!)]),
      ),
    );
    expect(acentos).toEqual(Array.from({ length: 4 }, () => ['us', 'gb']));
    for (const unit of seedCourse.units) expect(unit).not.toHaveProperty('clips');
  });

  it('una app vieja (la unidad sin clips) lee el paquete y los ignora', () => {
    const { a1 } = conClip();
    const leida = UnitSchema.parse(a1.units[0]);
    expect(leida).not.toHaveProperty('clips');
    expect(leida.lessons).toEqual(a1.units[0]!.lessons);
  });

  it('un paquete sin clips sigue siendo válido', () => {
    const { a1 } = conClip();
    for (const u of a1.units) delete u.clips;
    expect(codigos(a1)).toEqual([]);
  });

  it('una voz desconocida no se publica, pero la app sí puede leer el paquete', () => {
    const { a1, clip } = conClip();
    clip.speakers[0]!.voice = 'xf_futura';
    expect(codigos(a1)).toEqual(['clip-voice']);
    expect(LevelPackSchema.safeParse(a1).success).toBe(true);
  });

  it('rechaza una línea sin español y señala la palabra sin glosa', () => {
    const uno = conClip();
    uno.clip.lines[0]!.es = ' ';
    expect(codigos(uno.a1)).toEqual(['pack-schema']);
    const dos = conClip();
    dos.clip.glossary = dos.clip.glossary.filter((g) => g.en !== 'neighbor');
    const r = validatePack(dos.a1);
    expect(r.ok ? [] : r.problems).toEqual([
      {
        code: 'clip-gloss',
        where: 'u-saludos.u-saludos-c1',
        message: 'falta la glosa de «neighbor»',
      },
    ]);
  });

  it('rechaza lección anterior, hablante o id que no cuadran', () => {
    for (const romper of [
      (c: Clip) => (c.afterLessonId = 'u-saludos-l99'),
      (c: Clip) => (c.lines[0]!.speaker = 'nadie'),
      (c: Clip) => (c.id = 'otra-c1'),
      (c: Clip) => c.glossary.push({ ...c.glossary[0]! }),
      (c: Clip) => c.speakers.push({ ...c.speakers[0]! }),
    ]) {
      const { a1, clip } = conClip();
      romper(clip);
      expect(codigos(a1)).toEqual(['pack-schema']);
    }
  });

  it('el audio de un clip debe ir en el paquete, aunque la app lo traiga empaquetado', () => {
    const { a1 } = conClip();
    const audioKeys = new Set(neededPackAudio(a1).keys());
    expect(new Set(codigos(a1, { audioKeys }))).toEqual(new Set(['audio-missing']));
    expect(codigos(conAudioDeClips(a1), { audioKeys })).toEqual([]);
  });

  it('un hablante sin voz británica, o con el acento cambiado, no se publica en ningún nivel', () => {
    const sin = conClip();
    delete sin.clip.speakers[0]!.voiceGb;
    expect(codigos(sin.a1)).toEqual(['clip-accent']);
    expect(LevelPackSchema.safeParse(sin.a1).success).toBe(true); // lo ya publicado se sigue leyendo
    const cambiado = conClip();
    cambiado.clip.speakers[0]!.voice = 'bf_emma';
    cambiado.clip.speakers[0]!.voiceGb = 'af_heart';
    expect(codigos(cambiado.a1)).toEqual(['clip-accent', 'clip-accent']);
  });

  it('publicar exige de 2 a 4 preguntas, en los dos idiomas', () => {
    for (const dejar of [0, 1]) {
      const { a1, clip } = conClip();
      clip.questions = clip.questions!.slice(0, dejar);
      expect(codigos(a1)).toEqual(['clip-question']);
    }
    const sin = conClip();
    delete sin.clip.questions;
    expect(codigos(sin.a1)).toEqual(['clip-question']);
    expect(LevelPackSchema.safeParse(sin.a1).success).toBe(true);

    const cinco = conClip();
    const q = cinco.clip.questions!;
    cinco.clip.questions = [...q, ...q.slice(0, 2)];
    expect(codigos(cinco.a1)).toEqual(['clip-question']);

    const espanol = conClip();
    delete espanol.clip.questions![1]!.en;
    expect(codigos(espanol.a1)).toEqual(['clip-question']);
  });

  it('una pregunta que apunta a una línea que no existe rompe el esquema', () => {
    const { a1, clip } = conClip();
    clip.questions![0]!.line = clip.lines.length;
    expect(codigos(a1)).toEqual(['pack-schema']);
  });

  it('las preguntas de un clip son ejercicios de escucha con el audio de su línea', () => {
    const { a1, clip } = conClip();
    const ejercicios = clipExercises(clip);
    expect(ejercicios.map((e) => e.id)).toEqual([1, 2, 3].map((n) => `clip-${clip.id}-q${n}`));
    const linea = clip.lines[clip.questions![0]!.line]!;
    const quien = clip.speakers.find((s) => s.id === linea.speaker)!;
    expect(ejercicios[0]).toMatchObject({
      type: 'mc',
      skill: 'listen',
      heard: { text: linea.en, es: linea.es, voice: quien.voice, voiceGb: quien.voiceGb },
    });
    for (const e of ejercicios) expect(ExerciseSchema.parse(e)).toEqual(e);
    // Toda línea que suena en el repaso ya está en el audio publicado del paquete.
    for (const accent of ['us', 'gb'] as const) {
      const claves = neededClipAudio(a1, accent);
      for (const e of ejercicios) {
        const h = (e as { heard: { text: string; voice: string; voiceGb: string } }).heard;
        expect(claves.has(audioKey(h.text, 'normal', accent === 'us' ? h.voice : h.voiceGb))).toBe(
          true,
        );
      }
    }
    delete clip.speakers[0]!.voiceGb;
    expect(clipExercises(clip)[0]).not.toHaveProperty('heard.voiceGb');
  });

  it('un clip suena entero en un acento: sin todas las voces británicas, en americano', () => {
    const { clip } = conClip();
    const acentos = (c: Clip) =>
      new Set(clipSpokenLines(c, 'gb').map((linea) => clipAccent(linea.voice)));
    expect(acentos(clip)).toEqual(new Set(['gb']));
    delete clip.speakers[1]!.voiceGb;
    expect(acentos(clip)).toEqual(new Set(['us']));
  });

  it('parte una línea en palabras sin perder nada, con apóstrofos y sin glosa para números', () => {
    const linea = 'I’m 20, well-known… OK?';
    const partes = clipTokens(linea);
    expect(partes.map((p) => p.text).join('')).toBe(linea);
    expect(partes.flatMap((p) => p.word ?? [])).toEqual(["i'm", 'well-known', 'ok']);
  });
});

describe('paquetes que se publican', () => {
  const [a1, a2] = buildLevelPacks();
  const saludos = a1!.units[0]!;

  it('son válidos y no evalúan nada sin enseñar', () => {
    expect(validatePack(a1).ok).toBe(true);
    expect(validatePack(a2, { lowerPacks: [a1!] }).ok).toBe(true);
    expect(findUntaughtTermsInPacks([a1!, a2!])).toEqual([]);
  });

  it('llevan la unidad de saludos de A1, con el nombre de cada lección, su clip y su video', () => {
    expect(saludos.lessons).toHaveLength(6);
    expect(saludos.lessons.every((l) => l.title && l.en?.title)).toBe(true);
    expect(saludos.clips).toHaveLength(1);
    expect(saludos.videos).toHaveLength(1);
  });

  it('sus ejercicios no comparten id con los del curso de siempre', () => {
    const deSiempre = new Set(seedCourse.units.flatMap((u) => u.exercises.map((e) => e.id)));
    expect(saludos.exercises.filter((e) => deSiempre.has(e.id))).toEqual([]);
  });

  it('el clip solo dice palabras ya enseñadas en las lecciones de antes', () => {
    const clip = saludos.clips![0]!;
    const hasta = saludos.lessons.findIndex((l) => l.id === clip.afterLessonId);
    const palabras = (texts: string[]) =>
      texts.flatMap((t) => clipTokens(t).flatMap((x) => (x.word ? [x.word] : [])));
    const enseñadas = new Set(
      palabras(saludos.lessons.slice(0, hasta + 1).flatMap((l) => l.teach!.map((c) => c.en))),
    );
    const nombres = clip.speakers.map((s) => s.name.toLowerCase());
    const nuevas = palabras(clip.lines.map((l) => l.en)).filter(
      (p) => !enseñadas.has(p) && !nombres.includes(p),
    );
    expect(nuevas).toEqual([]);
  });

  it('una lección con nombre y sin su inglés se reporta', () => {
    const roto = JSON.parse(JSON.stringify(a1)) as LevelPack;
    delete roto.units[0]!.lessons[0]!.en;
    const r = validatePack(roto);
    expect(r.ok ? [] : r.problems).toEqual([
      expect.objectContaining({ code: 'missing-translation', where: 'u-saludos.u-saludos-l1' }),
    ]);
  });
});
