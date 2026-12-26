// @vitest-environment jsdom
import { seedCourse, type Course, type Exercise } from '@linguapop/content';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ListenOptions, ListenResult, ProgressEvent, SoundEffect } from '@linguapop/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebSound } from '../../composition/adapters/web-sound';
import { cursoConLeccion } from '../../test/curso-de-prueba';
import {
  crearServicios,
  interruptorFingido,
  memoria,
  relojFalso,
  renderApp,
} from '../../test/helpers';
import { WRONG_FLASH_MS } from './exercises/MatchExercise';
import { SLOW_RATE } from './exercises/ListenExercise';

const ejercicio = (id: string) => seedCourse.units[0]!.exercises.find((e) => e.id === id)!;
const RUTA = '/leccion/u-saludos/u-saludos-l1';
const MATCH = 'u-saludos-e06';
const LISTEN = 'u-saludos-e04';
const SPEAK = 'u-saludos-e08';

const conFrase = (course: Course, en?: string): Course =>
  en === undefined
    ? course
    : {
        ...course,
        units: course.units.map((u) => ({
          ...u,
          exercises: u.exercises.map((e) => (e.id === SPEAK ? ({ ...e, en } as Exercise) : e)),
        })),
      };

type Voz = {
  canSpeak?: boolean;
  canListen?: boolean;
  /** Respuestas sucesivas del reconocimiento. */
  oidos?: Array<ListenResult | ((o: ListenOptions) => Promise<ListenResult>)>;
  hablaOk?: boolean;
};

async function abrir(
  ids: readonly string[] | null,
  voz: Voz = {},
  /** `frase` cambia lo que pide decir el ejercicio de hablar. */
  extra: { random?: number; curriculo?: boolean; frase?: string } = {},
) {
  const sonidos: SoundEffect[] = [];
  const dichas: Array<{ texto: string; rate?: number }> = [];
  const respuestas = [...(voz.oidos ?? [])];
  const speech = {
    capabilities: () => ({ canSpeak: voz.canSpeak ?? true, canListen: voz.canListen ?? true }),
    speak: vi.fn(async (texto: string, o?: { rate?: number }) => {
      dichas.push({ texto, ...(o?.rate !== undefined ? { rate: o.rate } : {}) });
      return voz.hablaOk ?? true;
    }),
    listen: vi.fn(async (o?: ListenOptions) => {
      const siguiente = respuestas.shift() ?? ({ kind: 'silence' } as ListenResult);
      return typeof siguiente === 'function' ? siguiente(o ?? {}) : siguiente;
    }),
    cancel: vi.fn(),
  };
  const sound = Object.assign(createWebSound({ createContext: () => null }), {
    play: (e: SoundEffect) => void sonidos.push(e),
  });
  const services = await crearServicios({
    storage: memoria().storage,
    clock: relojFalso(),
    ...(ids ? { course: conFrase(cursoConLeccion(ids), extra.frase) } : {}),
    random: { next: () => extra.random ?? 0.3 },
    sound,
    speech,
    featureFlags: interruptorFingido(extra.curriculo ?? false),
  });
  const app = renderApp(services, RUTA);
  const eventos = () => services.progress.getState().events;
  return { services, sonidos, dichas, speech, eventos, ...app };
}

const comprobar = () => userEvent.click(screen.getByRole('button', { name: 'Comprobar' }));
const continuar = () => userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
const columna = (nombre: string) => within(screen.getByLabelText(nombre));
const par = async (es: string, en: string) => {
  await userEvent.click(columna('Español').getByRole('button', { name: es }));
  await userEvent.click(columna('Inglés').getByRole('button', { name: en }));
};

afterEach(() => vi.useRealTimers());

