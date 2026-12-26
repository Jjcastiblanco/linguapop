// @vitest-environment jsdom
import { buildTestLevelPacks } from '@linguapop/content';
import {
  ExamError,
  type ExamAttemptStatus,
  type ExamMode,
  type ExamRemote,
  type ExamStatus,
} from '@linguapop/domain';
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
const INTENTO = '00000000-0000-4000-8000-0000000000a1';
const MANANA = '2026-10-28T05:00:00.000Z';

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
  mocks: { used: 0, limit: 2, passed: false },
  sections: [
    { skill: 'read', count: 8, minutes: 20 },
    { skill: 'speak', count: 2, minutes: 15 },
  ],
};
const cerrado = (detail: string): Partial<ExamStatus> => ({
  canStart: false,
  blocked: 'not_eligible',
  detail,
});
const intento = (status: ExamAttemptStatus, level: 'A1' | 'A2' = 'A1'): Partial<ExamStatus> => ({
  canStart: false,
  blocked: 'attempt_open',
  attempt: { id: INTENTO, status, level, section: null, questions: [] },
});
const resultado = (passed: boolean): Partial<ExamStatus> => ({
  result: {
    attemptId: INTENTO,
    level: 'A1',
    passed,
    scores: { read: 80, write: null, listen: null, speak: null, total: 80 },
  },
});

type Respuesta = Partial<ExamStatus> | ExamError;

/** Abre la preparación de A1 con lo que `estado` responde en cada modo. */
async function preparar(
  simulacro: Respuesta,
  examen: Respuesta = cerrado('sin_simulacro'),
  { online = true } = {},
) {
  let enCurso = 0;
  const orden: string[] = [];
  const status = vi.fn(async (mode: ExamMode = 'examen'): Promise<ExamStatus> => {
    orden.push(mode);
    expect(++enCurso).toBe(1);
    await Promise.resolve();
    enCurso -= 1;
    const r = mode === 'simulacro' ? simulacro : examen;
    if (r instanceof ExamError) throw r;
    return { ...base, ...r };
  });
  const exam: ExamRemote = {
    available: () => true,
    status,
    start: vi.fn(async () => base),
    answer: vi.fn(async () => undefined),
    answerText: vi.fn(async () => undefined),
    listen: vi.fn(async () => ({ url: 'https://audio.test/1.mp3', plays: 1 })),
    uploadVoice: vi.fn(async () => ({ takes: 1 })),
    voiceSettled: vi.fn(async () => undefined),
    closeSection: vi.fn(async () => base),
    startSection: vi.fn(async () => base),
    submit: vi.fn(async () => base),
    appeal: vi.fn(async () => base),
  };
  const examRecorder = {
    check: vi.fn<ExamRecorder['check']>(async () => null),
    start: vi.fn<ExamRecorder['start']>(),
  };
  const packStore = createMemoryPackStore();
  await packStore.put('A1', { version: 1, content: A1! });
  const services = await crearServicios({
    storage: memoria().storage,
    clock: relojFalso(),
    featureFlags: interruptorFingido(true),
    levelPackRemote: paquetesFingidos({ A1: { version: 1, content: A1! } }).remoto,
    packStore,
    exam,
    examRecorder,
  });
  if (!online) services.connectivity.setState({ online: false });
  const { router } = renderApp(services, '/mundo/A1/preparacion');
  await screen.findByTestId('exam-prep-A1');
  await act(async () => undefined);
  const tarjeta = (modo: ExamMode) => screen.queryByTestId(`prep-${modo}`);
  return { router, services, exam, examRecorder, orden, tarjeta };
}

const boton = (name: string | RegExp) => screen.queryByRole('button', { name });

