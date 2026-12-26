// @vitest-environment jsdom
import { buildTestLevelPacks } from '@linguapop/content';
import {
  ExamError,
  type ExamQuestion,
  type ExamRemote,
  type ExamSkill,
  type ExamStatus,
} from '@linguapop/domain';
import { act, fireEvent, screen, within } from '@testing-library/react';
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
  appeals: [],
  mocks: { used: 0, limit: 2, passed: true },
  sections: [{ skill: 'read', count: 8, minutes: 20 }],
};

/**
 * Examen en memoria: empezar fija 8 preguntas (y 2 tareas de escritura con `escritura`) y abre la primera sección;
 * `irA` pasa a otra como la app. Solo se ven y se responden las de la sección abierta (`seccion_cerrada`), y enviar
 * antes de la última falla (`faltan_secciones`). Enviar aprueba si acierta 6 o más (la opción 1). Un texto con «FALLA»
 * deja el intento pendiente de la IA.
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
  /** Todas las preguntas del intento y la sección en que va. */
  let todas: ExamQuestion[] = [];
  let seccion: { skill: ExamSkill; open: boolean; remainingS: number } | null = null;
  const orden = () => estado.sections.map((s) => s.skill);
  /** El estado como lo ve la app: solo las preguntas de la sección abierta. */
  const vista = (): ExamStatus => {
    if (estado.attempt?.status !== 'abierto' || !seccion) return estado;
    const skill = orden()[orden().indexOf(seccion.skill) + 1];
    const minutos = estado.sections.find((x) => x.skill === skill)?.minutes ?? 0;
    return {
      ...estado,
      attempt: {
        ...estado.attempt,
        section: { ...seccion, next: skill ? { skill, seconds: minutos * 60 } : null },
        questions: seccion.open ? todas.filter((q) => q.skill === seccion!.skill) : [],
      },
    };
  };
  const cambiar = (slot: number, cambio: Partial<ExamQuestion>) => {
    const q = todas.find((x) => x.slot === slot);
    if (estado.attempt?.status !== 'abierto') throw new ExamError('invalid', { detail: 'cerrado' });
    if (!seccion?.open || q?.skill !== seccion.skill)
      throw new ExamError('invalid', { detail: 'seccion_cerrada' });
    todas = todas.map((x) => (x.slot === slot ? { ...x, ...cambio } : x));
  };
  /** Cambia las reproducciones de un slot en el estado (lo que `estado` devolvería al recargar). */
  const ponerPlays = (slot: number, plays: number) => cambiar(slot, { plays });
  const respuestas = new Map<number, number>();
  const textos = new Map<number, string>();
  const exam = {
    available: () => true,
    status: vi.fn(async () => {
      if (inicial instanceof ExamError) throw inicial;
      return vista();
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
          section: null,
          questions: [],
        },
      };
      todas = [
        ...preguntas(),
        ...(escucha ? escuchas() : []),
        ...(escritura ? tareas() : []),
        ...(habla ? hablas() : []),
      ];
      seccion = { skill: 'read', open: true, remainingS: 1200 };
      return vista();
    }),
    closeSection: vi.fn(async (_id: string, skill: ExamSkill) => {
      if (skill !== seccion?.skill) throw new ExamError('invalid', { detail: 'seccion_cerrada' });
      seccion = { skill, open: false, remainingS: 0 };
      return vista();
    }),
    startSection: vi.fn(async (_id: string, skill: ExamSkill) => {
      const minutos = estado.sections.find((x) => x.skill === skill)!.minutes;
      if (skill !== seccion?.skill) seccion = { skill, open: true, remainingS: minutos * 60 };
      return vista();
    }),
    /** Pasa a la sección `skill`, como quien terminó las anteriores. */
    irA(skill: ExamSkill, remainingS = 1200) {
      seccion = { skill, open: true, remainingS };
    },
    /** Cambia lo que dice el servidor de la sección actual (el tiempo pasó, otra pestaña la cerró). */
    ponerSeccion(cambio: { open?: boolean; remainingS?: number }) {
      seccion = { ...seccion!, ...cambio };
    },
    answer: vi.fn(async (_id: string, slot: number, choice: number) => {
      cambiar(slot, { answer: choice });
      respuestas.set(slot, choice);
    }),
    answerText: vi.fn(async (_id: string, slot: number, text: string) => {
      cambiar(slot, { text });
      textos.set(slot, text);
    }),
    textos,
    ponerPlays,
    // Como `exam_listen`: cuenta hasta 2; un reintento tras una reproducción no cuenta (la gracia de 30 s).
    listen: vi.fn(async (_id: string, slot: number, retry = false) => {
      const n = todas.find((q) => q.slot === slot)?.plays ?? 0;
      if (retry && n > 0) return { url: `https://audio.test/${slot}.mp3?token=t`, plays: n };
      if (n >= 2) throw new ExamError('invalid', { detail: 'listen_used' });
      ponerPlays(slot, n + 1);
      return { url: `https://audio.test/${slot}.mp3?token=t`, plays: n + 1 };
    }),
    uploadVoice: vi.fn(async (_id: string, slot: number, _clip: unknown, rerecord: boolean) => {
      const takes = rerecord ? 2 : 1;
      cambiar(slot, { takes });
      return { takes };
    }),
    voiceSettled: vi.fn(async () => undefined),
    appeal: vi.fn(async () => Promise.reject(new ExamError('unavailable'))),
    submit: vi.fn(async (_id: string): Promise<ExamStatus> => {
      if (estado.attempt?.status === 'abierto' && seccion?.skill !== orden().at(-1))
        throw new ExamError('invalid', { detail: 'faltan_secciones' });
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
  } satisfies ExamRemote & Record<string, unknown>;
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
    expect(reglas.textContent).toContain('Lectura: 8 preguntas · 20 min');
    expect(reglas.textContent).toContain('Cada sección tiene su tiempo');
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
    expect(exam.submit).toHaveBeenCalledWith(INTENTO, 'examen');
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
      await userEvent.click(
        screen.getByRole('button', { name: i === 7 ? 'Terminar sección' : 'Siguiente' }),
      );
    }
    await userEvent.click(await screen.findByRole('button', { name: 'Empezar sección' }));
    await screen.findByRole('textbox', { name: 'Tu respuesta' });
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
    exam.irA('write');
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
    exam.irA('write');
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
    exam.irA('write');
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
    exam.irA('write');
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

  it('con la IA caída: «Estamos calificando», se puede reintentar y volver al mapa', async () => {
    const exam = examenFingido({}, { escritura: true });
    await exam.start();
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    exam.irA('write');
    await exam.answerText(INTENTO, 9, 'Uno.');
    const { router } = await abrir('/mundo/A1/examen', exam);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Tu respuesta' }), 'FALLA');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    const aviso = await screen.findByTestId('exam-pending');
    expect(aviso).toHaveTextContent('Estamos calificando tu examen. Puede tardar unos minutos.');
    expect(aviso.textContent).not.toMatch(/avis/i);
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByTestId('exam-pending')).toBeInTheDocument();
    expect(exam.status).toHaveBeenCalledTimes(2);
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
        attempt: { id: INTENTO, status: 'pendiente_ia', level: 'A1', section: null, questions: [] },
      }),
    );
    const puerta = await screen.findByTestId('exam-gate');
    expect(await within(puerta).findByText('Estamos calificando tu examen.')).toBeTruthy();
    expect(within(puerta).getByRole('button', { name: 'Examen de A1' })).toBeEnabled();
  });
});

