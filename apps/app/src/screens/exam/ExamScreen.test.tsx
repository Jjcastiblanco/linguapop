// @vitest-environment jsdom
import { buildTestLevelPacks } from '@linguapop/content';
import { ExamError, type ExamQuestion, type ExamRemote, type ExamStatus } from '@linguapop/domain';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ExamRecorder } from '../../composition/adapters/exam-recorder';
import { createMemoryPackStore } from '../../composition/adapters/indexeddb-pack-store';
import {
  crearServicios,
  interruptorFingido,
  memoria,
  paquetesFingidos,
  relojFalso,
  renderApp,
} from '../../test/helpers';

const [A1] = buildTestLevelPacks();
const INTENTO = '00000000-0000-4000-8000-0000000000c1';

const preguntas = (): ExamQuestion[] =>
  Array.from({ length: 8 }, (_, i) => ({
    slot: i + 1,
    skill: 'read',
    passage: `Tom has ${i + 2} apples.`,
    question: `How many apples does Tom have? (${i + 1})`,
    options: ['1', `${i + 2}`, '99', '100'],
    answer: null,
    text: null,
  }));

/** Dos tareas de escritura después de la lectura (historia 5). */
const tareas = (): ExamQuestion[] =>
  [9, 10].map((slot) => ({
    slot,
    skill: 'write',
    passage: null,
    question: `Describe your family. (${slot})`,
    options: [],
    answer: null,
    text: null,
  }));

/** Ocho preguntas de escucha después de la lectura (historia 3): sin frase ni audio, solo `plays`. */
const escuchas = (): ExamQuestion[] =>
  Array.from({ length: 8 }, (_, i) => ({
    slot: i + 9,
    skill: 'listen',
    passage: null,
    question: `What does Ana want? (${i + 1})`,
    options: ['coffee', 'tea', 'water', 'milk'],
    answer: null,
    text: null,
    plays: 0,
  }));

/** Dos tareas de habla después de la lectura (historia 6): solo `takes`. */
const hablas = (): ExamQuestion[] =>
  [9, 10].map((slot) => ({
    slot,
    skill: 'speak',
    passage: null,
    question: `Talk about your day. (${slot})`,
    options: [],
    answer: null,
    text: null,
    takes: 0,
  }));

const base: ExamStatus = {
  level: 'A1',
  canStart: true,
  blocked: null,
  detail: null,
  reopensAt: null,
  attempt: null,
  result: null,
  annulled: null,
  sections: [{ skill: 'read', count: 8, minutes: 20 }],
};

/**
 * Examen en memoria: empezar fija 8 preguntas (y 2 tareas de escritura con `escritura`); enviar aprueba si acierta 6
 * o más (la opción 1). Un texto con «FALLA» deja el intento pendiente de la IA.
 */
function examenFingido(
  inicial: Partial<ExamStatus> | ExamError = {},
  { escritura = false, escucha = false, habla = false } = {},
) {
  let estado: ExamStatus = inicial instanceof ExamError ? base : { ...base, ...inicial };
  if (escritura) {
    estado = {
      ...estado,
      sections: [...estado.sections, { skill: 'write', count: 2, minutes: 25 }],
    };
  }
  if (escucha) {
    estado = {
      ...estado,
      sections: [...estado.sections, { skill: 'listen', count: 8, minutes: 20 }],
    };
  }
  if (habla) {
    estado = {
      ...estado,
      sections: [...estado.sections, { skill: 'speak', count: 2, minutes: 15 }],
    };
  }
  /** Cambia las reproducciones de un slot en el estado (lo que `estado` devolvería al recargar). */
  const ponerPlays = (slot: number, plays: number) => {
    estado = {
      ...estado,
      attempt: estado.attempt && {
        ...estado.attempt,
        questions: estado.attempt.questions.map((q) => (q.slot === slot ? { ...q, plays } : q)),
      },
    };
  };
  const respuestas = new Map<number, number>();
  const textos = new Map<number, string>();
  const exam: ExamRemote & { [k: string]: unknown } = {
    available: () => true,
    status: vi.fn(async () => {
      if (inicial instanceof ExamError) throw inicial;
      return estado;
    }),
    start: vi.fn(async () => {
      estado = {
        ...estado,
        canStart: false,
        blocked: 'attempt_open',
        attempt: {
          id: INTENTO,
          status: 'abierto',
          level: 'A1',
          questions: [
            ...preguntas(),
            ...(escucha ? escuchas() : []),
            ...(escritura ? tareas() : []),
            ...(habla ? hablas() : []),
          ],
        },
      };
      return estado;
    }),
    answer: vi.fn(async (_id: string, slot: number, choice: number) => {
      respuestas.set(slot, choice);
      estado = {
        ...estado,
        attempt: estado.attempt && {
          ...estado.attempt,
          questions: estado.attempt.questions.map((q) =>
            q.slot === slot ? { ...q, answer: choice } : q,
          ),
        },
      };
    }),
    answerText: vi.fn(async (_id: string, slot: number, text: string) => {
      textos.set(slot, text);
      estado = {
        ...estado,
        attempt: estado.attempt && {
          ...estado.attempt,
          questions: estado.attempt.questions.map((q) => (q.slot === slot ? { ...q, text } : q)),
        },
      };
    }),
    textos,
    ponerPlays,
    // Como `exam_listen`: cuenta hasta 2; un reintento tras una reproducción no cuenta (la gracia de 30 s).
    listen: vi.fn(async (_id: string, slot: number, retry = false) => {
      const n = estado.attempt?.questions.find((q) => q.slot === slot)?.plays ?? 0;
      if (retry && n > 0) return { url: `https://audio.test/${slot}.mp3?token=t`, plays: n };
      if (n >= 2) throw new ExamError('invalid', { detail: 'listen_used' });
      ponerPlays(slot, n + 1);
      return { url: `https://audio.test/${slot}.mp3?token=t`, plays: n + 1 };
    }),
    uploadVoice: vi.fn(async (_id: string, slot: number, _clip: unknown, rerecord: boolean) => {
      const takes = rerecord ? 2 : 1;
      estado = {
        ...estado,
        attempt: estado.attempt && {
          ...estado.attempt,
          questions: estado.attempt.questions.map((x) => (x.slot === slot ? { ...x, takes } : x)),
        },
      };
      return { takes };
    }),
    submit: vi.fn(async () => {
      if ([...textos.values()].some((x) => x.includes('FALLA'))) {
        estado = {
          ...estado,
          attempt: estado.attempt && { ...estado.attempt, status: 'pendiente_ia', questions: [] },
        };
        return estado;
      }
      const bien = [...respuestas.values()].filter((c) => c === 1).length;
      const read = Math.round((bien * 100) / 8);
      estado = {
        ...estado,
        canStart: false,
        blocked: 'attempt_used',
        attempt: null,
        result: {
          attemptId: INTENTO,
          level: 'A1',
          passed: read >= 75,
          scores: { read, write: null, listen: null, speak: null, total: read },
        },
      };
      return estado;
    }),
  };
  return exam;
}