describe('preparación: el simulacro', () => {
  it('pide el estado del simulacro y después el del examen; reglas, micrófono y «Empezar»', async () => {
    const { router, exam, examRecorder, orden, tarjeta } = await preparar({});
    expect(orden).toEqual(['simulacro', 'examen']);
    expect(screen.getByTestId('skill-bars')).toBeInTheDocument();
    expect(screen.getByTestId('prep-left')).toHaveTextContent('Te quedan 2 simulacros hoy.');
    expect(tarjeta('examen')).toHaveTextContent('Aprueba un simulacro para abrir el examen de A1.');
    expect(within(tarjeta('examen')!).queryByRole('button')).toBeNull();

    await userEvent.click(boton('Empezar simulacro')!);
    const reglas = await screen.findByTestId('exam-rules');
    expect(reglas).toHaveTextContent('Lectura: 8 preguntas · 20 min');
    expect(reglas).toHaveTextContent('hasta 2 simulacros por día');
    expect(reglas).toHaveTextContent('necesitas el micrófono');
    expect(reglas).not.toHaveTextContent('un intento por día');

    examRecorder.check.mockResolvedValueOnce('not-allowed');
    await userEvent.click(boton('Empezar')!);
    expect(await screen.findByRole('alert')).toHaveTextContent('El simulacro no empezó');
    expect(exam.start).not.toHaveBeenCalled();
    await userEvent.click(boton('Empezar')!);
    expect(exam.start).toHaveBeenCalledWith('simulacro');
    expect(router.state.location.pathname).not.toBe('/mundo/A1/examen');
  });

  it('sin cupo de IA: lo dice y no empieza', async () => {
    const { exam } = await preparar({});
    vi.mocked(exam.start).mockRejectedValue(new ExamError('quota'));
    await userEvent.click(boton('Empezar simulacro')!);
    await userEvent.click(boton('Empezar')!);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Ahora no hay cupo para el simulacro. Inténtalo más tarde.',
    );
  });

  it('los dos usados: la hora en que reabre, y el resultado se puede volver a ver', async () => {
    const { tarjeta, router } = await preparar({
      ...resultado(false),
      canStart: false,
      blocked: 'attempt_used',
      reopensAt: MANANA,
      mocks: { used: 2, limit: 2, passed: false },
    });
    expect(tarjeta('simulacro')).toHaveTextContent('Vuelve mañana a las 5:00 a. m.');
    expect(boton('Empezar simulacro')).toBeNull();
    await userEvent.click(boton('Ver mi resultado')!);
    expect(router.state.location.pathname).toBe('/mundo/A1/simulacro');
  });

  it('abierto: «Continuar simulacro»; el de otro nivel, con su nombre y su ruta', async () => {
    await preparar(intento('abierto'));
    expect(boton('Continuar simulacro')).toBeInTheDocument();
  });
  it('abierto de otro nivel', async () => {
    const { router } = await preparar(intento('abierto', 'A2'));
    const visitadas: string[] = [];
    router.subscribe((s) => visitadas.push(s.location.pathname));
    await userEvent.click(boton('Continuar simulacro de A2')!);
    expect(visitadas).toContain('/mundo/A2/simulacro');
  });

  it('calificándose: lo dice y deja reintentar', async () => {
    const { tarjeta, orden } = await preparar(intento('pendiente_ia'));
    expect(tarjeta('simulacro')).toHaveTextContent('Estamos calificando tu simulacro.');
    await userEvent.click(
      within(tarjeta('simulacro')!).getByRole('button', { name: 'Reintentar' }),
    );
    expect(orden).toEqual(['simulacro', 'examen', 'simulacro', 'examen']);
  });

  it('anulado: se puede repetir', async () => {
    const { tarjeta } = await preparar({ annulled: { attemptId: INTENTO, level: 'A1' } });
    expect(tarjeta('simulacro')).toHaveTextContent(
      'No pudimos calificar tu último simulacro de A1',
    );
    expect(boton('Empezar simulacro')).toBeInTheDocument();
  });

  it('aprobado antes de un reinicio: pide otro', async () => {
    const { tarjeta } = await preparar({
      ...resultado(true),
      mocks: { used: 1, limit: 2, passed: false },
    });
    expect(tarjeta('simulacro')).toHaveTextContent('Tu progreso se reinició: haz otro simulacro');
    expect(tarjeta('simulacro')).toHaveTextContent('Te queda 1 simulacro hoy.');
  });

  it.each<[string, Respuesta]>([
    ['sin banco', cerrado('sin_banco')],
    ['sin calibrar', cerrado('not_calibrated')],
    ['con una función anterior a los simulacros (`invalid`)', new ExamError('invalid')],
  ])('%s: «aún no está listo», con los refuerzos', async (_nombre, estado) => {
    const { tarjeta, orden } = await preparar(estado, cerrado('sin_banco'));
    expect(tarjeta('simulacro')).toHaveTextContent('El simulacro de A1 aún no está listo');
    expect(boton('Empezar simulacro')).toBeNull();
    expect(screen.getByTestId('skill-bars')).toBeInTheDocument();
    expect(orden).toEqual(['simulacro', 'examen']);
    expect(tarjeta('examen')).toBeNull();
  });

  it('si el servidor dice otro nivel no ofrece empezar nada', async () => {
    const { tarjeta } = await preparar({ level: 'A2' }, { level: 'A2' });
    expect(tarjeta('simulacro')).toHaveTextContent('Tu nivel ahora es A2.');
    expect(boton(/Empezar|Presentar/)).toBeNull();
    expect(tarjeta('examen')).toBeNull();
  });

  it('con C2 aprobado: ni simulacro ni examen', async () => {
    const { tarjeta } = await preparar(cerrado('c2'), cerrado('c2'));
    expect(tarjeta('simulacro')).toBeNull();
    expect(tarjeta('examen')).toBeNull();
  });

  it.each(['signed-out', 'flag-off'] as const)('%s: solo las barras', async (motivo) => {
    const { tarjeta, orden } = await preparar(new ExamError(motivo));
    expect(tarjeta('simulacro')).toBeNull();
    expect(tarjeta('examen')).toBeNull();
    expect(orden).toEqual(['simulacro']);
  });

  it('si falla el estado del simulacro: error y «Reintentar», y el examen sigue a la vista', async () => {
    const { tarjeta, orden } = await preparar(new ExamError('unavailable'), intento('abierto'));
    expect(tarjeta('simulacro')).toHaveTextContent('No se pudo cargar el simulacro.');
    expect(boton('Continuar')).toBeInTheDocument();
    await userEvent.click(boton('Reintentar')!);
    expect(orden).toEqual(['simulacro', 'examen', 'simulacro', 'examen']);
  });

  it('«Reintentar» con el estado del examen aún en curso espera a que termine', async () => {
    const { exam, orden } = await preparar(intento('pendiente_ia'));
    let soltar = () => {};
    vi.mocked(exam.status)
      .mockImplementationOnce(async () => ({ ...base, ...intento('pendiente_ia') }))
      .mockImplementationOnce(
        () =>
          new Promise((listo) => (soltar = () => listo({ ...base, ...cerrado('sin_simulacro') }))),
      );
    await userEvent.click(boton('Reintentar')!);
    expect(exam.status).toHaveBeenCalledTimes(4);
    await userEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
    expect(exam.status).toHaveBeenCalledTimes(4);
    await act(async () => soltar());
    expect(exam.status).toHaveBeenCalledTimes(6);
    expect(orden).toEqual(['simulacro', 'examen', 'simulacro', 'examen']);
  });
});

