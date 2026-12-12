import type { Lesson, Unit } from '@linguapop/content';
import { seedCourse } from '@linguapop/content';
import { describe, expect, it } from 'vitest';
import { foldEvents } from './fold';
import { lessonPercent } from './lesson-progress';
import { initialProgress } from './state';
import { TEST_CONTEXT as ctx, evento } from './test-support';

const unit = seedCourse.units[0]! as Unit;
const lesson = unit.lessons[0]! as Lesson;
const ids = lesson.exerciseIds.filter((id) => !unit.exercises.find((e) => e.id === id)?.retired);

const respuesta = (exerciseId: string, correct: boolean, mode: 'lesson' | 'review', at: string) =>
  evento('exercise_answered@1', { exerciseId, correct, mode }, at);

describe('porcentaje de avance de una lección', () => {
  it('sin respuestas es 0', () => {
    expect(lessonPercent(unit, lesson, initialProgress())).toBe(0);
  });

  it('todos acertados es 100; un fallo en el repaso lo baja y acertarlo lo devuelve', () => {
    const lecc = ids.map((id, i) =>
      respuesta(id, true, 'lesson', `2026-10-27T10:00:${String(i).padStart(2, '0')}.000Z`),
    );
    const hecha = foldEvents(lecc, ctx);
    expect(lessonPercent(unit, lesson, hecha)).toBe(100);

    const olvido = foldEvents(
      [...lecc, respuesta(ids[0]!, false, 'review', '2026-10-28T10:00:00.000Z')],
      ctx,
    );
    expect(lessonPercent(unit, lesson, olvido)).toBe(
      Math.round((100 * (ids.length - 1)) / ids.length),
    );
    expect(olvido.reviews[ids[0]!]?.due).toBe('2026-10-29'); // vuelve a +1 día

    const recupera = foldEvents(
      [
        ...lecc,
        respuesta(ids[0]!, false, 'review', '2026-10-28T10:00:00.000Z'),
        respuesta(ids[0]!, true, 'review', '2026-10-29T10:00:00.000Z'),
      ],
      ctx,
    );
    expect(lessonPercent(unit, lesson, recupera)).toBe(100);
  });

  it('un error en la lección cuenta como pendiente hasta acertarlo en el repaso', () => {
    const s = foldEvents(
      ids.map((id, i) =>
        respuesta(id, i !== 0, 'lesson', `2026-10-27T10:00:${String(i).padStart(2, '0')}.000Z`),
      ),
      ctx,
    );
    expect(lessonPercent(unit, lesson, s)).toBeLessThan(100);
  });

  it('un ejercicio omitido (sin micrófono) no cuenta: la lección llega a 100', () => {
    const omitido = evento(
      'exercise_answered@1',
      { exerciseId: ids[0]!, correct: false, mode: 'lesson', skipped: true },
      '2026-10-27T10:00:00.000Z',
    );
    const s = foldEvents(
      [
        omitido,
        ...ids
          .slice(1)
          .map((id, i) =>
            respuesta(id, true, 'lesson', `2026-10-27T10:01:${String(i).padStart(2, '0')}.000Z`),
          ),
      ],
      ctx,
    );
    expect(s.reviews[ids[0]!]).toBeUndefined();
    expect(lessonPercent(unit, lesson, s)).toBe(100);
  });
});