/** Reproductor del audio fingido: suena al instante (o según `play`). */
function audioFingido() {
  return {
    unlock: vi.fn(),
    play: vi.fn(async (_url: string, _rate: number): Promise<'ended' | 'stopped'> => 'ended'),
    stop: vi.fn(),
  };
}

/** Grabadora fingida: cada `start` abre una grabación que la prueba detiene (la app) o corta. */
function grabadoraFingida() {
  const abiertas: { cancel: ReturnType<typeof vi.fn>; cortar: () => void }[] = [];
  const recorder = {
    check: vi.fn<ExamRecorder['check']>(async () => null),
    start: vi.fn<ExamRecorder['start']>(async () => {
      let fin!: (b: Blob | null) => void;
      const done = new Promise<Blob | null>((resolve) => (fin = resolve));
      const cancel = vi.fn(() => fin(null));
      const n = abiertas.push({ cancel, cortar: () => fin(null) });
      const stop = () => fin(new Blob([`voz ${n}`], { type: 'audio/webm' }));
      return { ok: true, recording: { done, stop, cancel } };
    }),
  };
  return { ...recorder, abiertas };
}

async function abrir(
  ruta: string,
  exam: ExamRemote,
  {
    online = true,
    examAudio = audioFingido(),
    examRecorder = grabadoraFingida() as ExamRecorder,
  } = {},
) {
  const packStore = createMemoryPackStore();
  await packStore.put('A1', { version: 1, content: A1 });
  const services = await crearServicios({
    storage: memoria().storage,
    clock: relojFalso(),
    featureFlags: interruptorFingido(true),
    levelPackRemote: paquetesFingidos({ A1: { version: 1, content: A1 } }).remoto,
    packStore,
    exam,
    examAudio,
    examRecorder,
  });
  if (!online) services.connectivity.setState({ online: false });
  const requestSync = vi.fn();
  services.requestSync = requestSync;
  return { services, requestSync, ...renderApp(services, ruta) };
}

describe('puerta del examen', () => {
  it('en el mundo de TU NIVEL: reglas de solo lectura y «Empezar» abre la primera pregunta', async () => {
    const exam = examenFingido();
    const { router } = await abrir('/mundo/A1', exam);
    const puerta = await screen.findByTestId('exam-gate');
    await userEvent.click(await within(puerta).findByRole('button', { name: 'Examen de A1' }));
    const reglas = await screen.findByTestId('exam-rules');
    expect(reglas.textContent).toContain('Lectura: 8 preguntas');
    expect(reglas.textContent).not.toContain('min');
    expect(reglas.textContent).toContain('75\u00a0%');
    expect(reglas.textContent).toContain('un intento por día');
    expect(reglas.textContent).toContain('nivel alcanzado en LinguaPop');
    await userEvent.click(screen.getByRole('button', { name: 'Empezar' }));
    expect(exam.start).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('exam-progress')).toHaveTextContent(
      'Sección 1 de 1: Lectura · Pregunta 1 de 8',
    );
    expect(router.state.location.pathname).toBe('/mundo/A1/examen');
  });

  it('sin interruptor para la cuenta (flag_off) no hay puerta', async () => {
    await abrir('/mundo/A1', examenFingido(new ExamError('flag-off')));
    await screen.findByTestId('world-screen-A1');
    await act(async () => undefined);
    expect(screen.queryByTestId('exam-gate')).toBeNull();
  });

  it('con C2 aprobado o sin banco (not_eligible) no hay puerta', async () => {
    await abrir('/mundo/A1', examenFingido({ canStart: false, blocked: 'not_eligible' }));
    await screen.findByTestId('world-screen-A1');
    await act(async () => undefined);
    expect(screen.queryByTestId('exam-gate')).toBeNull();
  });

  it('sin conexión: «Necesitas conexión para esto»', async () => {
    const exam = examenFingido();
    await abrir('/mundo/A1', exam, { online: false });
    expect(await screen.findByTestId('exam-gate')).toHaveTextContent(
      'Necesitas conexión para esto',
    );
    expect(exam.status).not.toHaveBeenCalled();
  });

  it('si el servidor falla: error con «Reintentar»', async () => {
    const exam = examenFingido(new ExamError('unavailable'));
    await abrir('/mundo/A1', exam);
    const puerta = await screen.findByTestId('exam-gate');
    expect(await within(puerta).findByText('No se pudo cargar el examen.')).toBeTruthy();
    await userEvent.click(within(puerta).getByRole('button', { name: 'Reintentar' }));
    expect(exam.status).toHaveBeenCalledTimes(2);
  });

  it('con el intento de hoy usado, la puerta queda cerrada', async () => {
    await abrir('/mundo/A1', examenFingido({ canStart: false, blocked: 'attempt_used' }));
    const puerta = await screen.findByTestId('exam-gate');
    expect(await within(puerta).findByText('Ya presentaste el examen hoy.')).toBeTruthy();
    expect(within(puerta).getByRole('button', { name: 'Examen de A1' })).toBeDisabled();
  });
});

