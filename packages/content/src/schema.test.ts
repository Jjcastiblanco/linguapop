import { describe, expect, it } from 'vitest';
import { AchievementSchema, DialogueTopicSchema, ExerciseSchema, UnitSchema } from './schema';

const mc = {
  id: 'u-demo-e01',
  type: 'mc',
  prompt: '¿Cómo se dice "Hola"?',
  options: [
    { emoji: '👋', text: 'Hello' },
    { emoji: '🌙', text: 'Good night' },
  ],
  answerIndex: 0,
};

describe('ejercicios', () => {
  it('acepta un ejemplo válido de cada tipo', () => {
    const ejemplos = [
      mc,
      {
        id: 'u-demo-e02',
        type: 'order',
        es: 'Me llamo Ana',
        en: 'My name is Ana',
        extraWords: ['am'],
      },
      { id: 'u-demo-e03', type: 'write', es: 'Buenos días', en: 'Good morning', alternatives: [] },
      {
        id: 'u-demo-e04',
        type: 'match',
        pairs: [
          { es: 'Hola', en: 'Hello' },
          { es: 'Adiós', en: 'Goodbye' },
        ],
      },
      { id: 'u-demo-e05', type: 'listen', en: 'Nice to meet you', es: 'Mucho gusto' },
      { id: 'u-demo-e06', type: 'speak', en: 'I am fine', es: 'Estoy bien', tip: 'Fine = bien.' },
    ];
    for (const e of ejemplos) expect(ExerciseSchema.safeParse(e).success, e.type).toBe(true);
  });

  it.each([
    ['tipo desconocido', { ...mc, type: 'dibujar' }],
    ['respuesta fuera de las opciones', { ...mc, answerIndex: 5 }],
    ['una sola opción', { ...mc, options: [{ emoji: '👋', text: 'Hello' }] }],
    ['texto de opción vacío', { ...mc, options: [{ emoji: '👋', text: ' ' }, mc.options[1]] }],
    ['id con mayúsculas', { ...mc, id: 'U-Demo' }],
    [
      'pares repetidos',
      {
        id: 'u-demo-e04',
        type: 'match',
        pairs: [
          { es: 'Hola', en: 'Hello' },
          { es: 'Hola', en: 'Hi' },
        ],
      },
    ],
    [
      'falta el inglés en escribir',
      { id: 'u-demo-e03', type: 'write', es: 'Hola', alternatives: [] },
    ],
  ])('rechaza: %s', (_nombre, ejercicio) => {
    expect(ExerciseSchema.safeParse(ejercicio).success).toBe(false);
  });
});

function unidadDe(n: number) {
  return {
    id: 'u-demo',
    name: 'Demo',
    emoji: '👋',
    color: '#ff8a1f',
    colorDark: '#c76200',
    description: 'Unidad de prueba',
    exercises: Array.from({ length: n }, (_, i) => ({
      id: `u-demo-e${String(i + 1).padStart(2, '0')}`,
      type: 'listen',
      en: `Phrase ${i}`,
      es: `Frase ${i}`,
    })),
    lessons: [{ id: 'u-demo-l1', exerciseIds: ['u-demo-e01', 'u-demo-e02'] }],
  };
}

describe('unidades', () => {
  it('acepta una unidad con 15 ejercicios y lecciones que apuntan a ejercicios existentes', () => {
    expect(UnitSchema.safeParse(unidadDe(15)).success).toBe(true);
  });

  it('rechaza una unidad con menos de 15 ejercicios', () => {
    expect(UnitSchema.safeParse(unidadDe(14)).success).toBe(false);
  });

  it('rechaza una lección que usa un ejercicio inexistente', () => {
    const u = unidadDe(15);
    u.lessons[0]!.exerciseIds.push('u-demo-e99');
    expect(UnitSchema.safeParse(u).success).toBe(false);
  });

  it('rechaza ids de ejercicio repetidos o de otra unidad', () => {
    const repetido = unidadDe(15);
    repetido.exercises[1]!.id = 'u-demo-e01';
    expect(UnitSchema.safeParse(repetido).success).toBe(false);
    const ajeno = unidadDe(15);
    ajeno.exercises[0]!.id = 'u-otra-e01';
    expect(UnitSchema.safeParse(ajeno).success).toBe(false);
  });
});

describe('temas de Nova y logros', () => {
  const turno = { nova: 'Hi!', accepted: ['hello'], hint: 'Di: "Hello".', comment: 'Nice.' };

  it('acepta un tema con 8 turnos y rechaza uno con 7', () => {
    const tema = (n: number) => ({
      id: 't-presentarse',
      unitId: 'u-saludos',
      title: 'Presentarse',
      emoji: '🙋',
      intro: 'Hey!',
      outro: 'Bye!',
      turns: Array.from({ length: n }, () => turno),
    });
    expect(DialogueTopicSchema.safeParse(tema(8)).success).toBe(true);
    expect(DialogueTopicSchema.safeParse(tema(7)).success).toBe(false);
  });

  it('las condiciones de logro usan solo estadísticas de la lista cerrada', () => {
    const logro = (stat: string) => ({
      id: 'a-demo',
      icon: '🎯',
      name: 'Demo',
      description: 'Demo',
      condition: { stat, atLeast: 3 },
    });
    expect(AchievementSchema.safeParse(logro('streak')).success).toBe(true);
    expect(AchievementSchema.safeParse(logro('horasDeSueno')).success).toBe(false);
  });
});