describe('preparación: sin conexión y refuerzos', () => {
  it('sin conexión: barras sí; el simulacro dice «Necesitas conexión para esto»', async () => {
    const { tarjeta, exam, services } = await preparar({}, {}, { online: false });
    expect(screen.getByTestId('skill-bars')).toBeInTheDocument();
    expect(tarjeta('simulacro')).toHaveTextContent('Necesitas conexión para esto');
    expect(tarjeta('examen')).toBeNull();
    expect(exam.status).not.toHaveBeenCalled();
    await act(async () => services.connectivity.setState({ online: true }));
    expect(await screen.findByRole('button', { name: 'Empezar simulacro' })).toBeInTheDocument();
  });

  it('un refuerzo abierto aquí vuelve aquí', async () => {
    const { router, services } = await preparar({}, {}, { online: false });
    await act(() =>
      services.progress.getState().record([
        {
          type: 'exercise_answered@1',
          payload: {
            exerciseId: A1!.units[0]!.lessons[0]!.exerciseIds[0]!,
            correct: false,
            mode: 'lesson',
          },
        },
      ]),
    );
    const conAlgo = [...document.querySelectorAll('[data-testid^="skill-"][data-tone="weak"]')];
    await userEvent.click(conAlgo[0]!);
    await userEvent.click(await screen.findByRole('button', { name: 'Practicar' }));
    expect(router.state.location.pathname).toBe('/practicar/sesion');
    act(() => services.lesson.getState().clear());
    expect(await screen.findByTestId('exam-prep-A1')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/mundo/A1/preparacion');
  });
});

describe('preparación: el examen', () => {
  const aprobado = { mocks: { used: 1, limit: 2, passed: true } };

  it('abierto: «Presentar el examen» muestra sus reglas y empieza el examen', async () => {
    const { exam } = await preparar(aprobado, aprobado);
    expect(screen.getByTestId('prep-passed')).toBeInTheDocument();
    await userEvent.click(boton('Presentar el examen')!);
    expect(await screen.findByTestId('exam-rules')).toHaveTextContent('un intento por día');
    await userEvent.click(boton('Empezar')!);
    expect(exam.start).toHaveBeenCalledWith('examen');
  });

  it('el día gastado: «Vuelve mañana» con la hora, aunque haya simulacro aprobado', async () => {
    const { tarjeta } = await preparar(aprobado, {
      ...aprobado,
      canStart: false,
      blocked: 'attempt_used',
      reopensAt: MANANA,
    });
    expect(tarjeta('examen')).toHaveTextContent('Vuelve mañana a las 5:00 a. m.');
    expect(boton('Presentar el examen')).toBeNull();
  });

  it('un examen ya abierto se continúa, sin simulacro aprobado', async () => {
    const { tarjeta } = await preparar({}, intento('abierto'));
    expect(tarjeta('examen')).toHaveTextContent('Tienes un examen en curso');
    expect(within(tarjeta('examen')!).getByRole('button', { name: 'Continuar' })).toBeEnabled();
  });
});
