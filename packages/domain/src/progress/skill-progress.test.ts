import {
  EXERCISE_SKILLS,
  buildTestLevelPacks,
  clipExercises,
  type ExerciseSkill,
  type Unit,
} from '@linguapop/content';
import { describe, expect, it } from 'vitest';
import { exercisesOfLesson } from '../lesson/lesson-list';
import { foldEvents } from './fold';
import type { ExamScores } from '../ports';
import {
  EXAM_REINFORCE_MAX,
  SKILL_PASS_PERCENT,
  examReinforce,
  reinforceText,
  skillReport,
  toReinforce,
} from './skill-progress';
import { initialProgress, type ProgressState } from './state';
import { TEST_CONTEXT as ctx, evento } from './test-support';

const a1 = buildTestLevelPacks()[0]!;
const units: Unit[] = a1.units;

/** Las preguntas de los clips del nivel: cuentan como escucha. */
const CLIPS = a1.units.flatMap((u) => (u.clips ?? []).flatMap(clipExercises));

/** Ids de una habilidad en el nivel, sin repetir: los de sus lecciones y, en escucha, los de clips. */
function idsOf(skill: ExerciseSkill): string[] {
  const out: string[] = [];
  for (const u of units)
    for (const l of u.lessons)
      for (const e of exercisesOfLesson(u, l))
        if ((e.skill ?? '') === skill && !out.includes(e.id)) out.push(e.id);
  if (skill === 'listen') out.push(...CLIPS.map((e) => e.id));
  return out;
}

let minuto = 0;
const at = () => {
  minuto += 1;
  const h = String(10 + Math.floor(minuto / 60)).padStart(2, '0');
  return `2026-10-27T${h}:${String(minuto % 60).padStart(2, '0')}:00.000Z`;
};
const resp = (
  exerciseId: string,
  correct: boolean,
  extra: { mode?: 'lesson' | 'review'; skipped?: boolean; typed?: boolean } = {},
) => {
  const { mode = 'lesson', ...rest } = extra;
  return evento('exercise_answered@1', { exerciseId, correct, mode, ...rest }, at());
};

const conLecciones = (s: ProgressState, done: Record<string, number>): ProgressState => ({
  ...s,
  lessonsDone: done,
});

describe('avance por habilidad de un nivel', () => {
  it('sin progreso: las cuatro en 0 %, sin empezar y por debajo de la marca', () => {
    const r = skillReport(units, initialProgress());
    for (const k of EXERCISE_SKILLS) {
      expect(r[k]).toMatchObject({ percent: 0, learned: 0, started: false, weak: true });
      expect(r[k].total).toBe(idsOf(k).length);
    }
  });

  it('el denominador son todos los ejercicios de la habilidad del nivel', () => {
    const listen = idsOf('listen');
    const n = Math.ceil(listen.length * 0.7);
    const s = foldEvents(
      listen.slice(0, n).map((id) => resp(id, true)),
      ctx,
    );
    const bar = skillReport(units, s).listen;
    expect(bar).toMatchObject({
      learned: n,
      total: listen.length,
      started: true,
      percent: Math.floor((100 * n) / listen.length),
    });
    expect(bar.weak).toBe(bar.percent < SKILL_PASS_PERCENT);
    expect(skillReport(units, s).read.started).toBe(false);
  });

  it('por encima de la marca no es débil', () => {
    const listen = idsOf('listen');
    const s = foldEvents(
      listen.map((id) => resp(id, true)),
      ctx,
    );
    expect(skillReport(units, s).listen).toMatchObject({ percent: 100, weak: false });
  });

  it('olvido: fallar en el repaso un ejercicio de escucha baja la barra', () => {
    const listen = idsOf('listen');
    const hechos = listen.map((id) => resp(id, true));
    const antes = skillReport(units, foldEvents(hechos, ctx)).listen.percent;
    const despues = skillReport(
      units,
      foldEvents([...hechos, resp(listen[0]!, false, { mode: 'review' })], ctx),
    ).listen.percent;
    expect(despues).toBeLessThan(antes);
  });

  it('un fallo cuenta como empezado aunque no haya aprendidos', () => {
    const s = foldEvents([resp(idsOf('write')[0]!, false)], ctx);
    expect(skillReport(units, s).write).toMatchObject({ started: true, percent: 0, weak: true });
  });

  it('habla escrita: cuenta como respondida pero no sube la barra; en voz alta sí', () => {
    const speak = idsOf('speak');
    const escrita = foldEvents([resp(speak[0]!, true, { typed: true })], ctx);
    expect(skillReport(units, escrita).speak).toMatchObject({ learned: 0, started: true });
    const voz = foldEvents(
      [resp(speak[0]!, true, { typed: true }), resp(speak[0]!, true, { mode: 'review' })],
      ctx,
    );
    expect(skillReport(units, voz).speak.learned).toBe(1);
  });

  it('habla omitida no sube la barra ni la empieza', () => {
    const s = foldEvents([resp(idsOf('speak')[0]!, true, { skipped: true })], ctx);
    expect(skillReport(units, s).speak).toMatchObject({ learned: 0, started: false });
  });

  it('una habilidad sin ejercicios queda en 0 con total 0', () => {
    const sinHabla = units.map((u) => ({
      ...u,
      exercises: u.exercises.filter((e) => e.skill !== 'speak'),
    }));
    expect(skillReport(sinHabla, initialProgress()).speak).toMatchObject({
      total: 0,
      percent: 0,
      started: false,
    });
  });
});