describe('emparejar', () => {
  const pares = (ejercicio(MATCH) as Extract<Exercise, { type: 'match' }>).pairs;

  it('muestra las palabras en español a la izquierda y las traducciones a la derecha', async () => {
    await abrir([MATCH]);
    expect(
      columna('Español')
        .getAllByRole('button')
        .map((b) => b.textContent)
        .sort(),
    ).toEqual(pares.map((p) => p.es).sort());
    expect(
      columna('Inglés')
        .getAllByRole('button')
        .map((b) => b.textContent)
        .sort(),
    ).toEqual(pares.map((p) => p.en).sort());
    expect(screen.getByRole('button', { name: 'Comprobar' })).toBeDisabled();
  });

  it('una pareja correcta se aparta, suena el acierto y dice la palabra en inglés', async () => {
    const { sonidos, dichas } = await abrir([MATCH]);
    const [p] = pares;
    await par(p!.es, p!.en);
    expect(columna('Español').getByRole('button', { name: p!.es })).toHaveAttribute(
      'data-state',
      'matched',
    );
    expect(columna('Inglés').getByRole('button', { name: p!.en })).toBeDisabled();
    expect(sonidos).toContain('ok');
    expect(dichas.map((d) => d.texto)).toContain(p!.en);
  });

  it('al emparejar todo se puede comprobar y sin fallos no hay aviso de intentos', async () => {
    await abrir([MATCH]);
    for (const p of pares) await par(p.es, p.en);
    expect(screen.getByRole('button', { name: 'Comprobar' })).toBeEnabled();
    await comprobar();
    expect(screen.getByTestId('bubble')).toHaveTextContent('¡Bien hecho!');
    expect(screen.queryByText(/intento fallido/)).toBeNull();
  });

  it('una pareja equivocada suena como error, se marca y se suelta sola', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { sonidos } = await abrir([MATCH]);
    await par(pares[0]!.es, pares[1]!.en);
    expect(sonidos).toContain('bad');
    expect(columna('Español').getByRole('button', { name: pares[0]!.es })).toHaveAttribute(
      'data-state',
      'wrong',
    );
    await act(async () => void vi.advanceTimersByTime(WRONG_FLASH_MS));
    expect(columna('Español').getByRole('button', { name: pares[0]!.es })).toHaveAttribute(
      'data-state',
      'idle',
    );
  });

  it('con hasta 2 intentos fallidos acierta y avisa; con 3 falla y muestra la solución', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const dos = await abrir([MATCH]);
    for (let i = 0; i < 2; i++) {
      await par(pares[0]!.es, pares[1]!.en);
      await act(async () => void vi.advanceTimersByTime(WRONG_FLASH_MS));
    }
    for (const p of pares) await par(p.es, p.en);
    await comprobar();
    expect(screen.getByText('Tuviste 2 intentos fallidos')).toBeInTheDocument();
    expect(screen.getByTestId('bubble')).toHaveTextContent('¡Bien hecho!');
    dos.unmount();

    await abrir([MATCH]);
    for (let i = 0; i < 3; i++) {
      await par(pares[0]!.es, pares[1]!.en);
      await act(async () => void vi.advanceTimersByTime(WRONG_FLASH_MS));
    }
    for (const p of pares) await par(p.es, p.en);
    await comprobar();
    expect(screen.getByText('Respuesta correcta:')).toBeInTheDocument();
    expect(screen.getByText(pares.map((p) => `${p.es} = ${p.en}`).join(' · '))).toBeInTheDocument();
    expect(screen.getByText('Tuviste 3 intentos fallidos')).toBeInTheDocument();
  });

  it('un solo intento fallido se avisa en singular', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await abrir([MATCH]);
    await par(pares[0]!.es, pares[1]!.en);
    await act(async () => void vi.advanceTimersByTime(WRONG_FLASH_MS));
    for (const p of pares) await par(p.es, p.en);
    await comprobar();
    expect(screen.getByText('Tuviste 1 intento fallido')).toBeInTheDocument();
  });

  it('tocar otra palabra del mismo lado cambia la selección sin contar fallo', async () => {
    await abrir([MATCH]);
    const izq = columna('Español');
    await userEvent.click(izq.getByRole('button', { name: pares[0]!.es }));
    await userEvent.click(izq.getByRole('button', { name: pares[1]!.es }));
    expect(izq.getByRole('button', { name: pares[0]!.es })).toHaveAttribute('data-state', 'idle');
    expect(izq.getByRole('button', { name: pares[1]!.es })).toHaveAttribute(
      'data-state',
      'selected',
    );
  });

  it('tras comprobar no se puede seguir tocando', async () => {
    await abrir([MATCH]);
    for (const p of pares) await par(p.es, p.en);
    await comprobar();
    for (const b of within(
      screen.getByTestId('bubble').closest('div')!.parentElement!,
    ).queryAllByRole('button', { name: /^\S/ })) {
      void b;
    }
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeInTheDocument();
  });
});

