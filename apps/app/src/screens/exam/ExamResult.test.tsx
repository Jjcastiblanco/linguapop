// @vitest-environment jsdom
import { buildTestLevelPacks, type ExerciseSkill, type Level } from '@linguapop/content';
import {
  ExamError,
  exercisesOfLesson,
  type ExamAppeal,
  type ExamRemote,
  type ExamScores,
  type ExamStatus,
  type PendingEvent,
  type ProgressEvent,
} from '@linguapop/domain';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryPackStore } from '../../composition/adapters/indexeddb-pack-store';
import {
  crearServicios,
  interruptorFingido,
  memoria,
  paquetesFingidos,
  relojFalso,
  renderApp,
} from '../../test/helpers';

const [A1, A2] = buildTestLevelPacks();
const INTENTO = '00000000-0000-4000-8000-0000000000e1';

const notas = (n: Partial<ExamScores> & { total: number }): ExamScores => ({
  read: null,
  write: null,
  listen: null,
  speak: null,
  ...n,
});

const base: ExamStatus = {
  level: 'A1',
  canStart: false,
  blocked: 'attempt_used',
  detail: null,
  reopensAt: null,
  attempt: null,
  result: null,
  annulled: null,
  appeals: [],
  mocks: { used: 0, limit: 2, passed: true },
  sections: [{ skill: 'read', count: 8, minutes: 20 }],
};

/** Estado con el resultado de hoy ya calificado. */
const conResultado = (
  passed: boolean,
  scores: ExamScores | null,
  extra: Partial<ExamStatus> = {},
): ExamStatus => ({
  ...base,
  ...extra,
  result: { attemptId: INTENTO, level: extra.level ?? 'A1', passed, scores },
});

function examenFijo(estado: ExamStatus): ExamRemote {
  return {
    available: () => true,
    status: vi.fn(async () => estado),
    start: vi.fn(async () => estado),
    answer: vi.fn(async () => undefined),
    answerText: vi.fn(async () => undefined),
    listen: vi.fn(async () => ({ url: 'https://audio.test/1.mp3', plays: 1 })),
    uploadVoice: vi.fn(async () => ({ takes: 1 })),
    voiceSettled: vi.fn(async () => undefined),
    closeSection: vi.fn(async () => estado),
    startSection: vi.fn(async () => estado),
    submit: vi.fn(async () => estado),
    appeal: vi.fn(async () => estado),
  };
}

/** Un intento abierto de una pregunta; enviarlo devuelve `alEnviar`. */
function examenDeUna(alEnviar: ExamStatus): ExamRemote {
  const abierto: ExamStatus = {
    ...base,
    blocked: 'attempt_open',
    attempt: {
      id: INTENTO,
      status: 'abierto',
      level: 'A1',
      section: { skill: 'read', open: true, remainingS: 1200, next: null },
      questions: [
        {
          slot: 1,
          skill: 'read',
          passage: 'Tom has 2 apples.',
          question: 'How many apples?',
          options: ['1', '2'],
          answer: null,
          text: null,
        },
      ],
    },
  };
  return { ...examenFijo(abierto), submit: vi.fn(async () => alEnviar) };
}