describe('qué reforzar', () => {
  it('lista los ejercicios de la habilidad fallados y pendientes, con su texto', () => {
    const listen = idsOf('listen');
    const s = foldEvents(
      [resp(listen[1]!, false), resp(listen[0]!, true), resp(idsOf('write')[0]!, false)],
      ctx,
    );
    const lista = toReinforce(units, s, 'listen');
    expect(lista.map((i) => i.exercise.id)).toEqual([listen[1]]);
    expect(lista[0]).toMatchObject({ reason: 'error', text: reinforceText(lista[0]!.exercise) });
    // Acertado en el repaso deja de estar.
    const repasado = foldEvents(
      [resp(listen[1]!, false), resp(listen[1]!, true, { mode: 'review' })],
      ctx,
    );
    expect(toReinforce(units, repasado, 'listen')).toEqual([]);
  });

  it('sin pendientes, vacía', () => {
    expect(toReinforce(units, initialProgress(), 'read')).toEqual([]);
  });

  it('el texto: la frase en inglés, la opción correcta o el primer par', () => {
    const all = units.flatMap((u) => u.exercises);
    const mc = all.find((e) => e.type === 'mc');
    const match = all.find((e) => e.type === 'match');
    const write = all.find((e) => e.type === 'write');
    if (mc?.type === 'mc') expect(reinforceText(mc)).toBe(mc.options[mc.answerIndex]!.text);
    if (match?.type === 'match') expect(reinforceText(match)).toBe(match.pairs[0]!.en);
    if (write?.type === 'write') expect(reinforceText(write)).toBe(write.en);
  });

  it('habla: omitidos de lecciones hechas y escritos van «por practicar en voz alta»', () => {
    const u = units[0]!;
    const l0 = exercisesOfLesson(u, u.lessons[0]!).filter((e) => e.skill === 'speak');
    const escrito = idsOf('speak').find((id) => !l0.some((e) => e.id === id))!;
    expect(l0.length).toBeGreaterThan(0);
    expect(escrito).toBeDefined();
    const s = conLecciones(
      foldEvents(
        [
          ...l0.map((e) => resp(e.id, true, { skipped: true })),
          resp(escrito, true, { typed: true }),
        ],
        ctx,
      ),
      { [u.id]: 1 },
    );
    const lista = toReinforce(units, s, 'speak');
    expect(lista.every((i) => i.reason === 'voice')).toBe(true);
    expect(lista.map((i) => i.exercise.id).sort()).toEqual(
      [...l0.map((e) => e.id), escrito].sort(),
    );
    // Los de lecciones aún no hechas y sin responder no aparecen.
    expect(toReinforce(units, conLecciones(initialProgress(), {}), 'speak')).toEqual([]);
  });

  it('habla: un fallo va primero como error, sin repetirse como voz', () => {
    const speak = idsOf('speak');
    const s = foldEvents([resp(speak[1]!, true, { typed: true }), resp(speak[0]!, false)], ctx);
    const lista = toReinforce(units, s, 'speak');
    expect(lista.map((i) => [i.exercise.id, i.reason])).toEqual([
      [speak[0], 'error'],
      [speak[1], 'voice'],
    ]);
  });
});