describe('examen con escucha (historia 3)', () => {
  /** Empieza un intento con lectura y escucha, con la lectura ya respondida: abre en la primera escucha. */
  async function enLaEscucha(audio = audioFingido()) {
    const exam = examenFingido({}, { escucha: true });
    await exam.start();
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    exam.irA('listen');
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
    exam.irA('listen');
    exam.ponerPlays(9, 1);
    exam.ponerPlays(10, 2);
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
    exam.irA('speak');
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
    // Al volver la red relee `estado` para ajustar el tiempo, sin quitar la pantalla.
    expect(exam.status).toHaveBeenCalledTimes(2);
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

  describe('atrás durante una subida', () => {
    /** Deja la próxima subida en el aire; `voiceSettled` la espera, como el adaptador. */
    function retener(exam: ReturnType<typeof examenFingido>) {
      let sigue!: (bien: boolean) => void;
      const llegada = new Promise<boolean>((resolve) => (sigue = resolve));
      const deVerdad = exam.uploadVoice.getMockImplementation()!;
      exam.uploadVoice.mockImplementationOnce(async (...args) => {
        if (!(await llegada)) throw new ExamError('network');
        return deVerdad(...args);
      });
      exam.voiceSettled.mockImplementation(async () => {
        await Promise.allSettled(exam.uploadVoice.mock.results.map((r) => r.value));
      });
      return (bien: boolean) => act(async () => sigue(bien));
    }
    type Abierto = Awaited<ReturnType<typeof enHabla>>;
    /** Sale con atrás, vuelve y comprueba que el estado no se pide hasta que la subida termina. */
    async function salirYVolver({ router, exam }: Abierto) {
      await act(async () => void (await router.navigate('/aprender')));
      expect(screen.queryByTestId('exam-screen')).toBeNull();
      const lecturas = exam.status.mock.calls.length;
      await act(async () => void (await router.navigate('/mundo/A1/examen')));
      expect(await screen.findByText('Cargando…')).toBeInTheDocument();
      expect(exam.status.mock.calls.length).toBe(lecturas);
    }

    it('primera toma: al volver la tarea sale grabada', async () => {
      const app = await enHabla();
      const terminar = retener(app.exam);
      await tocar('Grabar');
      await tocar('Detener');
      await salirYVolver(app);
      await terminar(true);
      await tocar('Anterior');
      expect(await screen.findByText('Grabado')).toBeInTheDocument();
      expect(await boton('Regrabar (1 vez)')).toBeInTheDocument();
    });

    it('regrabación: al volver las dos tomas están usadas', async () => {
      const app = await enHabla();
      await tocar('Grabar');
      await tocar('Detener');
      await screen.findByText('Grabado');
      const terminar = retener(app.exam);
      await tocar('Regrabar (1 vez)');
      await tocar('Detener');
      await salirYVolver(app);
      await terminar(true);
      await tocar('Anterior');
      expect(await screen.findByText('Grabado')).toBeInTheDocument();
      expect(within(screen.getByTestId('exam-speak')).queryByRole('button')).toBeNull();
    });

    it('si la subida falla, la tarea sale sin grabar y se puede grabar', async () => {
      const app = await enHabla();
      const terminar = retener(app.exam);
      await tocar('Grabar');
      await tocar('Detener');
      await salirYVolver(app);
      await terminar(false);
      expect(await screen.findByTestId('exam-progress')).toHaveTextContent('Tarea 1 de 2');
      expect(await boton('Grabar')).toBeInTheDocument();
    });

    it('tras salir no se reintenta la que había fallado', async () => {
      const app = await enHabla();
      app.subir.mockImplementationOnce(sinRed);
      await tocar('Grabar');
      await tocar('Detener');
      await screen.findByRole('alert');
      await tocar('Siguiente');
      const terminar = retener(app.exam);
      await tocar('Grabar');
      await tocar('Detener');
      await tocar('Enviar');
      await salirYVolver(app);
      await terminar(true);
      expect(await screen.findByTestId('exam-progress')).toHaveTextContent('Tarea 1 de 2');
      expect(app.subir.mock.calls.map((c) => c[1])).toEqual([9, 10]);
    });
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

describe('secciones con plazo (historia 7)', () => {
  type Fingido = ReturnType<typeof examenFingido>;
  const sinRed = async () => {
    throw new ExamError('network');
  };
  const boton = (name: string) => screen.findByRole('button', { name });
  const tocar = async (name: string) => userEvent.click(await boton(name));
  /** Deja correr los guardados encadenados. */
  const asentar = async () => {
    for (let i = 0; i < 5; i++) await act(async () => undefined);
  };
  const volverAlFrente = async () => {
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await asentar();
  };

  /** Un intento de lectura y otra sección, ya empezado. */
  async function empezado(que: Parameters<typeof examenFingido>[1]) {
    const exam = examenFingido({}, que);
    await exam.start();
    return exam;
  }

  /** Corre `prueba` con el reloj en la mano: `avanzar(s)` mueve el tiempo y deja terminar lo pendiente. */
  async function conReloj(prueba: (avanzar: (s: number) => Promise<void>) => Promise<void>) {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
      shouldAdvanceTime: true,
    });
    try {
      await prueba(async (s) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(s * 1000);
        });
      });
    } finally {
      vi.useRealTimers();
    }
  }
  const escribir = (texto: string) =>
    fireEvent.change(screen.getByRole('textbox', { name: 'Tu respuesta' }), {
      target: { value: texto },
    });

  it('al retomar: la sección, las respuestas y el tiempo que queda', async () => {
    const exam = await empezado({ escritura: true });
    await exam.answer(INTENTO, 1, 1);
    exam.ponerSeccion({ remainingS: 754 });
    await abrir('/mundo/A1/examen', exam);
    expect(await screen.findByTestId('exam-progress')).toHaveTextContent('Pregunta 2 de 8');
    expect(screen.getByTestId('exam-clock')).toHaveTextContent('Tiempo restante: 12:34');
    await tocar('Anterior');
    expect(within(screen.getByRole('radiogroup')).getAllByRole('radio')[1]).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('«Terminar sección» avisa cuántas faltan; confirmada, muestra la que sigue y su reloj arranca al empezarla', async () => {
    const exam = await empezado({ escritura: true });
    for (let slot = 1; slot <= 6; slot++) await exam.answer(INTENTO, slot, 1);
    const { unmount } = await abrir('/mundo/A1/examen', exam);
    await tocar('Siguiente');
    expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();
    await tocar('Terminar sección');
    expect(await screen.findByTestId('exam-left')).toHaveTextContent('Te quedan 2 sin responder');
    await tocar('Seguir respondiendo');
    expect(exam.closeSection).not.toHaveBeenCalled();
    await tocar('Terminar sección');
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Terminar sección' }),
    );
    expect(exam.closeSection).toHaveBeenCalledWith(INTENTO, 'read', 'examen');
    const texto = 'Sección 2 de 2: Escritura · 2 tareas · 25 min';
    expect(await screen.findByTestId('exam-break')).toHaveTextContent(texto);
    expect(exam.startSection).not.toHaveBeenCalled();
    // Reabrir ahí muestra lo mismo.
    unmount();
    await abrir('/mundo/A1/examen', exam);
    expect(await screen.findByTestId('exam-break')).toHaveTextContent(texto);
    await tocar('Empezar sección');
    expect(exam.startSection).toHaveBeenCalledWith(INTENTO, 'write', 'examen');
    expect(await screen.findByTestId('exam-clock')).toHaveTextContent('25:00');
    expect(screen.getByRole('textbox', { name: 'Tu respuesta' })).toHaveValue('');
    expect(exam.submit).not.toHaveBeenCalled();
  });

  it('sin red al terminar o al empezar: avisa y se puede reintentar', async () => {
    const exam = await empezado({ escritura: true });
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    exam.closeSection.mockImplementationOnce(sinRed);
    exam.startSection.mockImplementationOnce(sinRed);
    await abrir('/mundo/A1/examen', exam);
    for (let i = 0; i < 7; i++) await tocar('Siguiente');
    await tocar('Terminar sección');
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo terminar la sección');
    await tocar('Terminar sección');
    await tocar('Empezar sección');
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo empezar la sección');
    await tocar('Empezar sección');
    expect(await screen.findByRole('textbox', { name: 'Tu respuesta' })).toBeInTheDocument();
  });

  it('una respuesta que no se guardó no deja terminar la sección', async () => {
    const exam = await empezado({ escritura: true });
    for (let slot = 1; slot <= 7; slot++) await exam.answer(INTENTO, slot, 1);
    let fallar!: () => void;
    exam.answer.mockImplementationOnce(
      () => new Promise((_, no) => (fallar = () => no(new ExamError('network')))),
    );
    await abrir('/mundo/A1/examen', exam);
    const radios = within(await screen.findByRole('radiogroup')).getAllByRole('radio');
    await userEvent.click(radios[1]!);
    await tocar('Terminar sección');
    await act(async () => fallar());
    expect(await screen.findByText(/No se pudo terminar la sección/)).toBeInTheDocument();
    expect(exam.closeSection).not.toHaveBeenCalled();
  });

  it('autoguardado: a los 3 s, sin repetir lo guardado, y se cancela al salir', async () => {
    const exam = await empezado({ escritura: true });
    exam.irA('write');
    await conReloj(async (avanzar) => {
      await abrir('/mundo/A1/examen', exam);
      await screen.findByRole('textbox', { name: 'Tu respuesta' });
      escribir('My fam');
      await avanzar(1);
      escribir('My family');
      expect(exam.answerText).not.toHaveBeenCalled();
      await avanzar(2.5);
      expect(exam.answerText.mock.calls).toEqual([[INTENTO, 9, 'My family']]);
      await avanzar(10);
      expect(exam.answerText).toHaveBeenCalledTimes(1);
      escribir('My family is');
      fireEvent.click(screen.getByRole('button', { name: 'Salir del examen' }));
      await avanzar(10);
      expect(exam.answerText.mock.calls.slice(1)).toEqual([[INTENTO, 9, 'My family is']]);
    });
  });

  it('un autoguardado que falló se reintenta al volver la red', async () => {
    const exam = await empezado({ escritura: true });
    exam.irA('write');
    await conReloj(async (avanzar) => {
      const { services } = await abrir('/mundo/A1/examen', exam);
      await screen.findByRole('textbox', { name: 'Tu respuesta' });
      exam.answerText.mockImplementationOnce(sinRed);
      act(() => services.connectivity.setState({ online: false }));
      escribir('Hello');
      await avanzar(4);
      expect(screen.getByRole('alert')).toHaveTextContent('No se pudo guardar');
      act(() => services.connectivity.setState({ online: true }));
      await avanzar(1);
      expect(exam.answerText).toHaveBeenCalledTimes(2);
      expect(exam.textos.get(9)).toBe('Hello');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('textbox', { name: 'Tu respuesta' })).toHaveValue('Hello');
    });
  });

  it('plazo cumplido: avisa a 1 min, guarda lo escrito y envía la última sección sin preguntar', async () => {
    const exam = await empezado({ escritura: true });
    exam.irA('write', 62);
    await conReloj(async (avanzar) => {
      await abrir('/mundo/A1/examen', exam);
      await screen.findByRole('textbox', { name: 'Tu respuesta' });
      expect(screen.getByTestId('exam-time-notice')).toBeEmptyDOMElement();
      await avanzar(3);
      expect(screen.getByTestId('exam-time-notice')).toHaveTextContent('Queda 1 minuto o menos');
      await avanzar(57);
      expect(exam.submit).not.toHaveBeenCalled();
      escribir('A medias');
      await avanzar(3);
      expect(exam.answerText).toHaveBeenLastCalledWith(INTENTO, 9, 'A medias');
      expect(exam.submit).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('exam-result')).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('plazo cumplido a mitad del examen: cierra el aviso abierto y pasa a la siguiente', async () => {
    const exam = await empezado({ escritura: true });
    for (let slot = 1; slot <= 6; slot++) await exam.answer(INTENTO, slot, 1);
    exam.ponerSeccion({ remainingS: 5 });
    await conReloj(async (avanzar) => {
      await abrir('/mundo/A1/examen', exam);
      fireEvent.click(await boton('Siguiente'));
      fireEvent.click(await boton('Terminar sección'));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      await avanzar(6);
      expect(exam.closeSection).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('exam-break')).toHaveTextContent('Escritura');
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('plazo cumplido sin que nada llegue: pasa igual a la siguiente', async () => {
    const exam = await empezado({ escritura: true });
    exam.ponerSeccion({ remainingS: 2 });
    await conReloj(async (avanzar) => {
      await abrir('/mundo/A1/examen', exam);
      await screen.findByRole('radiogroup');
      exam.closeSection.mockImplementation(sinRed);
      exam.status.mockImplementation(sinRed);
      await avanzar(3);
      expect(screen.getByTestId('exam-break')).toHaveTextContent('Sección 2 de 2: Escritura');
    });
  });

  it.each([
    ['responde: vale su resultado, con celebración, sin enviar otra vez', true],
    ['falla: el cierre por plazo envía de nuevo', false],
  ])('el plazo se cumple con el envío en camino y %s', async (_nombre, responde) => {
    const exam = await empezado({ escritura: true });
    for (let slot = 1; slot <= 8; slot++) await exam.answer(INTENTO, slot, 1);
    exam.irA('write', 5);
    const enviar = exam.submit.getMockImplementation()!;
    let soltar!: () => void;
    const espera = new Promise<void>((si) => (soltar = si));
    exam.submit.mockImplementationOnce(async (id) => {
      await espera;
      if (!responde) throw new ExamError('network');
      return enviar(id);
    });
    await conReloj(async (avanzar) => {
      await abrir('/mundo/A1/examen', exam);
      fireEvent.click(await boton('Siguiente'));
      fireEvent.click(await boton('Enviar'));
      await avanzar(7);
      expect(screen.getByTestId('exam-clock')).toHaveTextContent('0:00');
      expect(exam.submit).toHaveBeenCalledTimes(1);
      soltar();
      await avanzar(1);
      expect(exam.submit).toHaveBeenCalledTimes(responde ? 1 : 2);
      expect(screen.getByTestId('exam-result')).toHaveTextContent('¡APROBASTE!');
      expect(screen.getByTestId('confetti')).toBeInTheDocument();
    });
  });

  it('salir guarda también el texto de otra tarea que había fallado', async () => {
    const exam = await empezado({ escritura: true });
    exam.irA('write');
    await abrir('/mundo/A1/examen', exam);
    await screen.findByRole('textbox', { name: 'Tu respuesta' });
    exam.answerText.mockImplementationOnce(sinRed);
    escribir('Primera');
    await tocar('Siguiente');
    await screen.findByRole('alert');
    expect(exam.textos.has(9)).toBe(false);
    escribir('Segunda');
    await tocar('Salir del examen');
    await asentar();
    expect(exam.textos.get(9)).toBe('Primera');
    expect(exam.textos.get(10)).toBe('Segunda');
  });

  it('plazo de la última sin red: «Estamos calificando», y al reintentar envía', async () => {
    const exam = await empezado({ escritura: true });
    exam.irA('write', 2);
    await conReloj(async (avanzar) => {
      await abrir('/mundo/A1/examen', exam);
      await screen.findByRole('textbox', { name: 'Tu respuesta' });
      exam.submit.mockImplementationOnce(sinRed);
      exam.ponerSeccion({ open: false, remainingS: 0 });
      await avanzar(3);
      expect(screen.getByTestId('exam-pending')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
      await avanzar(1);
      expect(exam.submit).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('exam-result')).toBeInTheDocument();
    });
  });

  it('plazo cumplido en habla: detiene, sube a la vez lo pendiente y envía aunque falle', async () => {
    const exam = await empezado({ habla: true });
    exam.irA('speak', 8);
    await conReloj(async (avanzar) => {
      await abrir('/mundo/A1/examen', exam);
      exam.uploadVoice.mockImplementation(sinRed);
      fireEvent.click(await boton('Grabar'));
      fireEvent.click(await boton('Detener'));
      await screen.findByRole('alert');
      fireEvent.click(await boton('Siguiente'));
      fireEvent.click(await boton('Grabar'));
      await boton('Detener');
      await avanzar(9);
      // La que había fallado se reintenta y la que se grababa se detiene y sube.
      expect(exam.uploadVoice.mock.calls.map((c) => c[1]).sort()).toEqual([10, 9, 9]);
      expect(screen.queryByTestId('exam-lost')).toBeNull();
      expect(exam.submit).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('exam-result')).toBeInTheDocument();
    });
  });

  it('al volver al frente ajusta el tiempo sin perder lo escrito', async () => {
    const exam = await empezado({ escritura: true });
    exam.irA('write');
    await abrir('/mundo/A1/examen', exam);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Tu respuesta' }), 'Hi');
    exam.ponerSeccion({ remainingS: 300 });
    await volverAlFrente();
    expect(screen.getByTestId('exam-clock')).toHaveTextContent('5:00');
    expect(screen.getByRole('textbox', { name: 'Tu respuesta' })).toHaveValue('Hi');
    // Si el plazo se cumplió mientras tanto, guarda lo escrito y cierra.
    exam.ponerSeccion({ open: false, remainingS: 0 });
    await volverAlFrente();
    expect(exam.answerText).toHaveBeenCalledWith(INTENTO, 9, 'Hi');
    expect(await screen.findByTestId('exam-result')).toBeInTheDocument();
  });

  it('otra pestaña avanzó: el guardado rechazado relee el estado y muestra la sección actual', async () => {
    const exam = await empezado({ escritura: true });
    await abrir('/mundo/A1/examen', exam);
    const radios = within(await screen.findByRole('radiogroup')).getAllByRole('radio');
    exam.irA('write', 900);
    await userEvent.click(radios[1]!);
    expect(await screen.findByRole('textbox', { name: 'Tu respuesta' })).toBeInTheDocument();
    expect(screen.getByTestId('exam-clock')).toHaveTextContent('15:00');
  });

  it('antes de habla comprueba el micrófono; sin él avisa y se puede seguir', async () => {
    const exam = await empezado({ habla: true });
    exam.ponerSeccion({ open: false, remainingS: 0 });
    const grabadora = grabadoraFingida();
    grabadora.check.mockResolvedValue('not-allowed');
    await abrir('/mundo/A1/examen', exam, { examRecorder: grabadora });
    await tocar('Empezar sección');
    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent('no tiene permiso para usar el micrófono');
    expect(aviso).toHaveTextContent('lo que no grabes vale 0');
    expect(exam.startSection).not.toHaveBeenCalled();
    await tocar('Seguir sin micrófono');
    expect(await screen.findByTestId('exam-speak')).toBeInTheDocument();
  });

  it('función del servidor sin secciones: error con «Reintentar», nunca «Enviar»', async () => {
    const exam: Fingido = await empezado({});
    const viejo = await exam.status();
    exam.status.mockResolvedValue({ ...viejo, attempt: { ...viejo.attempt!, section: null } });
    await abrir('/mundo/A1/examen', exam);
    expect(await boton('Reintentar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();
    expect(screen.queryByTestId('exam-progress')).toBeNull();
  });

  it('un resultado de hoy no tapa el intento en curso', async () => {
    const result = { attemptId: 'ayer', level: 'A1' as const, passed: false, scores: null };
    const exam = examenFingido({ result });
    await exam.start();
    await abrir('/mundo/A1/examen', exam);
    expect(await screen.findByTestId('exam-progress')).toBeInTheDocument();
    expect(screen.queryByTestId('exam-result')).toBeNull();
  });
});

describe('simulacro (historia 8)', () => {
  it('la misma pantalla en su modo, con sus textos; ✕ vuelve a la preparación', async () => {
    const exam = examenFingido({}, { escritura: true });
    await exam.start();
    const { router } = await abrir('/mundo/A1/simulacro', exam);
    expect(await screen.findByTestId('exam-progress')).toHaveTextContent('Pregunta 1 de 8');
    for (let i = 0; i < 7; i++)
      await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await userEvent.click(screen.getByRole('button', { name: 'Terminar sección' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByText('Terminar sección'));
    await userEvent.click(await screen.findByRole('button', { name: 'Empezar sección' }));
    await screen.findByRole('textbox', { name: 'Tu respuesta' });
    expect(exam.closeSection).toHaveBeenCalledWith(INTENTO, 'read', 'simulacro');
    expect(exam.startSection).toHaveBeenCalledWith(INTENTO, 'write', 'simulacro');
    exam.submit.mockRejectedValueOnce(new ExamError('unavailable'));
    await userEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(exam.submit).toHaveBeenCalledWith(INTENTO, 'simulacro');
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo enviar el simulacro');
    expect(new Set(exam.status.mock.calls.map((c) => (c as unknown[])[0]))).toEqual(
      new Set(['simulacro']),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Salir del simulacro' }));
    expect(router.state.location.pathname).toBe('/mundo/A1/preparacion');
  });

  it('calificándose: «Estamos calificando tu simulacro» y se sale a la preparación', async () => {
    const attempt = { id: INTENTO, level: 'A1' as const, section: null, questions: [] };
    const exam = examenFingido({ attempt: { ...attempt, status: 'pendiente_ia' } });
    const { router } = await abrir('/mundo/A1/simulacro', exam);
    expect(await screen.findByTestId('exam-pending')).toHaveTextContent('calificando tu simulacro');
    await userEvent.click(screen.getByRole('button', { name: 'Volver a la preparación' }));
    expect(router.state.location.pathname).toBe('/mundo/A1/preparacion');
  });

  it('sin intento ni resultado, o con una función anterior (`invalid`), va a la preparación', async () => {
    for (const exam of [examenFingido(), examenFingido(new ExamError('invalid'))]) {
      const { router, unmount } = await abrir('/mundo/A1/simulacro', exam);
      await screen.findByTestId('exam-prep-A1');
      expect(router.state.location.pathname).toBe('/mundo/A1/preparacion');
      unmount();
    }
  });
});