async function abrir(
  exam: ExamRemote,
  opts: {
    antes?: PendingEvent[];
    canListen?: boolean;
    sinPaquete?: boolean;
    /** A2 en el servidor: publicado (por defecto), sin publicar o con la descarga colgada. */
    a2?: 'publicado' | 'sin-publicar' | 'colgado';
    ruta?: string;
  } = {},
) {
  const packStore = createMemoryPackStore();
  if (!opts.sinPaquete) await packStore.put('A1', { version: 1, content: A1! });
  const speech = {
    capabilities: () => ({ canSpeak: true, canListen: opts.canListen ?? true }),
    speak: vi.fn(async () => true),
    listen: vi.fn(),
    cancel: vi.fn(),
  };
  const a2 = opts.a2 ?? 'publicado';
  const fingido = paquetesFingidos(
    opts.sinPaquete
      ? 'sin-red'
      : {
          A1: { version: 1, content: A1! },
          ...(a2 === 'sin-publicar' ? {} : { A2: { version: 1, content: A2! } }),
        },
  ).remoto;
  const remoto: typeof fingido = {
    ...fingido,
    latest: (level) =>
      a2 === 'colgado' && level === 'A2' ? new Promise(() => undefined) : fingido.latest(level),
  };
  const services = await crearServicios({
    storage: memoria().storage,
    clock: relojFalso(),
    featureFlags: interruptorFingido(true),
    levelPackRemote: remoto,
    packStore,
    exam,
    speech: speech as never,
  });
  if (opts.antes?.length) await services.progress.getState().record(opts.antes);
  const requestSync = vi.fn();
  services.requestSync = requestSync;
  const play = vi.spyOn(services.composition.sound, 'play').mockImplementation(() => undefined);
  return { services, requestSync, play, ...renderApp(services, opts.ruta ?? '/mundo/A1/examen') };
}

/** Ids de los ejercicios de una habilidad en las lecciones de A1, en orden. */
function idsDe(skill: ExerciseSkill): string[] {
  const out: string[] = [];
  for (const u of A1!.units)
    for (const l of u.lessons)
      for (const e of exercisesOfLesson(u, l))
        if (e.skill === skill && !out.includes(e.id)) out.push(e.id);
  return out;
}

const fallar = (ids: string[]): PendingEvent[] =>
  ids.map((exerciseId) => ({
    type: 'exercise_answered@1',
    payload: { exerciseId, correct: false, mode: 'lesson' },
  }));

const nivelAprobado = (level: Level): ProgressEvent => ({
  id: '00000000-0000-4000-8000-0000000000f1',
  type: 'server.level_passed@1',
  occurredAt: '2026-10-27T12:00:00.000Z',
  contentVersion: 1,
  payload: { level, attempt_id: INTENTO },
});