describe('refuerzos tras reprobar el examen', () => {
  const notas = (n: Partial<ExamScores>): ExamScores => ({
    read: 100,
    listen: 100,
    write: 100,
    speak: 100,
    total: 70,
    ...n,
  });
  const falladas = (ids: string[]) =>
    foldEvents(
      ids.map((id) => resp(id, false)),
      ctx,
    );
  const ids = (l: ReturnType<typeof examReinforce>) => l.map((i) => i.exercise.id);

  it('la más baja sin errores pendientes y la otra con ellos: salen los de la otra', () => {
    const read = idsOf('read').slice(0, 2);
    const lista = examReinforce(units, falladas(read), notas({ listen: 20, read: 50 }));
    expect(ids(lista)).toEqual(read);
    expect(lista.every((i) => i.reason === 'error')).toBe(true);
  });

  it('errores de la nota más baja a la más alta, hasta 3, y nada de las que no faltaron', () => {
    const [read, listen, write] = [idsOf('read'), idsOf('listen'), idsOf('write')];
    const s = falladas([write[0]!, ...read.slice(0, 2), ...listen.slice(0, 2)]);
    const lista = examReinforce(units, s, notas({ listen: 20, read: 50 }));
    expect(ids(lista)).toEqual([listen[0], listen[1], read[0]]);
  });

  it('con 1 error pendiente sale 1, sin completar', () => {
    const [uno] = idsOf('read');
    expect(ids(examReinforce(units, falladas([uno!]), notas({ read: 50 })))).toEqual([uno]);
  });

  it('sin errores: lo aún no aprendido de las que faltaron, en el orden del nivel', () => {
    const read = idsOf('read');
    const s = foldEvents([resp(read[0]!, true)], ctx);
    const lista = examReinforce(units, s, notas({ read: 50 }));
    expect(ids(lista)).toEqual(read.slice(1, 1 + EXAM_REINFORCE_MAX));
    expect(lista.every((i) => i.reason === 'new' && i.text !== '')).toBe(true);
    const dos = examReinforce(units, initialProgress(), notas({ read: 50, listen: 20 }));
    const orden = units.flatMap((u) => u.lessons.flatMap((l) => exercisesOfLesson(u, l)));
    expect(ids(dos)).toEqual(
      [
        ...new Set(
          orden.filter((e) => e.skill === 'read' || e.skill === 'listen').map((e) => e.id),
        ),
      ].slice(0, EXAM_REINFORCE_MAX),
    );
  });

  it('no repite un texto: sin errores sale una vez y se completa con otros no aprendidos', () => {
    const lista = examReinforce(units, initialProgress(), notas({ read: 50 }));
    const textos = lista.map((i) => i.text);
    expect(textos[0]).toBe('Hello');
    expect(lista).toHaveLength(EXAM_REINFORCE_MAX);
    expect(new Set(textos).size).toBe(EXAM_REINFORCE_MAX);
  });

  it('no repite un texto entre los errores, ni completa con no aprendidos', () => {
    const hello = units
      .flatMap((u) => u.exercises)
      .filter((e) => idsOf('read').includes(e.id) && reinforceText(e) === 'Hello')
      .map((e) => e.id);
    expect(hello.length).toBeGreaterThan(1);
    const lista = examReinforce(units, falladas(hello), notas({ read: 50 }));
    expect(lista.map((i) => i.text)).toEqual(['Hello']);
  });

  it('solo faltó el total: la de nota más baja', () => {
    const lista = examReinforce(
      units,
      initialProgress(),
      notas({ read: 70, listen: 65, write: 72, speak: 73 }),
    );
    expect(ids(lista)).toEqual(idsOf('listen').slice(0, EXAM_REINFORCE_MAX));
  });

  it('sin micrófono se omite el habla; todo aprendido, vacío', () => {
    const soloHabla = notas({ speak: 20 });
    expect(examReinforce(units, initialProgress(), soloHabla).length).toBeGreaterThan(0);
    expect(examReinforce(units, initialProgress(), soloHabla, { speak: false })).toEqual([]);
    const aprendidas = foldEvents(
      idsOf('read').map((id) => resp(id, true)),
      ctx,
    );
    expect(examReinforce(units, aprendidas, notas({ read: 50 }))).toEqual([]);
  });
});

describe('preguntas de clips en la escucha', () => {
  const ID = CLIPS[0]!.id;
  const con = (...eventos: ReturnType<typeof resp>[]) => foldEvents(eventos, ctx);

  it('un acierto sube la barra; un fallo no, aunque ya tenga lugar en el repaso', () => {
    expect(skillReport(units, con(resp(ID, true))).listen).toMatchObject({
      learned: 1,
      started: true,
    });
    const fallada = con(resp(ID, false));
    expect(fallada.reviews[ID]).toBeDefined();
    expect(skillReport(units, fallada).listen).toMatchObject({ learned: 0, started: true });
    const repasada = con(resp(ID, false), resp(ID, true, { mode: 'review' }));
    expect(skillReport(units, repasada).listen.learned).toBe(1);
  });

  it('lo fallado se puede reforzar y se nombra con su línea en inglés', () => {
    const [item] = toReinforce(units, con(resp(ID, false)), 'listen');
    expect(item).toMatchObject({ reason: 'error', exercise: { id: ID } });
    expect(item!.text).toBe('Good morning! Yes, I am. My name is Mark.');
  });

  it('tras reprobar el examen, una pregunta de clip sin responder no sale suelta', () => {
    const deLecciones = idsOf('listen').filter((id) => !id.startsWith('clip-'));
    const s = con(...deLecciones.map((id) => resp(id, true)));
    const scores: ExamScores = { read: 90, listen: 40, write: 90, speak: 90, total: 77 };
    expect(examReinforce(units, s, scores)).toEqual([]);
  });
});
