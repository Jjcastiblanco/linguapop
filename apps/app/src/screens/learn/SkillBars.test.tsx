// @vitest-environment jsdom
import {
  buildTestLevelPacks,
  clipExercises,
  type ExerciseSkill,
  type Unit,
  type UnitWithClips,
} from '@linguapop/content';
import { exercisesOfLesson, type PendingEvent } from '@linguapop/domain';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../../composition/context';
import { crearServicios, memoria, relojFalso } from '../../test/helpers';
import { SkillBars } from './SkillBars';

const A1 = buildTestLevelPacks()[0]!;
const units: Unit[] = A1.units;

/** Ids de una habilidad en el nivel, sin repetir: los de sus lecciones y, en escucha, los de clips. */
function idsOf(skill: ExerciseSkill, us: Unit[] = units): string[] {
  const out: string[] = [];
  for (const u of us)
    for (const l of u.lessons)
      for (const e of exercisesOfLesson(u, l))
        if (e.skill === skill && !out.includes(e.id)) out.push(e.id);
  if (skill === 'listen')
    for (const u of us as UnitWithClips[])
      for (const c of u.clips ?? []) out.push(...clipExercises(c).map((e) => e.id));
  return out;
}

const responder = (
  exerciseId: string,
  correct: boolean,
  extra: { mode?: 'lesson' | 'review'; typed?: boolean; skipped?: boolean } = {},
): PendingEvent => {
  const { mode = 'lesson', ...rest } = extra;
  return { type: 'exercise_answered@1', payload: { exerciseId, correct, mode, ...rest } };
};

async function abrir(
  opts: { antes?: PendingEvent[]; canListen?: boolean; unidades?: Unit[]; plan?: 'free' } = {},
) {
  const speech = {
    capabilities: () => ({ canSpeak: true, canListen: opts.canListen ?? true }),
    speak: vi.fn(async () => true),
    listen: vi.fn(),
    cancel: vi.fn(),
  };
  const services = await crearServicios({
    storage: memoria().storage,
    clock: relojFalso(),
    speech: speech as never,
  });
  const antes = [...(opts.antes ?? [])];
  if (opts.plan) antes.unshift({ type: 'settings_changed@1', payload: { plan: opts.plan } });
  if (antes.length) await services.progress.getState().record(antes);
  const router = createMemoryRouter(
    [
      { path: '/', element: <SkillBars level="A1" units={opts.unidades ?? units} /> },
      { path: '/practicar/sesion', element: <p>sesión</p> },
    ],
    { initialEntries: ['/'] },
  );
  render(
    <AppProvider services={services}>
      <RouterProvider router={router} />
    </AppProvider>,
  );
  return { services, router };
}

const barra = (skill: ExerciseSkill) => screen.getByTestId(`skill-${skill}`);