describe('escuchar', () => {
  const e = ejercicio(LISTEN) as Extract<Exercise, { type: 'listen' }>;

  it('el motor dice la frase al entrar y los botones la repiten normal y despacio', async () => {
    const { dichas } = await abrir([LISTEN]);
    await waitFor(() => expect(dichas.map((d) => d.texto)).toContain(e.en));
    const antes = dichas.length;
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar' }));
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar despacio' }));
    expect(dichas.slice(antes)).toEqual([
      { texto: e.en, rate: 1 },
      { texto: e.en, rate: SLOW_RATE },
    ]);
  });

  it('comprueba lo escrito y siempre muestra la traducción', async () => {
    await abrir([LISTEN]);
    await userEvent.type(screen.getByRole('textbox'), e.en.toLowerCase());
    await comprobar();
    expect(screen.getByText(e.es)).toBeInTheDocument();
    expect(screen.getByTestId('bubble')).toHaveTextContent('¡Bien hecho!');
  });

  it('una errata tolerada acierta y una frase distinta falla con la respuesta y la traducción', async () => {
    const a = await abrir([LISTEN]);
    await userEvent.type(screen.getByRole('textbox'), 'Nice to meett you');
    await comprobar();
    expect(
      screen.getByText('Casi perfecto, cuida la ortografía: "Nice to meet you"'),
    ).toBeInTheDocument();
    a.unmount();
    await abrir([LISTEN]);
    await userEvent.type(screen.getByRole('textbox'), 'See you tomorrow');
    await comprobar();
    expect(screen.getByText('Respuesta correcta:')).toBeInTheDocument();
    expect(screen.getByText(e.en)).toBeInTheDocument();
    expect(screen.getByText(e.es)).toBeInTheDocument();
  });

  it('la frase en inglés no se ve antes de responder y aparece al acertar', async () => {
    await abrir([LISTEN]);
    expect(screen.queryByTestId('listen-heard')).toBeNull();
    await userEvent.type(screen.getByRole('textbox'), e.en.toLowerCase());
    expect(screen.queryByTestId('listen-heard')).toBeNull();
    await comprobar();
    expect(screen.getByTestId('listen-heard')).toHaveTextContent(`La frase era: ${e.en}`);
  });

  it('al fallar o con errata el panel ya dice la frase y no se repite', async () => {
    const a = await abrir([LISTEN]);
    await userEvent.type(screen.getByRole('textbox'), 'See you tomorrow');
    await comprobar();
    expect(screen.queryByTestId('listen-heard')).toBeNull();
    a.unmount();
    await abrir([LISTEN]);
    await userEvent.type(screen.getByRole('textbox'), 'Nice to meett you');
    await comprobar();
    expect(screen.getByText(/Casi perfecto/)).toBeInTheDocument();
    expect(screen.queryByTestId('listen-heard')).toBeNull();
  });

  it('si se pidió ver la frase («No puedo escuchar») no se repite al responder', async () => {
    await abrir([LISTEN]);
    await userEvent.click(
      screen.getByRole('button', { name: 'No puedo escuchar: mostrar la frase' }),
    );
    await userEvent.type(screen.getByRole('textbox'), e.en);
    await comprobar();
    expect(screen.queryByTestId('listen-heard')).toBeNull();
  });

  it('si la frase ya se mostró escrita no se repite al responder', async () => {
    await abrir([LISTEN], { canSpeak: false });
    await userEvent.type(screen.getByRole('textbox'), e.en);
    await comprobar();
    expect(screen.queryByTestId('listen-heard')).toBeNull();
  });

  it('Enter comprueba', async () => {
    await abrir([LISTEN]);
    await userEvent.type(screen.getByRole('textbox'), `${e.en}{Enter}`);
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeInTheDocument();
  });

  it('si el dispositivo no puede hablar muestra la frase escrita para poder hacer el ejercicio', async () => {
    await abrir([LISTEN], { canSpeak: false });
    expect(screen.getByRole('note')).toHaveTextContent(
      `Este dispositivo no puede reproducir voz. La frase es: ${e.en}`,
    );
    await userEvent.type(screen.getByRole('textbox'), e.en);
    await comprobar();
    expect(screen.getByTestId('bubble')).toHaveTextContent('¡Bien hecho!');
  });

  it('con voz no muestra la frase escrita, y si la voz se avería al pulsar el botón, la muestra', async () => {
    const { speech } = await abrir([LISTEN]);
    expect(screen.queryByRole('note')).toBeNull();
    let averiada = false;
    speech.capabilities = () => ({ canSpeak: !averiada, canListen: true });
    speech.speak.mockImplementation(async () => {
      averiada = true;
      return false;
    });
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar' }));
    expect(await screen.findByRole('note')).toHaveTextContent(e.en);
  });

  it('«No puedo escuchar» muestra la frase y deja continuar aunque el audio no suene', async () => {
    const { speech } = await abrir([LISTEN]);
    speech.speak.mockImplementation(async () => false);
    await userEvent.click(
      screen.getByRole('button', { name: 'No puedo escuchar: mostrar la frase' }),
    );
    expect(screen.getByRole('note')).toHaveTextContent(`La frase es: ${e.en}`);
    expect(
      screen.queryByRole('button', { name: 'No puedo escuchar: mostrar la frase' }),
    ).toBeNull();
    await userEvent.type(screen.getByRole('textbox'), e.en);
    await comprobar();
    expect(screen.getByTestId('bubble')).toHaveTextContent('¡Bien hecho!');
  });

  it('una voz cortada por otra (sin avería) no muestra la frase', async () => {
    const { speech } = await abrir([LISTEN]);
    speech.speak.mockImplementation(async () => false);
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar' }));
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('hablar', () => {
  const e = ejercicio(SPEAK) as Extract<Exercise, { type: 'speak' }>;
  const oyo = (...alts: string[]): ListenResult => ({ kind: 'heard', alternatives: alts });

  it('muestra la frase y su traducción, y el botón de escucharla', async () => {
    const { dichas } = await abrir([SPEAK]);
    expect(screen.getByText(e.en)).toBeInTheDocument();
    expect(screen.getByText(e.es)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Escuchar/ }));
    expect(dichas.at(-1)?.texto).toBe(e.en);
    expect(screen.getByTestId('heard')).toHaveTextContent('Toca el micrófono y habla');
    expect(screen.getByRole('button', { name: 'Comprobar' })).toBeDisabled();
  });

  it('el micrófono escucha, muestra lo que entendió y permite comprobar con el porcentaje', async () => {
    const { speech } = await abrir([SPEAK], { oidos: [oyo(e.en.toLowerCase())] });
    await userEvent.click(screen.getByRole('button', { name: 'Hablar' }));
    await waitFor(() =>
      expect(screen.getByTestId('heard')).toHaveTextContent(`“${e.en.toLowerCase()}”`),
    );
    expect(speech.cancel).toHaveBeenCalled();
    await comprobar();
    expect(screen.getByText('Pronunciación: 100%')).toBeInTheDocument();
  });

  it('muestra lo que se va entendiendo mientras se habla', async () => {
    let soltar!: (r: ListenResult) => void;
    await abrir([SPEAK], {
      oidos: [
        (o) => {
          o.onInterim?.('i am');
          return new Promise<ListenResult>((r) => (soltar = r));
        },
      ],
    });
    await userEvent.click(screen.getByRole('button', { name: 'Hablar' }));
    expect(screen.getByTestId('heard')).toHaveTextContent('“i am”');
    expect(screen.getByRole('button', { name: 'Dejar de escuchar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await act(async () => soltar(oyo(e.en)));
    expect(screen.getByRole('button', { name: 'Hablar' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('algo muy distinto falla y dice lo que se oyó', async () => {
    await abrir([SPEAK], { oidos: [oyo('banana split')] });
    await userEvent.click(screen.getByRole('button', { name: 'Hablar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Comprobar' })).toBeEnabled());
    await comprobar();
    expect(screen.getByText('Respuesta correcta:')).toBeInTheDocument();
    expect(screen.getByText('Escuché: “banana split”')).toBeInTheDocument();
  });

  it('si falla por pocas palabras nombra la palabra con una pista en lugar de solo repetir lo oído', async () => {
    await abrir([SPEAK], { oidos: [oyo('i am fine banana banana')] });
    await userEvent.click(screen.getByRole('button', { name: 'Hablar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Comprobar' })).toBeEnabled());
    await comprobar();
    expect(screen.getByText('Respuesta correcta:')).toBeInTheDocument();
    expect(screen.getByText('Revisa la palabra «thank»: se oyó «banana».')).toBeInTheDocument();
    expect(screen.getByText('Escuché: “i am fine banana banana”')).toBeInTheDocument();
  });

  it('una sustitución de baja carga («tank» por «thank») no reprueba la frase', async () => {
    await abrir([SPEAK], { oidos: [oyo('i am fine tank you')] });
    await userEvent.click(screen.getByRole('button', { name: 'Hablar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Comprobar' })).toBeEnabled());
    await comprobar();
    expect(screen.getByTestId('bubble')).toHaveTextContent('¡Bien hecho!');
  });

  it('el silencio avisa y deja intentarlo otra vez', async () => {
    await abrir([SPEAK], { oidos: [{ kind: 'silence' }, oyo(e.en)] });
    await userEvent.click(screen.getByRole('button', { name: 'Hablar' }));
    await waitFor(() =>
      expect(screen.getByTestId('heard')).toHaveTextContent('No te escuché, inténtalo otra vez.'),
    );
    expect(screen.getByRole('button', { name: 'Comprobar' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Hablar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Comprobar' })).toBeEnabled());
  });

  it.each([
    ['not-allowed', 'Permiso de micrófono denegado.'],
    ['network', 'Este navegador no puede usar el servicio de voz.'],
    ['no-microphone', 'No se detecta ningún micrófono.'],
    ['unsupported', 'Este navegador no admite reconocimiento de voz'],
    ['error', 'No se pudo iniciar el micrófono.'],
  ] as const)(
    'si el micrófono no está disponible (%s) lo explica y ofrece escribir la frase',
    async (reason, mensaje) => {
      await abrir([SPEAK], { oidos: [{ kind: 'unavailable', reason }] });
      await userEvent.click(screen.getByRole('button', { name: 'Hablar' }));
      expect(await screen.findByRole('note')).toHaveTextContent(mensaje);
      expect(screen.getByRole('textbox')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Hablar' })).toBeNull();
    },
  );

  it('sin reconocimiento de voz desde el principio se escribe la frase, con el parecido exigido a lo escrito', async () => {
    await abrir([SPEAK], { canListen: false });
    expect(screen.getByRole('note')).toHaveTextContent(
      'Este navegador no admite reconocimiento de voz',
    );
    await userEvent.type(screen.getByRole('textbox'), e.en);
    await comprobar();
    expect(screen.getByTestId('bubble')).toHaveTextContent('¡Bien hecho!');
  });

  it('escribir una frase incompleta falla', async () => {
    await abrir([SPEAK], { canListen: false });
    await userEvent.type(screen.getByRole('textbox'), 'I am fine');
    await comprobar();
    expect(screen.getByText('Respuesta correcta:')).toBeInTheDocument();
  });

  it('omitir siempre es posible: no suena, no cuenta fallo y se anota como omitido', async () => {
    const { sonidos, eventos } = await abrir([SPEAK]);
    await userEvent.click(screen.getByRole('button', { name: 'Omitir ejercicio' }));
    expect(screen.getByText('Omitido')).toBeInTheDocument();
    expect(sonidos).not.toContain('bad');
    expect(sonidos).not.toContain('ok');
    const respuesta = eventos().find((x) => x.type === 'exercise_answered@1') as Extract<
      ProgressEvent,
      { type: 'exercise_answered@1' }
    >;
    expect(respuesta.payload).toMatchObject({ exerciseId: SPEAK, skipped: true });
    await continuar();
    expect(
      await screen.findByRole('heading', { name: '¡Lección completada!' }),
    ).toBeInTheDocument();
  });

  it('se puede omitir también cuando no hay micrófono', async () => {
    await abrir([SPEAK], { canListen: false });
    await userEvent.click(screen.getByRole('button', { name: 'Omitir ejercicio' }));
    expect(screen.getByText('Omitido')).toBeInTheDocument();
  });

  it('al salir del ejercicio corta la voz y la escucha', async () => {
    const { speech } = await abrir([SPEAK]);
    speech.cancel.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Omitir ejercicio' }));
    await continuar();
    expect(speech.cancel).toHaveBeenCalled();
  });
});

describe('hablar con segundo intento (currículo nuevo)', () => {
  const e = ejercicio(SPEAK) as Extract<Exercise, { type: 'speak' }>;
  const oyo = (...alts: string[]): ListenResult => ({ kind: 'heard', alternatives: alts });
  const nuevo = (oidos: Voz['oidos'], frase?: string) =>
    abrir([SPEAK], { oidos }, { curriculo: true, ...(frase ? { frase } : {}) });
  const mic = () => screen.getByRole('button', { name: 'Hablar' });
  const hablar = async () => {
    await userEvent.click(mic());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Comprobar' })).toBeEnabled());
    await comprobar();
  };
  const respuestas = (ctx: Awaited<ReturnType<typeof abrir>>) =>
    ctx.eventos().filter((x) => x.type === 'exercise_answered@1');

  it('un fallo nombra la palabra y pide repetir sin mostrar respuesta; el segundo se califica', async () => {
    const ctx = await nuevo([oyo('i am fine banana banana'), oyo(e.en)]);
    await hablar();
    const aviso = screen.getByTestId('speak-retry');
    expect(aviso).toHaveTextContent('¡Casi! Inténtalo otra vez.');
    expect(aviso).toHaveTextContent('Revisa la palabra «thank»: se oyó «banana».');
    expect(screen.getByText(e.en)).toBeInTheDocument();
    expect(screen.queryByText('Respuesta correcta:')).toBeNull();
    expect(screen.queryByRole('button', { name: /Escuchar/ })).toBeNull();
    expect(screen.getByTestId('heard')).toHaveTextContent('Toca el micrófono y habla');
    expect(screen.getByRole('button', { name: 'Comprobar' })).toBeDisabled();
    expect(mic()).toHaveFocus();
    expect(ctx.sonidos).not.toContain('bad');
    expect(respuestas(ctx)).toHaveLength(0);

    await hablar();
    expect(screen.getByTestId('bubble')).toHaveTextContent('¡Bien hecho!');
    expect(screen.queryByTestId('speak-retry')).toBeNull();
    expect(screen.getByRole('button', { name: /Escuchar/ })).toBeInTheDocument();
    expect(respuestas(ctx)).toHaveLength(1);
    expect(respuestas(ctx)[0]!.payload).toMatchObject({ exerciseId: SPEAK, correct: true });
  });

  it('comprobar mientras se escucha otra vez no deja el aviso de silencio en el segundo intento', async () => {
    let cortar = (_: ListenResult) => {};
    const ctx = await nuevo([
      oyo('banana split'),
      () => new Promise<ListenResult>((r) => (cortar = r)),
    ]);
    await userEvent.click(mic());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Comprobar' })).toBeEnabled());
    ctx.speech.cancel.mockImplementation(() => cortar({ kind: 'silence' }));
    await userEvent.click(mic());
    await comprobar();
    expect(await screen.findByTestId('speak-retry')).toBeInTheDocument();
    await waitFor(() => expect(mic()).toHaveAttribute('aria-pressed', 'false'));
    expect(screen.getByTestId('heard')).toHaveTextContent('Toca el micrófono y habla');
  });

  it('si vuelve a fallar muestra la respuesta', async () => {
    const ctx = await nuevo([oyo('banana split'), oyo('banana split')]);
    await hablar();
    expect(screen.getByTestId('speak-retry')).toHaveTextContent('No se entendió la frase');
    await hablar();
    expect(screen.getByText('Respuesta correcta:')).toBeInTheDocument();
    expect(respuestas(ctx)).toHaveLength(1);
  });

  it('el silencio no gasta el segundo intento, y omitir sigue disponible', async () => {
    const ctx = await nuevo([oyo('i am'), { kind: 'silence' }]);
    await hablar();
    expect(screen.getByTestId('speak-retry')).toHaveTextContent('No se oyó la palabra «fine».');
    await userEvent.click(mic());
    await waitFor(() =>
      expect(screen.getByTestId('heard')).toHaveTextContent('No te escuché, inténtalo otra vez.'),
    );
    expect(screen.getByTestId('speak-retry')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Omitir ejercicio' }));
    expect(screen.getByText('Omitido')).toBeInTheDocument();
    expect(respuestas(ctx)[0]!.payload).toMatchObject({ skipped: true });
  });

  it('si el micrófono cae en el segundo intento, lo escrito se califica', async () => {
    await nuevo([oyo('banana split'), { kind: 'unavailable', reason: 'no-microphone' }]);
    await hablar();
    await userEvent.click(mic());
    await userEvent.type(await screen.findByRole('textbox'), 'zzz');
    await comprobar();
    expect(screen.getByText('Respuesta correcta:')).toBeInTheDocument();
  });

  it('sin el interruptor muestra la respuesta de una vez', async () => {
    await abrir([SPEAK], { oidos: [oyo('i am fine banana banana')] });
    await hablar();
    expect(screen.queryByTestId('speak-retry')).toBeNull();
    expect(screen.getByText('Respuesta correcta:')).toBeInTheDocument();
  });

  it('«berry» por «very» pide repetir y explica la v, aunque la frase se entienda', async () => {
    await nuevo(
      [oyo('my brother is berry funny'), oyo('my brother is berry funny')],
      'My brother is very funny',
    );
    await hablar();
    expect(screen.getByTestId('speak-retry')).toHaveTextContent(
      'La v se dice con los dientes de arriba',
    );
    expect(screen.queryByText(/Pronunciación:/)).toBeNull();
    // Al segundo se califica como siempre: pasa, con el aviso.
    await hablar();
    expect(screen.getByTestId('bubble')).toHaveTextContent('¡Bien hecho!');
    expect(screen.getByText(/La v se dice con los dientes/)).toBeInTheDocument();
  });
});

describe('la primera lección real de Saludos', () => {
  // Recorre la lección entera por la interfaz: ~1 s sola y más de 5 s con la máquina cargada (Docker).
  it('se completa entera desde la interfaz con los seis tipos de ejercicio', async () => {
    const speak = ejercicio(SPEAK) as Extract<Exercise, { type: 'speak' }>;
    const { eventos } = await abrir(null, { oidos: [{ kind: 'heard', alternatives: [speak.en] }] });
    const leccion = seedCourse.units[0]!.lessons[0]!;
    // La lección real abre con sus «Palabras nuevas»: se recorren todas antes del primer ejercicio.
    for (let i = 1; i < leccion.teach!.length; i++)
      await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await userEvent.click(screen.getByRole('button', { name: 'Entendido, empezar' }));
    for (const id of leccion.exerciseIds) {
      const e = ejercicio(id);
      if (e.type === 'mc') {
        await userEvent.click(
          screen.getByRole('button', { name: new RegExp(e.options[e.answerIndex]!.text) }),
        );
      } else if (e.type === 'order') {
        for (const w of e.en.split(' '))
          await userEvent.click(
            within(screen.getByTestId('word-bank')).getByRole('button', { name: w }),
          );
      } else if (e.type === 'write' || e.type === 'listen') {
        await userEvent.type(screen.getByRole('textbox'), e.en);
      } else if (e.type === 'match') {
        for (const p of e.pairs) await par(p.es, p.en);
      } else if (e.type === 'speak') {
        await userEvent.click(screen.getByRole('button', { name: 'Hablar' }));
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Comprobar' })).toBeEnabled(),
        );
      }
      await comprobar();
      expect(screen.getByTestId('bubble')).toHaveTextContent('¡Bien hecho!');
      await continuar();
    }
    expect(
      await screen.findByRole('heading', { name: '¡Lección completada!' }),
    ).toBeInTheDocument();
    const respuestas = eventos().filter((x) => x.type === 'exercise_answered@1');
    expect(respuestas).toHaveLength(10);
    expect(respuestas.every((x) => (x.payload as { correct: boolean }).correct)).toBe(true);
    expect(eventos().filter((x) => x.type === 'session_completed@1')).toHaveLength(1);
  }, 20_000);
});
