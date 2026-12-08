import { describe, expect, it } from 'vitest';
import { collectPairTexts } from './audio';
import {
  READING_MIN_COVERAGE,
  ReadingTextSchema,
  readingCoverage,
  readingExercises,
} from './reading';
import { CourseSchema, MinimalPairSchema, MinimalPairsSchema, PAIR_CONTRASTS } from './schema';
import {
  seedAchievements,
  seedCourse,
  seedDialogues,
  seedPairs,
  seedReadings,
  seedUnits,
} from './seed';
import { findUntaughtTerms, normalizeTerm } from './teach';

// Fórmula de la versión heredada: 3 lecciones de 10 ejercicios con desfases 0, 7 y 14.
const DESFASES = [0, 7, 14];
const UNIDADES = ['u-saludos', 'u-comida', 'u-familia', 'u-viajes', 'u-trabajo'];

describe('semilla: unidades', () => {
  it('son las 5 unidades de la versión heredada, en orden', () => {
    expect(seedUnits.map((u) => u.id)).toEqual(UNIDADES);
    expect(seedUnits.map((u) => u.name)).toEqual([
      'Saludos',
      'Comida',
      'Familia',
      'Viajes',
      'Trabajo',
    ]);
  });

  it.each(UNIDADES)(
    '%s tiene 20 ejercicios con los seis tipos y la mezcla de la versión heredada',
    (id) => {
      const u = seedUnits.find((x) => x.id === id)!;
      expect(u.exercises).toHaveLength(20);
      const porTipo = (t: string) => u.exercises.filter((e) => e.type === t).length;
      expect({
        mc: porTipo('mc'),
        order: porTipo('order'),
        write: porTipo('write'),
        match: porTipo('match'),
        listen: porTipo('listen'),
        speak: porTipo('speak'),
      }).toEqual({
        mc: 5,
        order: 4,
        write: 4,
        match: 2,
        listen: 3,
        speak: 2,
      });
    },
  );

  it.each(UNIDADES)(
    '%s tiene 3 lecciones de 10 ejercicios iguales a las de la versión heredada',
    (id) => {
      const u = seedUnits.find((x) => x.id === id)!;
      const ids = u.exercises.map((e) => e.id);
      expect(u.lessons.map((l) => l.id)).toEqual([`${id}-l1`, `${id}-l2`, `${id}-l3`]);
      u.lessons.forEach((leccion, j) => {
        const esperado = Array.from({ length: 10 }, (_, n) => ids[(DESFASES[j]! + n) % ids.length]);
        expect(leccion.exerciseIds).toEqual(esperado);
      });
    },
  );

  it('los 100 ejercicios tienen ids distintos', () => {
    const todos = seedUnits.flatMap((u) => u.exercises);
    expect(todos).toHaveLength(100);
    expect(new Set(todos.map((e) => e.id)).size).toBe(100);
  });

  it('elegir, ordenar y escribir traen explicación; los demás tipos no la tuvieron en la versión heredada', () => {
    const todos = seedUnits.flatMap((u) => u.exercises);
    const conExplicacion = (tipos: string[]) => todos.filter((e) => tipos.includes(e.type));
    expect(conExplicacion(['mc', 'order', 'write'])).toHaveLength(65);
    expect(conExplicacion(['mc', 'order', 'write']).every((e) => (e.tip ?? '').length > 0)).toBe(
      true,
    );
    expect(conExplicacion(['listen', 'match', 'speak']).every((e) => e.tip === undefined)).toBe(
      true,
    );
  });

  it('conserva vocabulario de ejemplo de cada unidad', () => {
    const respuesta = (id: string, i: number) => {
      const e = seedUnits.find((u) => u.id === id)!.exercises[i]!;
      return e.type === 'mc' ? e.options[e.answerIndex]!.text : '';
    };
    expect(respuesta('u-saludos', 0)).toBe('Hello');
    expect(respuesta('u-comida', 0)).toBe('Apple');
    expect(respuesta('u-familia', 0)).toBe('Mother');
    expect(respuesta('u-viajes', 0)).toBe('Airport');
    expect(respuesta('u-trabajo', 0)).toBe('Office');
  });
});

