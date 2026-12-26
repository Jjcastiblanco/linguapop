// @vitest-environment jsdom
import { readingExercises, seedCourse, seedReadings, type Exercise } from '@linguapop/content';
import type { ListenResult, PendingEvent } from '@linguapop/domain';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setInterfaceLanguage } from '../i18n';
import { SALUDOS, cursoConLeccion } from '../test/curso-de-prueba';
import {
  crearServicios,
  interruptorFingido,
  memoria,
  relojFalso,
  renderApp,
} from '../test/helpers';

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
const UNIDAD = [1, 2, 3].map(leccion);
const LECCION = '/leccion/u-saludos/u-saludos-l1';
const MC = seedCourse.units[0]!.exercises.find((e) => e.id === SALUDOS.mc[0]) as Extract<
  Exercise,
  { type: 'mc' }
>;
const SPEAK = 'u-saludos-e08';
const TEXTO = seedReadings.find((t) => t.id === 'read-saludos-1')!;

async function abrir(
  ruta: string,
  o: {
    eventos?: PendingEvent[];
    ids?: readonly string[];
    curriculo?: boolean;
    oidos?: ListenResult[];
    lecturas?: typeof seedReadings;
    /** Sesión suelta ya iniciada, como las que abre Practicar. */
    sesion?: { mode: 'practice' | 'test'; exercises: Exercise[] };
  } = {},
) {
  const oidos = [...(o.oidos ?? [])];
  const services = await crearServicios({
    storage: memoria().storage,
    clock: relojFalso(),
    random: { next: () => 0.4 },
    speech: {
      capabilities: () => ({ canSpeak: true, canListen: oidos.length > 0 }),
      speak: vi.fn(async () => true),
      listen: vi.fn(async () => oidos.shift() ?? ({ kind: 'silence' } as const)),
      cancel: vi.fn(),
    },
    featureFlags: interruptorFingido(o.curriculo ?? true),
    ...(o.ids ? { course: cursoConLeccion(o.ids) } : {}),
    ...(o.lecturas ? { readings: o.lecturas } : {}),
  });
  if (o.eventos?.length) await services.progress.getState().record(o.eventos);
  if (o.sesion) services.lesson.getState().start({ ...o.sesion, plan: 'free', hearts: 5 });
  return { services, ...renderApp(services, ruta) };
}

const chips = () => screen.queryAllByRole('button', { name: '¿Qué quiere decir?' });
const chipDe = (el: HTMLElement) => within(el).getByRole('button', { name: '¿Qué quiere decir?' });
const panel = () => screen.getByText(/^💡/).parentElement!;

afterEach(() => setInterfaceLanguage('es'));