describe('barras por habilidad', () => {
  it('sin progreso: cuatro barras en 0 %, grises, con la marca de 60 %', async () => {
    await abrir();
    expect(screen.getByText('▏ 60 % para el examen')).toBeInTheDocument();
    for (const k of ['read', 'write', 'listen', 'speak'] as const) {
      expect(barra(k)).toHaveAttribute('data-tone', 'idle');
      expect(within(barra(k)).queryByRole('progressbar')).toBeNull(); // la pista es decorativa
    }
    // Orden de la maqueta: Lectura, Escucha, Escritura, Habla.
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('data-testid'))).toEqual([
      'skill-read',
      'skill-listen',
      'skill-write',
      'skill-speak',
    ]);
    expect(screen.getByRole('button', { name: 'Escucha, 0 %, sin empezar' })).toBeInTheDocument();
  });

  it('por encima de 60 %: verde; su hoja dice que no hay nada que reforzar, sin botón', async () => {
    const listen = idsOf('listen');
    await abrir({ antes: listen.map((id) => responder(id, true)) });
    expect(barra('listen')).toHaveAttribute('data-tone', 'ok');
    expect(screen.getByRole('button', { name: 'Escucha, 100 %' })).toBeInTheDocument();
    await userEvent.click(barra('listen'));
    const hoja = within(screen.getByRole('dialog'));
    expect(hoja.getByText('🎉 Nada que reforzar por ahora.')).toBeInTheDocument();
    expect(hoja.queryByRole('button', { name: 'Practicar' })).toBeNull();
  });

  it('bajo 60 % con intentos: roja; su lista abre una práctica de esa habilidad (plan gratis)', async () => {
    const listen = idsOf('listen');
    const { services, router } = await abrir({
      plan: 'free',
      antes: [responder(listen[0]!, false), responder(idsOf('read')[0]!, false)],
    });
    expect(barra('listen')).toHaveAttribute('data-tone', 'weak');
    await userEvent.click(screen.getByRole('button', { name: 'Escucha, 0 %, por reforzar' }));
    const hoja = within(screen.getByRole('dialog', { name: 'Qué reforzar: Escucha' }));
    const ej = A1.units.flatMap((u) => u.exercises).find((e) => e.id === listen[0])!;
    expect(hoja.getByText((ej as { en: string }).en)).toBeInTheDocument();
    await userEvent.click(hoja.getByRole('button', { name: 'Practicar' }));
    expect(router.state.location.pathname).toBe('/practicar/sesion');
    const sesion = services.lesson.getState().lesson!;
    expect(sesion.config.mode).toBe('review');
    expect(sesion.config.exercises.map((e) => e.id)).toEqual([listen[0]]);
  });

  it('bajo 60 % sin pendientes: pide seguir con las lecciones, sin botón', async () => {
    await abrir({ antes: [responder(idsOf('listen')[0]!, true)] });
    expect(barra('listen')).toHaveAttribute('data-tone', 'weak');
    await userEvent.click(barra('listen'));
    const hoja = within(screen.getByRole('dialog'));
    expect(hoja.getByText('Sigue con las lecciones de A1 para subirla.')).toBeInTheDocument();
    expect(hoja.queryByRole('button', { name: 'Practicar' })).toBeNull();
  });

  it('el olvido baja la barra al fallar en el repaso', async () => {
    const listen = idsOf('listen');
    const { services } = await abrir({ antes: listen.map((id) => responder(id, true)) });
    expect(screen.getByRole('button', { name: 'Escucha, 100 %' })).toBeInTheDocument();
    await act(() =>
      services.progress.getState().record([responder(listen[0]!, false, { mode: 'review' })]),
    );
    const after = Number(/(\d+) %/.exec(barra('listen').getAttribute('aria-label')!)![1]);
    expect(after).toBeLessThan(100);
  });

  it('habla escrita: la barra no sube y aparece «por practicar en voz alta» con «Practicar»', async () => {
    const speak = idsOf('speak');
    await abrir({ antes: [responder(speak[0]!, true, { typed: true })] });
    expect(screen.getByRole('button', { name: 'Habla, 0 %, por reforzar' })).toBeInTheDocument();
    await userEvent.click(barra('speak'));
    const hoja = within(screen.getByRole('dialog'));
    expect(hoja.getByText('Por practicar en voz alta')).toBeInTheDocument();
    expect(hoja.getByRole('button', { name: 'Practicar' })).toBeInTheDocument();
  });

  it('sin micrófono: la hoja de habla dice el motivo y no tiene «Practicar»', async () => {
    const speak = idsOf('speak');
    await abrir({ canListen: false, antes: [responder(speak[0]!, true, { typed: true })] });
    await userEvent.click(barra('speak'));
    const hoja = within(screen.getByRole('dialog'));
    expect(hoja.getByText(/no se puede usar el micrófono/)).toBeInTheDocument();
    expect(hoja.queryByRole('button', { name: 'Practicar' })).toBeNull();
  });

  it('una habilidad sin ejercicios: gris, «Sin ejercicios aún», sin hoja', async () => {
    const sinHabla = units.map((u) => ({
      ...u,
      exercises: u.exercises.filter((e) => e.skill !== 'speak'),
    }));
    await abrir({ unidades: sinHabla });
    expect(barra('speak')).toHaveAttribute('data-tone', 'idle');
    expect(barra('speak').tagName).not.toBe('BUTTON');
    expect(within(barra('speak')).getByText('Sin ejercicios aún')).toBeInTheDocument();
    expect(
      screen.getByRole('progressbar', { name: 'Habla, sin ejercicios aún' }),
    ).toBeInTheDocument();
  });
});