describe('semilla: temas de Nova', () => {
  it('son 12, en el orden del camino, con 8 turnos y respuestas aceptadas', () => {
    expect(seedDialogues.map((d) => d.id)).toEqual([
      't-presentarse',
      't-pedir-comida',
      't-hablar-de-la-familia',
      't-planear-un-viaje',
      't-aeropuerto-y-migracion',
      't-hotel-y-alojamiento',
      't-direcciones-y-transporte',
      't-emergencias-y-salud',
      't-conocer-a-alguien',
      't-hablar-del-trabajo',
      't-rutina-diaria',
      't-como-nativo',
    ]);
    expect([...new Set(seedDialogues.map((d) => d.unitId))]).toEqual(UNIDADES);
    for (const d of seedDialogues) {
      expect(d.turns).toHaveLength(8);
      for (const t of d.turns) expect(t.accepted.length).toBeGreaterThan(0);
    }
  });

  it('conservan las condiciones especiales de la versión heredada', () => {
    const presentarse = seedDialogues.find((d) => d.id === 't-presentarse')!;
    expect(presentarse.turns[0]!.rejectWords).toContain('tired');
    expect(presentarse.turns[3]!.requiredPattern).toContain('twenty');
    const familia = seedDialogues.find((d) => d.id === 't-hablar-de-la-familia')!;
    expect(familia.turns[4]!.requiredPattern).toBe('(big|small|large|little)');
  });
});

describe('semilla: logros', () => {
  it('son los 14 de la versión heredada, en su orden', () => {
    expect(seedAchievements.map((a) => a.id)).toEqual([
      'first',
      'streak3',
      'streak7',
      'xp100',
      'xp500',
      'perfect',
      'unit1',
      'unit3',
      'unit5',
      'nova',
      'c50',
      'gems200',
      'goal',
      'timed',
    ]);
  });

  it('cada condición es una estadística de la lista cerrada con su umbral', () => {
    const condicion = (id: string) => seedAchievements.find((a) => a.id === id)!.condition;
    expect(condicion('first')).toEqual({ stat: 'lessons', atLeast: 1 });
    expect(condicion('streak7')).toEqual({ stat: 'streak', atLeast: 7 });
    expect(condicion('unit5')).toEqual({ stat: 'unitsCompleted', atLeast: 5 });
    expect(condicion('goal')).toEqual({ stat: 'dailyGoalReached', atLeast: 1 });
    expect(condicion('timed')).toEqual({ stat: 'timedBest', atLeast: 10 });
  });
});

describe('semilla: curso completo', () => {
  it('valida con todas sus referencias cruzadas', () => {
    expect(CourseSchema.safeParse(seedCourse).success).toBe(true);
    expect(seedCourse).toMatchObject({ schemaVersion: 1, from: 'es', to: 'en', level: 'A1-A2' });
  });

  it('un tema que apunta a una unidad inexistente invalida el curso', () => {
    const roto = { ...seedCourse, dialogues: [{ ...seedDialogues[0]!, unitId: 'u-no-existe' }] };
    expect(CourseSchema.safeParse(roto).success).toBe(false);
  });

  it('ids repetidos de unidad, tema o logro invalidan el curso', () => {
    expect(
      CourseSchema.safeParse({ ...seedCourse, units: [...seedCourse.units, seedCourse.units[0]!] })
        .success,
    ).toBe(false);
    expect(
      CourseSchema.safeParse({ ...seedCourse, dialogues: [...seedDialogues, seedDialogues[0]!] })
        .success,
    ).toBe(false);
    expect(
      CourseSchema.safeParse({
        ...seedCourse,
        achievements: [...seedAchievements, seedAchievements[0]!],
      }).success,
    ).toBe(false);
  });
});

describe('semilla: enseñanza previa', () => {
  const lecciones = seedUnits.flatMap((u) => u.lessons);

  it('las 15 lecciones traen sus tarjetas', () => {
    expect(lecciones).toHaveLength(15);
    for (const l of lecciones) expect(l.teach?.length, l.id).toBeGreaterThan(0);
  });

  it('ninguna lección evalúa algo que ella o una anterior no enseñan', () => {
    expect(findUntaughtTerms(seedUnits, { requireTeach: true })).toEqual([]);
  });

  it('ninguna palabra o frase se enseña dos veces en el curso', () => {
    const vistas = lecciones.flatMap((l) => l.teach ?? []).map((c) => normalizeTerm(c.en));
    expect(new Set(vistas).size).toBe(vistas.length);
  });
});