describe('examen de lectura', () => {
  async function responderTodas(bien: number) {
    for (let i = 0; i < 8; i++) {
      const opciones = await screen.findByRole('radiogroup');
      const radios = within(opciones).getAllByRole('radio');
      await userEvent.click(radios[i < bien ? 1 : 0]!);
      expect(radios[i < bien ? 1 : 0]).toHaveAttribute('aria-checked', 'true');
      await userEvent.click(screen.getByRole('button', { name: i === 7 ? 'Enviar' : 'Siguiente' }));
    }
  }

  it('una pregunta por pantalla, sin vidas ni chip; al aprobar «¡APROBASTE!» y sincroniza al salir', async () => {
    const exam = examenFingido();
    await exam.start();
    const { requestSync } = await abrir('/mundo/A1/examen', exam);
    expect(await screen.findByTestId('exam-progress')).toHaveTextContent('Pregunta 1 de 8');
    const pantalla = screen.getByTestId('exam-screen');
    expect(pantalla.textContent).not.toMatch(/¿qué quiere decir\?|Vidas/);
    expect(pantalla.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
    await responderTodas(8);
    expect(exam.answer).toHaveBeenCalledTimes(8);
    expect(exam.submit).toHaveBeenCalledWith(INTENTO);
    const resultado = await screen.findByTestId('exam-result');
    expect(resultado).toHaveTextContent('¡APROBASTE!');
    expect(resultado).toHaveTextContent('Ya eres A1');
    expect(resultado.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
    await userEvent.click(screen.getByRole('button', { name: 'Ir a A2' }));
    expect(requestSync).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Abriendo A2…')).toBeInTheDocument();
  });

  it('con menos de 75 %: «Esta vez no»', async () => {
    const exam = examenFingido();
    await exam.start();
    await abrir('/mundo/A1/examen', exam);
    await responderTodas(5);
    expect(await screen.findByTestId('exam-result')).toHaveTextContent('Esta vez no.');
  });

  it('retoma en la primera sin responder; si no se guarda, lo dice y no la marca', async () => {
    const exam = examenFingido();
    await exam.start();
    await exam.answer(INTENTO, 1, 1);
    exam.answer = vi.fn(async () => {
      throw new ExamError('network');
    });
    await abrir('/mundo/A1/examen', exam);
    expect(await screen.findByTestId('exam-progress')).toHaveTextContent('Pregunta 2 de 8');
    const radios = within(screen.getByRole('radiogroup')).getAllByRole('radio');
    await userEvent.click(radios[1]!);
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo guardar');
    expect(radios[1]).toHaveAttribute('aria-checked', 'false');
  });

  it('guarda en orden y enviar espera a que terminen los guardados', async () => {
    const exam = examenFingido();
    await exam.start();
    const original = exam.answer;
    const orden: string[] = [];
    const lentos: (() => void)[] = [];
    exam.answer = vi.fn(async (id: string, slot: number, choice: number) => {
      orden.push(`inicio ${slot}:${choice}`);
      await new Promise<void>((r) => lentos.push(r));
      await original(id, slot, choice);
      orden.push(`fin ${slot}:${choice}`);
    });
    const enviar = exam.submit;
    exam.submit = vi.fn(async (id: string) => {
      orden.push('enviar');
      return enviar(id);
    });
    await abrir('/mundo/A1/examen', exam);
    await screen.findByTestId('exam-progress');
    for (let i = 0; i < 7; i++) {
      await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    }
    const radios = within(screen.getByRole('radiogroup')).getAllByRole('radio');
    await userEvent.click(radios[0]!);
    await userEvent.click(radios[1]!);
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(exam.submit).not.toHaveBeenCalled();
    while (lentos.length > 0 || orden.length < 4) {
      await act(async () => {
        lentos.shift()?.();
        await new Promise((r) => setTimeout(r, 0));
      });
    }
    await screen.findByTestId('exam-result');
    expect(orden).toEqual(['inicio 8:0', 'fin 8:0', 'inicio 8:1', 'fin 8:1', 'enviar']);
  });

  it('sin intento abierto ni resultado vuelve al mundo', async () => {
    const { router } = await abrir('/mundo/A1/examen', examenFingido());
    await act(async () => undefined);
    expect(router.state.location.pathname).not.toBe('/mundo/A1/examen');
  });
});

describe('examen con escritura (historia 5)', () => {
  /** Responde las 8 de lectura bien y llega a la primera tarea de escritura. */
  async function hastaLaEscritura() {
    for (let i = 0; i < 8; i++) {
      const radios = within(await screen.findByRole('radiogroup')).getAllByRole('radio');
      await userEvent.click(radios[1]!);
      await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    }
  }

  it('las reglas cuentan las tareas de escritura', async () => {
    const { router } = await abrir('/mundo/A1', examenFingido({}, { escritura: true }));
    const puerta = await screen.findByTestId('exam-gate');
    await userEvent.click(await within(puerta).findByRole('button', { name: 'Examen de A1' }));
    const reglas = await screen.findByTestId('exam-rules');
    expect(reglas.textContent).toContain('Lectura: 8 preguntas');
    expect(reglas.textContent).toContain('Escritura: 2 tareas');
    expect(router.state.location.pathname).toBe('/mundo/A1');
  });

  it('textarea propia: Enter no envía, cuenta palabras y guarda al cambiar de pregunta y antes de enviar', async () => {
    const exam = examenFingido({}, { escritura: true });
    await exam.start();
    await abrir('/mundo/A1/examen', exam);
    await hastaLaEscritura();
    expect(screen.getByTestId('exam-progress')).toHaveTextContent(
      'Sección 2 de 2: Escritura · Tarea 1 de 2',
    );
    const caja = screen.getByRole('textbox', { name: 'Tu respuesta' });
    await userEvent.type(caja, 'My family is big.{Enter}I have two sisters.');
    expect(caja).toHaveValue('My family is big.\nI have two sisters.');
    expect(exam.submit).not.toHaveBeenCalled();
    expect(screen.getByTestId('exam-words')).toHaveTextContent('Palabras: 8');
    expect(exam.answerText).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(exam.answerText).toHaveBeenCalledWith(
      INTENTO,
      9,
      'My family is big.\nI have two sisters.',
    );
    expect(screen.getByTestId('exam-progress')).toHaveTextContent('Tarea 2 de 2');
    await userEvent.type(screen.getByRole('textbox', { name: 'Tu respuesta' }), 'Hi Tom!');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(exam.answerText).toHaveBeenLastCalledWith(INTENTO, 10, 'Hi Tom!');
    expect(exam.answerText).toHaveBeenCalledBefore(exam.submit as ReturnType<typeof vi.fn>);
    expect(await screen.findByTestId('exam-result')).toBeTruthy();
  });

  it('retoma en la primera tarea sin texto, con el texto ya guardado restaurado', async () => {
    const exam = examenFingido({}, { escritura: true });
    await exam.start();
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    await exam.answerText(INTENTO, 9, 'Guardado antes.');
    await abrir('/mundo/A1/examen', exam);
    expect(await screen.findByTestId('exam-progress')).toHaveTextContent('Tarea 2 de 2');
    await userEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    expect(screen.getByRole('textbox', { name: 'Tu respuesta' })).toHaveValue('Guardado antes.');
  });

  it('si el texto no se guarda, no envía y lo dice sin borrar lo escrito', async () => {
    const exam = examenFingido({}, { escritura: true });
    await exam.start();
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    await exam.answerText(INTENTO, 9, 'Uno.');
    exam.answerText = vi.fn(async () => {
      throw new ExamError('network');
    });
    await abrir('/mundo/A1/examen', exam);
    const caja = await screen.findByRole('textbox', { name: 'Tu respuesta' });
    await userEvent.type(caja, 'Dos.');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(
      await screen.findByText('No se pudo enviar el examen. Inténtalo de nuevo.'),
    ).toBeTruthy();
    expect(exam.submit).not.toHaveBeenCalled();
    expect(caja).toHaveValue('Dos.');
  });

  it('enviar vuelve a guardar una tarea anterior cuyo guardado falló', async () => {
    const exam = examenFingido({}, { escritura: true });
    await exam.start();
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    const guardar = exam.answerText;
    let fallar = true;
    exam.answerText = vi.fn(async (id: string, slot: number, text: string) => {
      if (fallar) throw new ExamError('network');
      return guardar(id, slot, text);
    });
    await abrir('/mundo/A1/examen', exam);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Tu respuesta' }), 'Uno.');
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(
      await screen.findByText('No se pudo guardar tu respuesta. Inténtalo de nuevo.'),
    ).toBeTruthy();
    fallar = false;
    await userEvent.type(screen.getByRole('textbox', { name: 'Tu respuesta' }), 'Dos.');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(await screen.findByTestId('exam-result')).toBeTruthy();
    expect(exam.answerText).toHaveBeenCalledWith(INTENTO, 9, 'Uno.');
    expect(exam.answerText).toHaveBeenCalledWith(INTENTO, 10, 'Dos.');
  });

  it('salir con ✕ guarda antes el texto de la tarea en pantalla', async () => {
    const exam = examenFingido({}, { escritura: true });
    await exam.start();
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    const { router } = await abrir('/mundo/A1/examen', exam);
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Tu respuesta' }),
      'Sin terminar.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Salir del examen' }));
    expect(exam.answerText).toHaveBeenCalledWith(INTENTO, 9, 'Sin terminar.');
    await act(async () => undefined);
    expect(router.state.location.pathname).not.toBe('/mundo/A1/examen');
  });

  it('con la IA caída: «Estamos calificando tu escritura» y vuelve al mapa', async () => {
    const exam = examenFingido({}, { escritura: true });
    await exam.start();
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    await exam.answerText(INTENTO, 9, 'Uno.');
    const { router } = await abrir('/mundo/A1/examen', exam);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Tu respuesta' }), 'FALLA');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    const aviso = await screen.findByTestId('exam-pending');
    expect(aviso).toHaveTextContent(
      'Estamos calificando tu escritura y tu habla. Te avisamos al terminar.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Volver al mapa' }));
    expect(router.state.location.pathname).toBe('/aprender');
  });

  it('la puerta se ve con un intento pendiente aunque el nivel no se pueda empezar', async () => {
    await abrir(
      '/mundo/A1',
      examenFingido({
        canStart: false,
        blocked: 'not_eligible',
        detail: 'not_calibrated',
        attempt: { id: INTENTO, status: 'pendiente_ia', level: 'A1', questions: [] },
      }),
    );
    const puerta = await screen.findByTestId('exam-gate');
    expect(
      await within(puerta).findByText('Estamos calificando tu escritura y tu habla.'),
    ).toBeTruthy();
    expect(within(puerta).getByRole('button', { name: 'Examen de A1' })).toBeEnabled();
  });
});

