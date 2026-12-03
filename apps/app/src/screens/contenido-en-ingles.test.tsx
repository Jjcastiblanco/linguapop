// @vitest-environment jsdom
import { seedCourse, seedReadings } from '@linguapop/content';
import type { PendingEvent } from '@linguapop/domain';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setInterfaceLanguage } from '../i18n';
import { SALUDOS, cursoConLeccion } from '../test/curso-de-prueba';
import { crearServicios, memoria, relojFalso, renderApp } from '../test/helpers';

const INMERSION: PendingEvent = { type: 'settings_changed@1', payload: { immersion: true } };
const leccion = (n: number): PendingEvent => ({
  type: 'session_completed@1',
  payload: {
    mode: 'lesson',
    unitId: 'u-saludos',
    lessonId: `u-saludos-l${n}`,
    correct: 10,
    wrong: 0,
    answered: 10,
    durationSec: 60,
    outOfHearts: false,
  },
});
const fallo = (exerciseId: string): PendingEvent => ({
  type: 'exercise_answered@1',
  payload: { exerciseId, correct: false, mode: 'lesson' },
});

async function abrir(
  ruta: string,
  eventos: PendingEvent[],
  ids?: readonly string[],
  diasDespues = 0,
) {
  const clock = relojFalso();
  const speech = {
    capabilities: () => ({ canSpeak: true, canListen: false }),
    speak: vi.fn(async () => true),
    listen: vi.fn(async () => ({ kind: 'unavailable', reason: 'unsupported' }) as const),
    cancel: vi.fn(),
  };
  const services = await crearServicios({
    storage: memoria().storage,
    clock,
    random: { next: () => 0.4 },
    speech,
    ...(ids ? { course: cursoConLeccion(ids) } : {}),
  });
  if (eventos.length) await services.progress.getState().record(eventos);
  clock.avanzar(diasDespues * 86_400_000);
  return { services, speech, ...renderApp(services, ruta) };
}

const LOGRO = seedCourse.achievements.find((a) => a.id === 'first')!;
const SALUDOS_U = seedCourse.units[0]!;
const MC = SALUDOS_U.exercises.find((e) => e.id === SALUDOS.mc[0])!;
const TEXTO = seedReadings.find((t) => t.id === 'read-saludos-1')!;

afterEach(() => setInterfaceLanguage('es'));

describe('contenido del curso con el modo inmersión', () => {
  it('Perfil muestra los logros en inglés', async () => {
    await abrir('/perfil', [INMERSION]);
    expect(screen.getByText('First step')).toBeInTheDocument();
    expect(screen.getByText('Complete your first lesson')).toBeInTheDocument();
    expect(screen.queryByText(LOGRO.name)).toBeNull();
  });

  it('Aprender muestra el nombre y la descripción de la unidad en inglés', async () => {
    await abrir('/aprender', [INMERSION]);
    expect(screen.getByRole('heading', { name: 'Greetings' })).toBeInTheDocument();
    expect(screen.getByText('Introduce yourself and say hello')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Saludos' })).toBeNull();
  });

  it('una lección muestra el enunciado y su explicación en inglés; la opción en inglés se sigue diciendo', async () => {
    const { speech } = await abrir('/leccion/u-saludos/u-saludos-l1', [INMERSION], [MC.id]);
    expect(screen.getByText('How do you say "Hola"?')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Hello/ }));
    // La detección de «Cómo se dice» lee el español: la opción elegida se pronuncia igual.
    expect(speech.speak).toHaveBeenCalledWith('Hello');
    await userEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(
      screen.getByText(/"Hello" is the most common greeting in English\./),
    ).toBeInTheDocument();
  });

  it('el repaso de una pregunta de lectura lleva el prefijo, la pregunta y las opciones en inglés', async () => {
    // Una pregunta de lectura fallada vuelve al día siguiente en «Repaso de hoy».
    await abrir(
      '/aprender',
      [INMERSION, leccion(1), leccion(2), leccion(3), fallo(`${TEXTO.id}-q2`)],
      undefined,
      1,
    );
    await userEvent.click(screen.getByRole('button', { name: /Today's review/ }));
    expect(
      await screen.findByText(
        'In the text: «Good morning, Ana. Nice to meet you.» What time of day do they greet each other?',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /In the morning/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Por la mañana/ })).toBeNull();
    // Al fallar, la respuesta correcta también sale en inglés.
    await userEvent.click(screen.getByRole('button', { name: /At night/ }));
    const check = screen.queryByRole('button', { name: 'Check' });
    if (check) await userEvent.click(check);
    const panel = (await screen.findByText('Correct answer:')).parentElement!;
    expect(panel).toHaveTextContent('In the morning');
    expect(panel).not.toHaveTextContent('Por la mañana');
  });

  it('Lectura corta muestra el título, las preguntas y las opciones en inglés', async () => {
    await abrir('/practicar/lectura', [INMERSION, leccion(1), leccion(2), leccion(3)]);
    expect(screen.getByTestId(`read-${TEXTO.id}`)).toHaveTextContent('You meet Ana');
    await userEvent.click(screen.getByTestId(`read-${TEXTO.id}`));
    expect(screen.getByRole('heading', { name: 'You meet Ana' })).toBeInTheDocument();
    expect(
      screen.getByText('What is the name of the person who speaks first?'),
    ).toBeInTheDocument();
    // Los nombres propios no se traducen.
    await userEvent.click(screen.getByRole('button', { name: 'Sofía' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('What time of day do they greet each other?')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'At night' }));
    expect(screen.getByRole('status')).toHaveTextContent('The answer was «In the morning»');
  });
});

describe('contenido del curso sin el modo inmersión', () => {
  it('todo sigue en español', async () => {
    await abrir('/perfil', []);
    expect(screen.getByText(LOGRO.name)).toBeInTheDocument();
    expect(screen.queryByText('First step')).toBeNull();
  });

  it('la lección, la unidad y la lectura siguen en español', async () => {
    const lec = await abrir('/leccion/u-saludos/u-saludos-l1', [], [MC.id]);
    expect(screen.getByText(MC.type === 'mc' ? MC.prompt : '')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Hello/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Comprobar' }));
    expect(
      screen.getByText(new RegExp(MC.tip!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))),
    ).toBeInTheDocument();
    lec.unmount();

    const learn = await abrir('/aprender', []);
    expect(screen.getByRole('heading', { name: 'Saludos' })).toBeInTheDocument();
    learn.unmount();

    await abrir('/practicar/lectura', [leccion(1), leccion(2), leccion(3)]);
    const tarjeta = screen.getByTestId(`read-${TEXTO.id}`);
    expect(within(tarjeta).getByText(TEXTO.title)).toBeInTheDocument();
  });
});