describe('semilla: pares mínimos', () => {
  it('son unos 26, sin ids repetidos, con los tres contrastes del informe', () => {
    expect(seedPairs.length).toBeGreaterThanOrEqual(26);
    expect(new Set(seedPairs.map((p) => p.id)).size).toBe(seedPairs.length);
    expect(new Set(seedPairs.map((p) => p.contrast))).toEqual(new Set(PAIR_CONTRASTS));
  });

  it('cada par tiene id con prefijo pair- y dos palabras distintas', () => {
    for (const p of seedPairs) {
      expect(p.id.startsWith('pair-')).toBe(true);
      expect(p.a.en.toLowerCase()).not.toBe(p.b.en.toLowerCase());
    }
  });

  it('la validación rechaza palabras iguales, ids repetidos y ids sin prefijo', () => {
    const par = seedPairs[0]!;
    expect(MinimalPairSchema.safeParse({ ...par, b: { ...par.a } }).success).toBe(false);
    expect(MinimalPairsSchema.safeParse([par, par]).success).toBe(false);
    expect(MinimalPairSchema.safeParse({ ...par, id: 'berry-very' }).success).toBe(false);
    expect(MinimalPairSchema.safeParse({ ...par, contrast: 'th-d' }).success).toBe(false);
  });

  it('las palabras de los pares entran al audio pregrabado', () => {
    const textos = collectPairTexts(seedPairs).map((s) => s.text);
    expect(textos).toContain('sheep');
    expect(textos).toContain('very');
    expect(collectPairTexts(seedPairs).every((s) => s.speed === 'normal')).toBe(true);
  });
});

describe('semilla: lectura corta', () => {
  it('cada texto usa al menos el 95 % de palabras ya enseñadas hasta su unidad', () => {
    for (const text of seedReadings) {
      const { ratio, unknown } = readingCoverage(text, seedUnits);
      expect(
        ratio,
        `${text.id}: palabras sin enseñar ${unknown.join(', ')}`,
      ).toBeGreaterThanOrEqual(READING_MIN_COVERAGE);
    }
  });

  it('hay textos para cada unidad, de 3 a 6 líneas y con 2 o 3 preguntas', () => {
    expect(new Set(seedReadings.map((t) => t.unitId))).toEqual(new Set(seedUnits.map((u) => u.id)));
    for (const t of seedReadings) {
      expect(t.lines.length).toBeGreaterThanOrEqual(3);
      expect(t.lines.length).toBeLessThanOrEqual(6);
      expect(t.questions.length).toBeGreaterThanOrEqual(2);
      expect(t.questions.length).toBeLessThanOrEqual(3);
    }
  });

  it('la respuesta correcta no siempre es la primera opción', () => {
    const posiciones = new Set(seedReadings.flatMap((t) => t.questions.map((q) => q.answerIndex)));
    expect(posiciones.size).toBeGreaterThan(1);
  });

  it('las preguntas se convierten en ejercicios con id propio y la línea citada', () => {
    const ejercicios = seedReadings.flatMap(readingExercises);
    expect(new Set(ejercicios.map((e) => e.id)).size).toBe(ejercicios.length);
    expect(ejercicios.every((e) => e.type === 'mc' && e.id.startsWith('read-'))).toBe(true);
    expect(ejercicios[0]).toMatchObject({
      quote: 'Hello! My name is Ana.',
      prompt: '¿Cómo se llama quien habla primero?',
    });
  });

  it('la validación rechaza opciones repetidas', () => {
    const base = seedReadings[0]!;
    const q = base.questions[0]!;
    expect(
      ReadingTextSchema.safeParse({
        ...base,
        questions: [
          { ...q, options: [q.options[0], q.options[0]], answerIndex: 0 },
          base.questions[1],
        ],
      }).success,
    ).toBe(false);
  });

  it('la validación rechaza una pregunta a una línea inexistente y un texto fuera de rango', () => {
    const base = seedReadings[0]!;
    expect(
      ReadingTextSchema.safeParse({
        ...base,
        questions: [{ ...base.questions[0], line: 9 }, base.questions[1]],
      }).success,
    ).toBe(false);
    expect(ReadingTextSchema.safeParse({ ...base, lines: ['uno', 'dos'] }).success).toBe(false);
    expect(ReadingTextSchema.safeParse({ ...base, id: 'saludos-1' }).success).toBe(false);
  });

  it('la cobertura detecta una palabra sin enseñar', () => {
    const base = seedReadings[0]!;
    const { ratio, unknown } = readingCoverage(
      { ...base, lines: ['Hello zebra giraffe okapi', 'Hello', 'Hello'] },
      seedUnits,
    );
    expect(unknown).toEqual(['zebra', 'giraffe', 'okapi']);
    expect(ratio).toBeLessThan(READING_MIN_COVERAGE);
  });
});