describe('«¡APROBASTE!»', () => {
  it('al llegar de enviar: confeti, win una vez, insignia, «Ya eres», línea del nivel, nota y barras', async () => {
    const aprobado = conResultado(true, notas({ read: 86, total: 86 }));
    const { play } = await abrir(examenDeUna(aprobado));
    const opciones = await screen.findByRole('radiogroup');
    await userEvent.click(within(opciones).getAllByRole('radio')[1]!);
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));

    const resultado = await screen.findByTestId('exam-result');
    expect(screen.getByRole('status')).toHaveTextContent('¡APROBASTE!');
    expect(screen.getByTestId('confetti')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Insignia de nivel A1' })).toHaveTextContent('A1');
    expect(resultado).toHaveTextContent('Ya eres A1');
    expect(resultado).toHaveTextContent('Puedes presentarte y hablar de ti con frases sencillas.');
    expect(resultado).toHaveTextContent('Nota 86 % · nivel alcanzado en LinguaPop');
    expect(screen.getByRole('progressbar', { name: 'Lectura, 86 %' })).toBeInTheDocument();
    // Solo las habilidades con nota.
    expect(screen.queryByTestId('exam-skill-listen')).toBeNull();
    expect(resultado.textContent).not.toMatch(/\p{Extended_Pictographic}|certificado|oficial/iu);
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledWith('win');
  });

  it('al volver a abrir la pantalla con el resultado: sin confeti ni sonido', async () => {
    const { play } = await abrir(examenFijo(conResultado(true, notas({ read: 80, total: 80 }))));
    await screen.findByTestId('exam-result');
    expect(screen.queryByTestId('confetti')).toBeNull();
    expect(play).not.toHaveBeenCalled();
  });

  /** «Ir a A2» con la sincronización que trae A1 aprobado al pedirla. */
  async function irA2(opts: Parameters<typeof abrir>[1] = {}) {
    const abierto = await abrir(
      examenFijo(conResultado(true, notas({ read: 80, total: 80 }))),
      opts,
    );
    const { services, requestSync } = abierto;
    requestSync.mockImplementation(() => {
      const { events } = services.progress.getState();
      void services.progress.getState().importEvents([...events, nivelAprobado('A1')]);
    });
    return { ...abierto, boton: await screen.findByRole('button', { name: 'Ir a A2' }) };
  }

  it('«Ir a A2» espera el nivel aprobado y el paquete listo, y abre el mundo A2', async () => {
    const { router, requestSync, boton } = await irA2();
    await userEvent.click(boton);
    expect(requestSync).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('world-screen-A2')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/mundo/A2');
  });

  it('si A2 no se puede bajar (sin publicar, ahorro de datos o error), al mapa enseguida', async () => {
    const { router, services, boton } = await irA2({ a2: 'sin-publicar' });
    await userEvent.click(boton);
    await waitFor(() => expect(router.state.location.pathname).toBe('/aprender'));
    expect(services.levelPacks.getState().status.A2).toBe('missing');
  });

  it('si A2 sigue bajándose a los 10 s, va al mapa', async () => {
    const { router, services, boton } = await irA2({ a2: 'colgado' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      act(() => boton.click());
      expect(screen.getByText('Abriendo A2…')).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9_000);
      });
      expect(services.levelPacks.getState().status.A2).toBe('downloading');
      expect(router.state.location.pathname).toBe('/mundo/A1/examen');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(router.state.location.pathname).toBe('/aprender');
  });

  it('si la sincronización no llega en 10 s, va al mapa', async () => {
    const { router } = await abrir(examenFijo(conResultado(true, notas({ read: 80, total: 80 }))));
    const boton = await screen.findByRole('button', { name: 'Ir a A2' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      act(() => boton.click());
      expect(screen.getByText('Abriendo A2…')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(10_000));
    } finally {
      vi.useRealTimers();
    }
    expect(router.state.location.pathname).toBe('/aprender');
  });

  it('C2 aprobado: «Ir al mapa»', async () => {
    const { router } = await abrir(
      examenFijo(conResultado(true, notas({ read: 90, total: 90 }), { level: 'C2' })),
    );
    expect(await screen.findByText(/Ya eres C2/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Ir al mapa' }));
    expect(router.state.location.pathname).toBe('/aprender');
  });
});

describe('«Esta vez no»', () => {
  it('nombra la habilidad que faltó, la regla, barras con la marca y hasta 3 refuerzos', async () => {
    const fallados = idsDe('write').slice(0, 4);
    const { router, requestSync } = await abrir(
      examenFijo(
        conResultado(false, notas({ read: 100, write: 43, total: 72 }), {
          reopensAt: '2026-10-28T05:00:00.000Z',
        }),
      ),
      { antes: fallar(fallados) },
    );
    const resultado = await screen.findByTestId('exam-result');
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('Esta vez no.');
    expect(screen.getByTestId('exam-missing')).toHaveTextContent(
      'Te faltó escritura (43 %). Nota 72 %: necesitas 75 % y 60 % en cada habilidad.',
    );
    expect(
      screen.getByRole('progressbar', { name: 'Escritura, 43 %, por reforzar' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('exam-skill-write')).toHaveAttribute('data-tone', 'weak');
    const refuerzos = screen.getByTestId('exam-reinforce');
    expect(refuerzos).toHaveTextContent('Te preparé 3 refuerzos');
    expect(within(refuerzos).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByTestId('exam-reopens')).toHaveTextContent('Vuelve mañana a las 5:00 a. m.');
    expect(resultado.textContent).not.toMatch(/\p{Extended_Pictographic}|APROBASTE/u);
    await userEvent.click(screen.getByRole('button', { name: 'Empezar refuerzos' }));
    expect(requestSync).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname).toBe('/practicar/sesion');
  });

  it('solo por el total: dice que faltó la nota total, sin nombrar habilidad', async () => {
    await abrir(examenFijo(conResultado(false, notas({ read: 70, listen: 70, total: 70 }))));
    expect(await screen.findByTestId('exam-missing')).toHaveTextContent(
      'Te faltó la nota total. Nota 70 %',
    );
    expect(screen.getByTestId('exam-missing').textContent).not.toMatch(/lectura|escucha/);
    expect(screen.queryByTestId('exam-reopens')).toBeNull();
  });

  it('varias bajo 60: la más baja primero y la otra', async () => {
    await abrir(
      examenFijo(conResultado(false, notas({ read: 55, write: 40, listen: 90, total: 62 }))),
    );
    expect(await screen.findByTestId('exam-missing')).toHaveTextContent(
      'Te faltó escritura (40 %) y lectura (55 %).',
    );
  });

  it('la más baja (escucha) sin errores pendientes y lectura con ellos: refuerzos de lectura que se abren', async () => {
    const fallados = idsDe('read').slice(0, 2);
    const { router, services } = await abrir(
      examenFijo(conResultado(false, notas({ read: 50, listen: 25, write: 90, total: 55 }))),
      { antes: fallar(fallados) },
    );
    const refuerzos = await screen.findByTestId('exam-reinforce');
    expect(refuerzos).toHaveTextContent('Te preparé 2 refuerzos');
    await userEvent.click(screen.getByRole('button', { name: 'Empezar refuerzos' }));
    expect(router.state.location.pathname).toBe('/practicar/sesion');
    const sesion = services.lesson.getState().lesson!;
    expect(sesion.config.exercises.map((e) => e.id)).toEqual(fallados);
  });

  it('sin errores pendientes: ejercicios aún no aprendidos de la habilidad que faltó', async () => {
    await abrir(examenFijo(conResultado(false, notas({ read: 50, total: 50 }))));
    const refuerzos = await screen.findByTestId('exam-reinforce');
    expect(within(refuerzos).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Empezar refuerzos' })).toBeInTheDocument();
  });

  it('solo faltó habla y no hay micrófono: sin refuerzos', async () => {
    await abrir(examenFijo(conResultado(false, notas({ read: 90, speak: 20, total: 55 }))), {
      canListen: false,
    });
    await screen.findByTestId('exam-result');
    expect(screen.queryByTestId('exam-reinforce')).toBeNull();
  });

  it('con todo aprendido: «Sigue con las lecciones de A1» al mundo', async () => {
    const { router } = await abrir(
      examenFijo(conResultado(false, notas({ read: 50, total: 50 }))),
      {
        antes: idsDe('read').map((exerciseId) => ({
          type: 'exercise_answered@1',
          payload: { exerciseId, correct: true, mode: 'lesson' },
        })),
      },
    );
    await screen.findByTestId('exam-result');
    expect(screen.queryByTestId('exam-reinforce')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Sigue con las lecciones de A1' }));
    expect(router.state.location.pathname).toBe('/mundo/A1');
  });

  it('sin el paquete del nivel: barras y nota, sin refuerzos', async () => {
    await abrir(examenFijo(conResultado(false, notas({ read: 50, total: 50 }))), {
      sinPaquete: true,
    });
    await screen.findByTestId('exam-result');
    expect(screen.getByTestId('exam-bars')).toBeInTheDocument();
    expect(screen.queryByTestId('exam-reinforce')).toBeNull();
    expect(screen.getByRole('button', { name: 'Volver al mapa' })).toBeInTheDocument();
  });
});

describe('resultado del simulacro (historia 8)', () => {
  const ruta = '/mundo/A1/simulacro';
  const altas = notas({ read: 80, total: 80 });
  const libre = { canStart: true, blocked: null } as const;

  it('aprobado recién enviado: sobrio, con las notas y «Presentar el examen» hacia la preparación', async () => {
    const aprobado = conResultado(true, altas, {
      ...libre,
      mocks: { used: 1, limit: 2, passed: true },
    });
    const { router, play } = await abrir(examenDeUna(aprobado), { ruta });
    const opciones = await screen.findByRole('radiogroup');
    await userEvent.click(within(opciones).getAllByRole('radio')[1]!);
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    const resultado = await screen.findByTestId('exam-result');
    expect(resultado).toHaveTextContent('Simulacro aprobado');
    expect(resultado).toHaveTextContent('Nota 80 %');
    expect(screen.getByRole('progressbar', { name: 'Lectura, 80 %' })).toBeInTheDocument();
    expect(resultado.textContent).not.toMatch(/APROBASTE|Ya eres|nivel alcanzado|Vuelve mañana/);
    expect(screen.queryByTestId('confetti')).toBeNull();
    expect(screen.queryByTestId('exam-badge')).toBeNull();
    expect(play).not.toHaveBeenCalledWith('win');
    await userEvent.click(screen.getByRole('button', { name: 'Presentar el examen' }));
    expect(router.state.location.pathname).toBe('/mundo/A1/preparacion');
  });

  it('aprobado pero con el progreso reiniciado: pide otro y no ofrece el examen', async () => {
    const perdido = conResultado(true, altas, {
      ...libre,
      mocks: { used: 1, limit: 2, passed: false },
    });
    await abrir(examenFijo(perdido), { ruta });
    expect(await screen.findByTestId('exam-result')).toHaveTextContent(
      'Tu progreso se reinició: haz otro simulacro',
    );
    expect(screen.queryByRole('button', { name: 'Presentar el examen' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Volver a la preparación' })).toBeInTheDocument();
  });

  it('el de un nivel ya superado: ni reinicio ni examen', async () => {
    const viejo: ExamStatus = {
      ...conResultado(true, altas, { ...libre, mocks: { used: 1, limit: 2, passed: true } }),
      level: 'A2',
    };
    await abrir(examenFijo(viejo), { ruta });
    expect(await screen.findByTestId('exam-result')).not.toHaveTextContent('se reinició');
    expect(screen.queryByRole('button', { name: 'Presentar el examen' })).toBeNull();
  });

  it('reprobado: qué faltó, cuántos quedan sin «Vuelve mañana», y los refuerzos vuelven a la preparación', async () => {
    const bajo = conResultado(false, notas({ read: 50, total: 50 }), {
      ...libre,
      mocks: { used: 1, limit: 2, passed: false },
    });
    const { router, services } = await abrir(examenFijo(bajo), { ruta });
    expect(await screen.findByTestId('exam-result')).toHaveTextContent('Simulacro sin aprobar');
    expect(screen.getByTestId('exam-missing')).toHaveTextContent('Te faltó lectura (50 %)');
    expect(screen.getByTestId('mock-left')).toHaveTextContent('Te queda 1 simulacro hoy.');
    expect(screen.queryByTestId('exam-reopens')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Presentar el examen' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Empezar refuerzos' }));
    expect(router.state.location.pathname).toBe('/practicar/sesion');
    expect(router.state.location.state).toEqual({ exitTo: '/mundo/A1/preparacion' });
    act(() => services.lesson.getState().clear());
    expect(await screen.findByTestId('exam-prep-A1')).toBeInTheDocument();
  });

  it('reprobado el último del día con uno aprobado antes: la hora, y el examen sigue abierto', async () => {
    const bajo = conResultado(false, notas({ read: 50, total: 50 }), {
      reopensAt: '2026-10-28T05:00:00.000Z',
      mocks: { used: 2, limit: 2, passed: true },
    });
    await abrir(examenFijo(bajo), { ruta });
    expect(await screen.findByTestId('exam-reopens')).toHaveTextContent('Vuelve mañana a las 5:00');
    expect(screen.queryByTestId('mock-left')).toBeNull();
    expect(screen.getByRole('button', { name: 'Presentar el examen' })).toBeInTheDocument();
  });
});

describe('apelación', () => {
  const reprobado = (extra: Partial<ExamStatus> = {}) =>
    conResultado(false, notas({ read: 100, write: 50, speak: 40, total: 63 }), extra);
  const mia = (extra: Partial<ExamAppeal> = {}): ExamAppeal => ({
    attemptId: INTENTO,
    level: 'A1',
    skills: ['write'],
    revision: 1,
    outcome: null,
    ...extra,
  });
  const boton = () => screen.queryByRole('button', { name: 'No estoy de acuerdo con mi nota' });

  it('pide habilidad y razón, la envía y queda «En revisión» sin salir del resultado', async () => {
    const exam = examenFijo(reprobado());
    // La respuesta puede no traer ya el resultado de hoy (medianoche): la pantalla sigue igual.
    exam.appeal = vi.fn(async () => ({ ...base, appeals: [mia()] }));
    await abrir(exam);
    await screen.findByTestId('exam-result');
    await userEvent.click(boton()!);
    const hoja = within(screen.getByRole('dialog'));
    const enviar = hoja.getByRole('button', { name: 'Enviar' });
    await userEvent.type(hoja.getByRole('textbox'), '  Sí conté de mi casa  ');
    expect(enviar).toBeDisabled();
    await userEvent.click(hoja.getByRole('checkbox', { name: 'Escritura' }));
    await userEvent.click(enviar);
    expect(exam.appeal).toHaveBeenCalledExactlyOnceWith(INTENTO, ['write'], 'Sí conté de mi casa');
    expect(await screen.findByTestId('exam-appeal')).toHaveTextContent('En revisión');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(boton()).toBeNull();
    expect(screen.getByTestId('exam-bars')).toBeInTheDocument();
  });

  it.each([
    [new ExamError('invalid', { detail: 'no_apelable' }), /ya no se puede revisar/],
    [new ExamError('network'), /Necesitas conexión para esto/],
    [new ExamError('unavailable'), /No se pudo enviar/],
  ])('%s: lo dice y conserva el texto', async (error, texto) => {
    const exam = examenFijo(reprobado());
    exam.appeal = vi.fn(() => Promise.reject(error));
    await abrir(exam);
    await screen.findByTestId('exam-result');
    await userEvent.click(boton()!);
    const hoja = within(screen.getByRole('dialog'));
    await userEvent.click(hoja.getByRole('checkbox', { name: 'Habla' }));
    await userEvent.type(hoja.getByRole('textbox'), 'Creo que se entendía');
    await userEvent.click(hoja.getByRole('button', { name: 'Enviar' }));
    expect(await hoja.findByRole('alert')).toHaveTextContent(texto);
    expect(hoja.getByRole('textbox')).toHaveValue('Creo que se entendía');
    expect(hoja.getByRole('button', { name: 'Enviar' })).toBeEnabled();
  });

  it('ya apelado: «En revisión» sin botón; la de otro intento no cuenta', async () => {
    const { unmount } = await abrir(examenFijo(reprobado({ appeals: [mia()] })));
    expect(await screen.findByTestId('exam-appeal')).toHaveTextContent('En revisión');
    expect(boton()).toBeNull();
    unmount();
    await abrir(examenFijo(reprobado({ appeals: [mia({ attemptId: 'otro' })] })));
    await screen.findByTestId('exam-result');
    expect(boton()).toBeInTheDocument();
  });

  it('revisada y sin aprobar: dice en qué quedó y por qué', async () => {
    const scores = notas({ read: 100, write: 50, speak: 40, total: 63 });
    const outcome = { reason: 'Faltan datos', previous: scores, scores, passed: false };
    await abrir(examenFijo(reprobado({ appeals: [mia({ revision: 2, outcome })] })));
    const nota = await screen.findByTestId('exam-appeal');
    expect(nota).toHaveTextContent('Tu nota se mantiene');
    expect(nota).toHaveTextContent('Respuesta: Faltan datos');
  });

  it.each<[string, ExamStatus, string]>([
    ['aprobado', conResultado(true, notas({ write: 80, total: 80 })), '/mundo/A1/examen'],
    ['simulacro', reprobado(), '/mundo/A1/simulacro'],
    ['función anterior', reprobado({ appeals: null }), '/mundo/A1/examen'],
    [
      'sin habilidades con IA',
      conResultado(false, notas({ read: 40, total: 40 })),
      '/mundo/A1/examen',
    ],
  ])('%s: sin botón', async (_caso, estado, ruta) => {
    await abrir(examenFijo(estado), { ruta });
    await screen.findByTestId('exam-result');
    expect(boton()).toBeNull();
  });
});