describe('examen con escucha (historia 3)', () => {
  /** Empieza un intento con lectura y escucha, con la lectura ya respondida: abre en la primera escucha. */
  async function enLaEscucha(audio = audioFingido()) {
    const exam = examenFingido({}, { escucha: true });
    await exam.start();
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    const abierto = await abrir('/mundo/A1/examen', exam, { examAudio: audio });
    expect(await screen.findByTestId('exam-progress')).toHaveTextContent(
      'Sección 2 de 2: Escucha · Pregunta 1 de 8',
    );
    return { exam, audio, ...abierto };
  }

  it('las reglas cuentan las preguntas de escucha', async () => {
    await abrir('/mundo/A1', examenFingido({}, { escucha: true }));
    const puerta = await screen.findByTestId('exam-gate');
    await userEvent.click(await within(puerta).findByRole('button', { name: 'Examen de A1' }));
    expect((await screen.findByTestId('exam-rules')).textContent).toContain('Escucha: 8 preguntas');
  });

  it('«Escuchar» suena, queda «Repetir (1 vez)» y luego se deshabilita; las opciones siguen', async () => {
    const { exam, audio } = await enLaEscucha();
    const pantalla = screen.getByTestId('exam-screen');
    expect(pantalla.textContent).not.toMatch(/subtítulo|transcrip|\p{Extended_Pictographic}/iu);
    expect(pantalla.textContent).not.toMatch(/\bCC\b/);
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar' }));
    expect(audio.unlock).toHaveBeenCalledBefore(exam.listen as ReturnType<typeof vi.fn>);
    expect(exam.listen).toHaveBeenCalledWith(INTENTO, 9, false);
    expect(audio.play).toHaveBeenCalledWith('https://audio.test/9.mp3?token=t', 1);
    await userEvent.click(await screen.findByRole('button', { name: 'Repetir (1 vez)' }));
    expect(exam.listen).toHaveBeenCalledTimes(2);
    expect(audio.play).toHaveBeenCalledTimes(2);
    expect(
      await screen.findByRole('button', { name: 'Ya lo escuchaste dos veces' }),
    ).toBeDisabled();
    const radios = within(screen.getByRole('radiogroup')).getAllByRole('radio');
    await userEvent.click(radios[1]!);
    expect(exam.answer).toHaveBeenLastCalledWith(INTENTO, 9, 1);
  });

  it('al recargar, estado restaura lo escuchado', async () => {
    const exam = examenFingido({}, { escucha: true });
    await exam.start();
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    (exam.ponerPlays as (slot: number, plays: number) => void)(9, 1);
    (exam.ponerPlays as (slot: number, plays: number) => void)(10, 2);
    await abrir('/mundo/A1/examen', exam);
    expect(await screen.findByRole('button', { name: 'Repetir (1 vez)' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(screen.getByRole('button', { name: 'Ya lo escuchaste dos veces' })).toBeDisabled();
  });

  it('con la petición en curso el botón queda deshabilitado', async () => {
    const { exam } = await enLaEscucha();
    const original = exam.listen;
    let responder: () => void = () => undefined;
    exam.listen = vi.fn(async (id: string, slot: number, retry?: boolean) => {
      await new Promise<void>((r) => (responder = r));
      return original(id, slot, retry);
    });
    const boton = screen.getByRole('button', { name: 'Escuchar' });
    await userEvent.click(boton);
    expect(boton).toBeDisabled();
    await userEvent.click(boton);
    expect(exam.listen).toHaveBeenCalledTimes(1);
    await act(async () => responder());
    expect(await screen.findByRole('button', { name: 'Repetir (1 vez)' })).toBeEnabled();
  });

  it('sin conexión no gasta: «Necesitas conexión para esto» y el siguiente toque es un reintento', async () => {
    const { exam } = await enLaEscucha();
    const original = exam.listen;
    exam.listen = vi.fn(async () => {
      throw new ExamError('network');
    });
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Necesitas conexión para esto');
    exam.listen = vi.fn(original);
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar' }));
    expect(exam.listen).toHaveBeenCalledWith(INTENTO, 9, true);
    expect(await screen.findByRole('button', { name: 'Repetir (1 vez)' })).toBeEnabled();
  });

  it('si el audio no suena, lo dice, se puede reintentar sin gastar y responder igual', async () => {
    const audio = audioFingido();
    audio.play.mockRejectedValueOnce(new Error('decode'));
    const { exam } = await enLaEscucha(audio);
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo reproducir el audio');
    // Contó 1 en el servidor, pero el botón ofrece volver a escuchar como reintento.
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar' }));
    expect(exam.listen).toHaveBeenLastCalledWith(INTENTO, 9, true);
    expect(await screen.findByRole('button', { name: 'Repetir (1 vez)' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(within(screen.getByRole('radiogroup')).getAllByRole('radio')[0]!);
    expect(exam.answer).toHaveBeenLastCalledWith(INTENTO, 9, 0);
  });

  it('cortado al cambiar de pregunta no cuenta como oído: al volver se pide como reintento', async () => {
    const audio = audioFingido();
    audio.play.mockResolvedValueOnce('stopped');
    const { exam } = await enLaEscucha(audio);
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Escuchar' }));
    expect(exam.listen).toHaveBeenLastCalledWith(INTENTO, 9, true);
  });

  it('con el intento ya cerrado (enviado en otra pestaña) vuelve a leer el estado y muestra el resultado', async () => {
    const { exam } = await enLaEscucha();
    const llamadas = (exam.status as ReturnType<typeof vi.fn>).mock.calls.length;
    exam.listen = vi.fn(async () => {
      await exam.submit(INTENTO);
      throw new ExamError('invalid', { detail: 'cerrado' });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar' }));
    expect(await screen.findByTestId('exam-result')).toBeTruthy();
    expect((exam.status as ReturnType<typeof vi.fn>).mock.calls.length).toBe(llamadas + 1);
    expect(screen.queryByText('No se pudo reproducir el audio')).toBeNull();
  });

  it('la tercera vez el servidor responde listen_used y el botón se deshabilita', async () => {
    const { exam } = await enLaEscucha();
    exam.listen = vi.fn(async () => {
      throw new ExamError('invalid', { detail: 'listen_used' });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Escuchar' }));
    expect(
      await screen.findByRole('button', { name: 'Ya lo escuchaste dos veces' }),
    ).toBeDisabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('el audio se corta al cambiar de pregunta y al salir', async () => {
    const { audio, router } = await enLaEscucha();
    audio.stop.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(audio.stop).toHaveBeenCalled();
    audio.stop.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Salir del examen' }));
    await act(async () => undefined);
    expect(router.state.location.pathname).not.toBe('/mundo/A1/examen');
    expect(audio.stop).toHaveBeenCalled();
  });
});

describe('examen con habla (historia 6)', () => {
  const boton = (name: string) => screen.findByRole('button', { name });
  const tocar = async (name: string) => userEvent.click(await boton(name));

  /** Un intento abierto con la lectura respondida: abre en la primera tarea de habla. */
  async function enHabla(preparar?: (exam: ReturnType<typeof examenFingido>) => void) {
    const exam = examenFingido({}, { habla: true });
    await exam.start();
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    preparar?.(exam);
    const grabadora = grabadoraFingida();
    const app = await abrir('/mundo/A1/examen', exam, { examRecorder: grabadora });
    await screen.findByTestId('exam-speak');
    return { exam, grabadora, subir: exam.uploadVoice as ReturnType<typeof vi.fn>, ...app };
  }
  const sinRed = async () => {
    throw new ExamError('network');
  };

  describe('puerta', () => {
    async function reglas(examRecorder: ExamRecorder, exam = examenFingido({}, { habla: true })) {
      const app = await abrir('/mundo/A1', exam, { examRecorder });
      const puerta = await screen.findByTestId('exam-gate');
      await userEvent.click(await within(puerta).findByRole('button', { name: 'Examen de A1' }));
      return { exam, ...app };
    }

    it('comprueba el micrófono antes de empezar; las reglas lo avisan', async () => {
      const grabadora = grabadoraFingida();
      const { exam } = await reglas(grabadora);
      const texto = (await screen.findByTestId('exam-rules')).textContent;
      expect(texto).toContain('Habla: 2 tareas');
      expect(texto).toContain('necesitas el micrófono');
      expect(grabadora.check).not.toHaveBeenCalled();
      await tocar('Empezar');
      expect(await screen.findByTestId('exam-progress')).toBeInTheDocument();
      expect(grabadora.check).toHaveBeenCalledBefore(exam.start as ReturnType<typeof vi.fn>);
    });

    it('sin permiso no empieza, explica cómo darlo y se puede volver a intentar', async () => {
      const grabadora = grabadoraFingida();
      grabadora.check.mockResolvedValueOnce('not-allowed');
      const { exam } = await reglas(grabadora);
      await tocar('Empezar');
      const aviso = await screen.findByRole('alert');
      expect(aviso).toHaveTextContent('no tiene permiso para usar el micrófono');
      expect(aviso).toHaveTextContent('no gastaste tu intento de hoy');
      expect(exam.start).not.toHaveBeenCalled();
      await tocar('Empezar');
      expect(await screen.findByTestId('exam-progress')).toBeInTheDocument();
    });

    it('cerrar las reglas mientras pide el permiso no gasta el intento', async () => {
      const grabadora = grabadoraFingida();
      let responder!: (x: null) => void;
      grabadora.check.mockReturnValueOnce(new Promise((resolve) => (responder = resolve)));
      const { exam } = await reglas(grabadora);
      await tocar('Empezar');
      await tocar('Cerrar');
      await act(async () => responder(null));
      expect(exam.start).not.toHaveBeenCalled();
    });

    it('sin sección de habla no pide el micrófono', async () => {
      const grabadora = grabadoraFingida();
      await reglas(grabadora, examenFingido());
      await tocar('Empezar');
      expect(await screen.findByTestId('exam-progress')).toBeInTheDocument();
      expect(grabadora.check).not.toHaveBeenCalled();
    });

    it('avisa del intento anulado de ese nivel mientras se pueda repetir', async () => {
      const annulled = { attemptId: INTENTO, level: 'A1' as const };
      await abrir('/mundo/A1', examenFingido({ annulled }));
      expect(await screen.findByTestId('exam-gate')).toBeInTheDocument();
      expect(
        await screen.findByText('No pudimos calificar tu último examen de A1. Puedes repetirlo.'),
      ).toBeInTheDocument();
    });
  });

  it('graba, detiene, sube y permite regrabar una sola vez; nunca muestra la transcripción', async () => {
    const { subir } = await enHabla();
    expect(screen.getByTestId('exam-progress')).toHaveTextContent('Habla · Tarea 1 de 2');
    await tocar('Grabar');
    expect(await screen.findByRole('timer')).toHaveTextContent('Grabando 0:00 / 1:00');
    expect(subir).not.toHaveBeenCalled();
    await tocar('Detener');
    expect(await screen.findByText('Grabado')).toBeInTheDocument();
    expect(subir).toHaveBeenLastCalledWith(INTENTO, 9, expect.any(Blob), false);
    await tocar('Regrabar (1 vez)');
    await tocar('Detener');
    expect(await screen.findByText('Grabado')).toBeInTheDocument();
    expect(subir).toHaveBeenLastCalledWith(INTENTO, 9, expect.any(Blob), true);
    expect(within(screen.getByTestId('exam-speak')).queryByRole('button')).toBeNull();
  });

  it('si la subida falla, conserva la misma grabación y ofrece reintentar', async () => {
    const { subir, grabadora } = await enHabla();
    subir.mockImplementationOnce(sinRed);
    await tocar('Grabar');
    await tocar('Detener');
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo subir tu grabación');
    await tocar('Reintentar subida');
    expect(await screen.findByText('Grabado')).toBeInTheDocument();
    expect(subir.mock.calls[1]).toEqual(subir.mock.calls[0]);
    expect(grabadora.start).toHaveBeenCalledTimes(1);
  });

  it('perder la conexión no quita la pantalla ni la grabación', async () => {
    const { subir, services, exam } = await enHabla();
    subir.mockImplementationOnce(sinRed);
    await tocar('Grabar');
    act(() => services.connectivity.setState({ online: false }));
    await tocar('Detener');
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo subir');
    act(() => services.connectivity.setState({ online: true }));
    await tocar('Reintentar subida');
    expect(await screen.findByText('Grabado')).toBeInTheDocument();
    expect(exam.status).toHaveBeenCalledTimes(1);
  });

  it('«Siguiente» detiene y sube; al recargar abre en la primera tarea sin grabar', async () => {
    const { subir, unmount, exam } = await enHabla();
    await tocar('Grabar');
    await screen.findByRole('timer');
    await tocar('Siguiente');
    await vi.waitFor(() => expect(subir).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('exam-progress')).toHaveTextContent('Tarea 2 de 2');
    expect(await boton('Grabar')).toBeInTheDocument();
    unmount();
    await abrir('/mundo/A1/examen', exam);
    expect(await screen.findByTestId('exam-progress')).toHaveTextContent('Tarea 2 de 2');
    await tocar('Anterior');
    expect(await screen.findByText('Grabado')).toBeInTheDocument();
    expect(await boton('Regrabar (1 vez)')).toBeInTheDocument();
  });

  it('✕ descarta la grabación y suelta el micrófono sin subir nada', async () => {
    const { subir, grabadora } = await enHabla();
    await tocar('Grabar');
    await screen.findByRole('timer');
    await tocar('Salir del examen');
    await vi.waitFor(() => expect(screen.queryByTestId('exam-screen')).toBeNull());
    expect(grabadora.abiertas[0]!.cancel).toHaveBeenCalled();
    expect(subir).not.toHaveBeenCalled();
  });

  it('salir mientras se abre el micrófono lo suelta en cuanto abre', async () => {
    const { grabadora } = await enHabla();
    const cancel = vi.fn();
    let abre!: (r: Awaited<ReturnType<ExamRecorder['start']>>) => void;
    grabadora.start.mockReturnValueOnce(new Promise((resolve) => (abre = resolve)));
    await tocar('Grabar');
    await tocar('Salir del examen');
    await act(async () =>
      abre({
        ok: true,
        recording: { done: new Promise<Blob | null>(() => undefined), stop: vi.fn(), cancel },
      }),
    );
    expect(cancel).toHaveBeenCalled();
  });

  it('si se corta a mitad o el micrófono no abre, avisa y se puede grabar otra vez', async () => {
    const { subir, grabadora } = await enHabla();
    await tocar('Grabar');
    await screen.findByRole('timer');
    act(() => grabadora.abiertas[0]!.cortar());
    expect(await screen.findByRole('alert')).toHaveTextContent('La grabación se cortó');
    expect(subir).not.toHaveBeenCalled();
    grabadora.start.mockResolvedValueOnce({ ok: false, reason: 'not-allowed' });
    await tocar('Grabar');
    expect(await screen.findByRole('alert')).toHaveTextContent('no tiene permiso');
    await tocar('Grabar');
    await tocar('Detener');
    expect(await screen.findByText('Grabado')).toBeInTheDocument();
  });

  it('«Enviar» detiene, sube y envía después', async () => {
    const { subir, exam } = await enHabla();
    await tocar('Siguiente');
    await tocar('Grabar');
    await screen.findByRole('timer');
    await tocar('Enviar');
    expect(await screen.findByTestId('exam-result')).toBeInTheDocument();
    expect(subir).toHaveBeenCalledWith(INTENTO, 10, expect.any(Blob), false);
    expect(subir).toHaveBeenCalledBefore(exam.submit as ReturnType<typeof vi.fn>);
  });

  it('con una grabación sin subir, «Enviar» reintenta y pide confirmar que esa tarea vale 0', async () => {
    const { subir, exam } = await enHabla();
    subir.mockImplementation(sinRed);
    await tocar('Grabar');
    await tocar('Detener');
    await screen.findByRole('alert');
    await tocar('Siguiente');
    await tocar('Enviar');
    expect(await screen.findByTestId('exam-lost')).toHaveTextContent(
      'La grabación de la tarea 1 no se subió: si envías ahora, esa tarea vale 0.',
    );
    expect(subir).toHaveBeenCalledTimes(2);
    expect(exam.submit).not.toHaveBeenCalled();
    await tocar('Volver al examen');
    expect(screen.queryByTestId('exam-lost')).toBeNull();
    expect(exam.submit).not.toHaveBeenCalled();
    await tocar('Enviar');
    await tocar('Enviar así');
    expect(await screen.findByTestId('exam-result')).toBeInTheDocument();
    expect(exam.submit).toHaveBeenCalledTimes(1);
  });

  it('si lo que no subió es la regrabación, dice que cuenta la primera', async () => {
    const { subir } = await enHabla();
    await tocar('Grabar');
    await tocar('Detener');
    await screen.findByText('Grabado');
    subir.mockImplementation(sinRed);
    await tocar('Regrabar (1 vez)');
    await tocar('Detener');
    await screen.findByRole('alert');
    await tocar('Siguiente');
    await tocar('Enviar');
    expect(await screen.findByTestId('exam-lost')).toHaveTextContent('cuenta la primera');
  });

  it('si se corta justo al enviar, también lo confirma', async () => {
    const { grabadora, exam } = await enHabla();
    await tocar('Siguiente');
    let cortar!: () => void;
    grabadora.start.mockReset().mockResolvedValueOnce({
      ok: true,
      recording: {
        done: new Promise<Blob | null>((resolve) => (cortar = () => resolve(null))),
        stop: () => cortar(),
        cancel: vi.fn(),
      },
    });
    await tocar('Grabar');
    await screen.findByRole('timer');
    await tocar('Enviar');
    expect(await screen.findByTestId('exam-lost')).toHaveTextContent('tarea 2');
    expect(exam.submit).not.toHaveBeenCalled();
  });

  it('una grabación cortada después de cambiar de pregunta también se confirma, hasta grabarla bien', async () => {
    const { grabadora, exam } = await enHabla();
    // Al detener por «Siguiente», el aparato no entrega nada: la grabación termina cortada ya en la otra pregunta.
    let cortar!: () => void;
    grabadora.start.mockResolvedValueOnce({
      ok: true,
      recording: {
        done: new Promise<Blob | null>((resolve) => (cortar = () => resolve(null))),
        stop: vi.fn(),
        cancel: vi.fn(),
      },
    });
    await tocar('Grabar');
    await screen.findByRole('timer');
    await tocar('Siguiente');
    await act(async () => cortar());
    await tocar('Enviar');
    expect(await screen.findByTestId('exam-lost')).toHaveTextContent('tarea 1');
    expect(exam.submit).not.toHaveBeenCalled();
    await tocar('Volver al examen');
    await tocar('Anterior');
    await tocar('Grabar');
    await tocar('Detener');
    await screen.findByText('Grabado');
    await tocar('Siguiente');
    await tocar('Enviar');
    expect(await screen.findByTestId('exam-result')).toBeInTheDocument();
  });

  it('«Enviar» mientras se abre el micrófono pide confirmar', async () => {
    const { grabadora, exam } = await enHabla();
    await tocar('Siguiente');
    grabadora.start.mockReturnValueOnce(new Promise(() => undefined));
    await tocar('Grabar');
    await tocar('Enviar');
    expect(await screen.findByTestId('exam-lost')).toHaveTextContent('tarea 2');
    expect(exam.submit).not.toHaveBeenCalled();
  });

  it.each([
    ['llega', (fin: { ok: () => void; mal: () => void }) => fin.ok()],
    ['falla', (fin: { ok: () => void; mal: () => void }) => fin.mal()],
  ])('✕ espera la subida en curso, lo muestra y sale cuando %s', async (_nombre, terminar) => {
    const { subir } = await enHabla();
    let fin!: { ok: () => void; mal: () => void };
    subir.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        fin = { ok: () => resolve({ takes: 1 }), mal: () => reject(new ExamError('network')) };
      }),
    );
    await tocar('Grabar');
    await screen.findByRole('timer');
    await tocar('Siguiente');
    await vi.waitFor(() => expect(subir).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Subiendo…')).toBeNull();
    await tocar('Salir del examen');
    expect(await screen.findByText('Subiendo…')).toBeInTheDocument();
    expect(await boton('Grabar')).toBeDisabled();
    expect(screen.getByTestId('exam-screen')).toBeInTheDocument();
    await act(async () => terminar(fin));
    await vi.waitFor(() => expect(screen.queryByTestId('exam-screen')).toBeNull());
  });

  it('con el intento ya cerrado en otra pestaña vuelve a leer el estado', async () => {
    const { subir, exam } = await enHabla();
    subir.mockImplementationOnce(async () => {
      await exam.submit(INTENTO);
      throw new ExamError('invalid', { detail: 'cerrado' });
    });
    await tocar('Grabar');
    await tocar('Detener');
    expect(await screen.findByTestId('exam-result')).toBeInTheDocument();
  });
});