describe('«¿Qué quiere decir?» en la lección', () => {
  it('con inmersión, el consejo sale en inglés y el chip abre y cierra su español', async () => {
    const { services } = await abrir(LECCION, { eventos: [INMERSION], ids: [MC.id] });
    await userEvent.click(screen.getByRole('button', { name: /Hello/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Check' }));
    const eventos = services.progress.getState().events.length;
    expect(panel()).toHaveTextContent(MC.tipEn!);
    expect(panel()).not.toHaveTextContent(MC.tip!);
    const chip = chipDe(panel());
    expect(chip).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(chip);
    expect(chip).toHaveAttribute('aria-expanded', 'true');
    expect(within(panel()).getByTestId('meaning-es')).toHaveTextContent(MC.tip!);
    await userEvent.click(chip);
    expect(within(panel()).queryByTestId('meaning-es')).toBeNull();
    // Es solo consulta: no registra nada.
    expect(services.progress.getState().events).toHaveLength(eventos);
  });

  it('con inmersión, el enunciado y la instrucción tienen chip antes de responder', async () => {
    await abrir(LECCION, { eventos: [INMERSION], ids: [MC.id] });
    await userEvent.click(chipDe(screen.getByTestId('bubble')));
    expect(screen.getByTestId('bubble')).toHaveTextContent('Elige la traducción correcta');
    expect(screen.queryByText(MC.prompt)).toBeNull();
    await userEvent.click(chips()[1]!);
    expect(screen.getByText(MC.prompt)).toBeInTheDocument();
  });

  it('sin inmersión las explicaciones salen en español y sin chip', async () => {
    await abrir(LECCION, { ids: [MC.id] });
    await userEvent.click(screen.getByRole('button', { name: /Hello/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Comprobar' }));
    expect(panel()).toHaveTextContent(MC.tip!);
    expect(chips()).toHaveLength(0);
  });

  it('un consejo sin inglés sale en español y sin chip', async () => {
    const { tipEn: _sin, ...sinIngles } = MC;
    await abrir('/practicar/sesion', {
      eventos: [INMERSION],
      sesion: { mode: 'practice', exercises: [sinIngles] },
    });
    await userEvent.click(screen.getByRole('button', { name: /Hello/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(panel()).toHaveTextContent(MC.tip!);
    expect(within(panel()).queryByRole('button')).toBeNull();
  });

  it('con inmersión, la pista del segundo intento de hablar también tiene chip', async () => {
    await abrir(LECCION, {
      eventos: [INMERSION],
      ids: [SPEAK],
      oidos: [{ kind: 'heard', alternatives: ['banana split'] }],
    });
    await userEvent.click(screen.getByRole('button', { name: 'Speak' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Check' }));
    const aviso = screen.getByTestId('speak-retry');
    expect(aviso).not.toHaveTextContent('No se entendió la frase');
    await userEvent.click(chipDe(aviso));
    expect(aviso).toHaveTextContent('¡Casi! Inténtalo otra vez. No se entendió la frase');
  });

  it('la línea citada de una lectura solo se traduce después de responder', async () => {
    const pregunta = readingExercises(TEXTO)[1]!;
    await abrir('/practicar/sesion', { sesion: { mode: 'practice', exercises: [pregunta] } });
    expect(chips()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: /Por la mañana/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Comprobar' }));
    await userEvent.click(chips()[0]!);
    expect(screen.getByTestId('meaning-es')).toHaveTextContent(TEXTO.linesEs![1]!);
  });

  it('con inmersión, el español del enunciado abierto no arrastra el de la línea al responder', async () => {
    const pregunta = readingExercises(TEXTO)[1]!;
    await abrir('/practicar/sesion', {
      eventos: [INMERSION],
      sesion: { mode: 'practice', exercises: [pregunta] },
    });
    await userEvent.click(chips().at(-1)!);
    expect(screen.getByTestId('meaning-es')).toHaveTextContent(TEXTO.questions[1]!.prompt);
    expect(screen.getByTestId('meaning-es')).not.toHaveTextContent(TEXTO.linesEs![1]!);
    await userEvent.click(screen.getByRole('button', { name: /In the morning/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.queryByTestId('meaning-es')).toBeNull();
    await userEvent.click(chips()[0]!);
    expect(screen.getByTestId('meaning-es')).toHaveTextContent(TEXTO.linesEs![1]!);
  });

  it('sin inmersión, la instrucción en inglés de la unidad 2 lleva el chip en vez de «ES»', async () => {
    const comida = seedCourse.units[1]!.exercises.find((e) => e.type === 'mc')!;
    await abrir('/practicar/sesion', { sesion: { mode: 'practice', exercises: [comida] } });
    const globo = screen.getByTestId('bubble');
    expect(globo).toHaveTextContent('Choose the correct translation');
    expect(screen.queryByRole('button', { name: 'Ver la traducción en español' })).toBeNull();
    await userEvent.click(chipDe(globo));
    expect(globo).toHaveTextContent('Elige la traducción correcta');
  });

  it('al cambiar inmersión en Perfil cambia el idioma de las explicaciones de la lección', async () => {
    const { services, unmount } = await abrir('/perfil', { ids: [MC.id] });
    await userEvent.click(screen.getByRole('switch', { name: /inmersión/i }));
    await waitFor(() =>
      expect(services.progress.getState().progress.settings.immersion).toBe(true),
    );
    unmount();
    renderApp(services, LECCION);
    await userEvent.click(screen.getByRole('button', { name: /Hello/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(panel()).toHaveTextContent(MC.tipEn!);
  });

  it('en la prueba de ubicación no hay chip ni «ES»', async () => {
    await abrir('/practicar/sesion', {
      eventos: [INMERSION],
      sesion: { mode: 'test', exercises: [MC] },
    });
    expect(screen.getByTestId('bubble')).toHaveTextContent('Choose the correct translation');
    await userEvent.click(screen.getByRole('button', { name: /Hello/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(panel()).toHaveTextContent(MC.tipEn!);
    expect(chips()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Show the Spanish translation' })).toBeNull();
  });

  it('sin el interruptor sigue el botón «ES» y no hay chip', async () => {
    await abrir(LECCION, { eventos: [INMERSION], ids: [MC.id], curriculo: false });
    expect(
      screen.getByRole('button', { name: 'Show the Spanish translation' }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Hello/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(chips()).toHaveLength(0);
  });
});

describe('«¿Qué quiere decir?» en la lectura', () => {
  const RUTA = '/practicar/lectura';
  const entrar = () => userEvent.click(screen.getByTestId(`read-${TEXTO.id}`));

  it('un chip muestra y oculta el español bajo cada línea, desde el principio', async () => {
    await abrir(RUTA, { eventos: UNIDAD });
    await entrar();
    expect(chips()).toHaveLength(1);
    expect(screen.queryByTestId('read-line-es-0')).toBeNull();
    await userEvent.click(chips()[0]!);
    TEXTO.linesEs!.forEach((es, i) =>
      expect(screen.getByTestId(`read-line-${i}`)).toHaveTextContent(es),
    );
    await userEvent.click(chips()[0]!);
    expect(screen.queryByTestId('read-line-es-0')).toBeNull();
  });

  it('con inmersión, la pregunta y sus opciones también tienen chip, cerrado en cada pregunta', async () => {
    await abrir(RUTA, { eventos: [...UNIDAD, INMERSION] });
    await entrar();
    await userEvent.click(chips()[1]!);
    expect(screen.getByTestId('meaning-es')).toHaveTextContent(TEXTO.questions[0]!.prompt);
    await userEvent.click(screen.getByRole('button', { name: 'Ana' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByTestId('meaning-es')).toBeNull();
    await userEvent.click(chips()[1]!);
    expect(screen.getByTestId('meaning-es')).toHaveTextContent('Por la mañana');
  });

  it('con inmersión, el chip del texto muestra también el título en español', async () => {
    await abrir(RUTA, { eventos: [...UNIDAD, INMERSION] });
    await entrar();
    expect(screen.queryByTestId('read-title-es')).toBeNull();
    await userEvent.click(chips()[0]!);
    expect(screen.getByTestId('read-title-es')).toHaveTextContent(TEXTO.title);
  });

  it('una lectura sin traducción se lee igual, sin chip', async () => {
    const { linesEs: _sin, ...sinEspañol } = TEXTO;
    await abrir(RUTA, { eventos: UNIDAD, lecturas: [sinEspañol] });
    await entrar();
    expect(screen.getByText(TEXTO.lines[0]!)).toBeInTheDocument();
    expect(chips()).toHaveLength(0);
  });

  it('sin el interruptor no hay chip', async () => {
    await abrir(RUTA, { eventos: UNIDAD, curriculo: false });
    await entrar();
    expect(chips()).toHaveLength(0);
  });
});