describe('textos en inglés del modo inmersión', () => {
  const unidad = () => unidadDe(15);
  const turno = { nova: 'Hi!', accepted: ['hello'], hint: 'Di: "Hello".', comment: 'Nice.' };
  const tema = (extra: object = {}, turnoExtra: object = {}) => ({
    id: 't-presentarse',
    unitId: 'u-saludos',
    title: 'Presentarse',
    emoji: '🙋',
    intro: 'Hey!',
    outro: 'Bye!',
    turns: Array.from({ length: 8 }, () => ({ ...turno, ...turnoExtra })),
    ...extra,
  });
  const logro = (extra: object = {}) => ({
    id: 'first',
    icon: '🎯',
    name: 'Primer paso',
    description: 'Completa tu primera lección',
    condition: { stat: 'lessons', atLeast: 1 },
    ...extra,
  });

  it('son opcionales: sin ellos todo sigue valiendo', () => {
    expect(UnitSchema.safeParse(unidad()).success).toBe(true);
    expect(DialogueTopicSchema.safeParse(tema()).success).toBe(true);
    expect(AchievementSchema.safeParse(logro()).success).toBe(true);
    expect(ExerciseSchema.safeParse(mc).success).toBe(true);
  });

  it('se aceptan y se conservan al validar', () => {
    const u = UnitSchema.parse({
      ...unidad(),
      en: { name: 'Demo', description: 'Test unit' },
    });
    expect(u.en).toEqual({ name: 'Demo', description: 'Test unit' });
    const e = ExerciseSchema.parse({
      ...mc,
      promptEn: 'How do you say "Hola"?',
      tip: '"Hello" es el saludo.',
      tipEn: '"Hello" is the greeting.',
      options: [{ emoji: '👋', text: 'Hola', textEn: 'Hello' }, mc.options[1]],
    });
    expect(e).toMatchObject({
      promptEn: 'How do you say "Hola"?',
      tipEn: '"Hello" is the greeting.',
      options: [{ textEn: 'Hello' }, { text: 'Good night' }],
    });
    const t = DialogueTopicSchema.parse(
      tema({ en: { title: 'Introduce yourself' } }, { en: { hint: 'Say: "Hello".' } }),
    );
    expect(t.en?.title).toBe('Introduce yourself');
    expect(t.turns[0]!.en?.hint).toBe('Say: "Hello".');
    const a = AchievementSchema.parse(
      logro({ en: { name: 'First step', description: 'Complete your first lesson' } }),
    );
    expect(a.en?.name).toBe('First step');
  });

  it('rechaza textos vacíos y objetos a medias', () => {
    expect(ExerciseSchema.safeParse({ ...mc, promptEn: ' ' }).success).toBe(false);
    expect(UnitSchema.safeParse({ ...unidad(), en: { name: 'Demo' } }).success).toBe(false);
    expect(AchievementSchema.safeParse(logro({ en: { name: 'First step' } })).success).toBe(false);
    expect(DialogueTopicSchema.safeParse(tema({ en: {} })).success).toBe(false);
  });

  it('un campo que el esquema no conoce se descarta sin error (así lee la app vieja los `en`)', () => {
    const r = AchievementSchema.safeParse(logro({ futuro: { name: 'x' } }));
    expect(r.success).toBe(true);
    expect(r.success && 'futuro' in r.data).toBe(false);
  });
});

describe('nivel de la unidad y habilidad del ejercicio (aditivos en v1)', () => {
  it('una unidad v1 con `level` y ejercicios con `skill` válidos pasa y los conserva', () => {
    const base = unidadDe(15);
    const u = UnitSchema.parse({
      ...base,
      level: 'A2',
      exercises: base.exercises.map((e) => ({ ...e, skill: 'listen' })),
    });
    expect(u.level).toBe('A2');
    expect(u.exercises.every((e) => e.skill === 'listen')).toBe(true);
    expect(ExerciseSchema.parse({ ...mc, skill: 'read' }).skill).toBe('read');
  });

  it('rechaza una habilidad o un nivel que no existen', () => {
    const skill = ExerciseSchema.safeParse({ ...mc, skill: 'grammar' });
    expect(skill.success).toBe(false);
    expect(skill.error?.issues[0]?.path).toEqual(['skill']);
    const level = UnitSchema.safeParse({ ...unidadDe(15), level: 'A3' });
    expect(level.success).toBe(false);
    expect(level.error?.issues[0]?.path).toEqual(['level']);
  });
});