describe('semilla: textos en inglés del modo inmersión', () => {
  /** Opciones que no se traducen porque son nombres propios. */
  const NOMBRES_PROPIOS = new Set(['Sofía', 'Ana', 'Luis']);

  it('las unidades traen nombre y descripción en inglés', () => {
    for (const u of seedUnits) {
      expect(u.en?.name, u.id).toBeTruthy();
      expect(u.en?.description, u.id).toBeTruthy();
    }
  });

  it('todo enunciado y toda explicación de ejercicio tienen su inglés, con la misma palabra citada', () => {
    const cita = (s: string) => /"([^"]+)"/.exec(s)?.[1];
    for (const e of seedUnits.flatMap((u) => u.exercises)) {
      if (e.tip !== undefined) expect(e.tipEn, e.id).toBeTruthy();
      if (e.type !== 'mc') continue;
      expect(e.promptEn, e.id).toBeTruthy();
      expect(cita(e.promptEn!), e.id).toBe(cita(e.prompt));
    }
  });

  it('las opciones de las unidades son respuestas en inglés o glosas: no llevan traducción', () => {
    for (const e of seedUnits.flatMap((u) => u.exercises)) {
      if (e.type === 'mc') for (const o of e.options) expect(o.textEn, e.id).toBeUndefined();
    }
  });

  it('los temas de Nova traen título y pistas en inglés con la misma frase modelo', () => {
    for (const d of seedDialogues) {
      expect(d.en?.title, d.id).toBeTruthy();
      for (const t of d.turns) {
        expect(t.en?.hint, `${d.id}: ${t.hint}`).toBeTruthy();
        expect(/"[^"]+"/.exec(t.en!.hint)?.[0]).toBe(/"[^"]+"/.exec(t.hint)?.[0]);
      }
    }
  });

  it('los logros traen nombre y descripción en inglés', () => {
    for (const a of seedAchievements) {
      expect(a.en?.name, a.id).toBeTruthy();
      expect(a.en?.description, a.id).toBeTruthy();
    }
  });

  it('las lecturas traen título, preguntas y opciones en inglés, salvo nombres propios', () => {
    for (const text of seedReadings) {
      expect(text.en?.title, text.id).toBeTruthy();
      for (const q of text.questions) {
        expect(q.en?.prompt, `${text.id}: ${q.prompt}`).toBeTruthy();
        if (q.options.every((o) => NOMBRES_PROPIOS.has(o))) continue;
        expect(q.en?.options, `${text.id}: ${q.prompt}`).toHaveLength(q.options.length);
        expect(new Set(q.en!.options).size).toBe(q.options.length);
      }
    }
  });

  it('las preguntas de lectura llevan su inglés al ejercicio de repaso', () => {
    const [primera, segunda] = readingExercises(seedReadings[0]!);
    expect(primera).toMatchObject({ promptEn: seedReadings[0]!.questions[0]!.en!.prompt });
    expect(primera?.type === 'mc' && primera.options.every((o) => o.textEn === undefined)).toBe(
      true,
    );
    expect(segunda?.type === 'mc' && segunda.options.map((o) => o.textEn)).toEqual(
      seedReadings[0]!.questions[1]!.en!.options,
    );
  });
});
