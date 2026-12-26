// @vitest-environment jsdom
import { buildTestLevelPacks } from '@linguapop/content';
import {
  ExamError,
  type ExamAttemptStatus,
  type ExamRemote,
  type ExamSection,
  type ExamStatus,
} from '@linguapop/domain';
import { act, screen, within } from '@testing-library/react';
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

const [A1] = buildTestLevelPacks();
const INTENTO = '00000000-0000-4000-8000-0000000000d1';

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
  sections: [
    { skill: 'read', count: 8, minutes: 20 },
    { skill: 'write', count: 2, minutes: 25 },
  ],
};
const scores = { read: 90, write: null, listen: null, speak: null, total: 90 };
const lectura: ExamSection = {
  skill: 'read',
  open: true,
  remainingS: 600,
  next: { skill: 'write', seconds: 1500 },
};
const intento = (status: ExamAttemptStatus, section: ExamSection | null = null) => ({
  id: INTENTO,
  status,
  level: 'A1' as const,
  section,
  questions:
    status === 'abierto'
      ? [
          {
            slot: 1,
            skill: 'read' as const,
            passage: null,
            question: 'How many?',
            options: ['1', '2'],
            answer: null,
            text: null,
          },
        ]
      : [],
});

/** Abre el mundo A1 con el examen en ese estado y devuelve su puerta (`null` si no hay). */
async function puerta(parcial: Partial<ExamStatus>) {
  const estado = { ...base, ...parcial };
  const fijo = vi.fn(async () => estado);
  const exam: ExamRemote = {
    available: () => true,
    status: fijo,
    start: vi.fn(async () => estado),
    answer: vi.fn(async () => undefined),
    answerText: vi.fn(async () => undefined),
    listen: vi.fn(async () => ({ url: 'https://audio.test/1.mp3', plays: 1 })),
    uploadVoice: vi.fn(async () => ({ takes: 1 })),
    voiceSettled: vi.fn(async () => undefined),
    closeSection: fijo,
    startSection: fijo,
    submit: fijo,
    appeal: fijo,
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
  });
  const play = vi.spyOn(services.composition.sound, 'play').mockImplementation(() => undefined);
  const requestSync = vi.fn();
  services.requestSync = requestSync;
  const { router, unmount } = renderApp(services, '/mundo/A1');
  await screen.findByTestId('world-screen-A1');
  await act(async () => undefined);
  const caja = screen.queryByTestId('exam-gate');
  return { router, unmount, play, exam, requestSync, caja, dentro: caja ? within(caja) : null! };
}

describe('estados de la puerta', () => {
  it('se puede empezar: la pista y las reglas con los minutos de cada sección', async () => {
    const { caja, dentro } = await puerta({});
    expect(caja).toHaveTextContent('Apruébalo para abrir el siguiente nivel');
    expect(dentro.queryByRole('button', { name: /resultado/ })).toBeNull();
    await userEvent.click(dentro.getByRole('button', { name: 'Examen de A1' }));
    const reglas = await screen.findByTestId('exam-rules');
    expect(reglas).toHaveTextContent('Lectura: 8 preguntas · 20 min');
    expect(reglas).toHaveTextContent('Escritura: 2 tareas · 25 min');
  });

  it('intento abierto: «Tienes un examen en curso» y «Continuar» entra a él', async () => {
    const { router, exam, caja, dentro } = await puerta({
      canStart: false,
      blocked: 'attempt_open',
      attempt: intento('abierto', lectura),
      // Un resultado de ayer calificado hoy no tapa el intento en curso.
      result: { attemptId: 'x', level: 'A1', passed: false, scores },
    });
    expect(caja).toHaveTextContent('Tienes un examen en curso');
    expect(dentro.queryByRole('button', { name: /resultado/ })).toBeNull();
    await userEvent.click(dentro.getByRole('button', { name: 'Continuar' }));
    expect(router.state.location.pathname).toBe('/mundo/A1/examen');
    expect(await screen.findByTestId('exam-clock')).toHaveTextContent('10:00');
    expect(exam.start).not.toHaveBeenCalled();
  });

  it.each(['enviado', 'vencido', 'calificando', 'pendiente_ia'] as const)(
    '%s: «Estamos calificando» en la puerta y en la pantalla',
    async (status) => {
      const { caja, dentro } = await puerta({
        canStart: false,
        blocked: 'attempt_open',
        attempt: intento(status),
        result: { attemptId: 'x', level: 'A1', passed: false, scores },
      });
      expect(caja).toHaveTextContent('Estamos calificando tu examen.');
      await userEvent.click(dentro.getByRole('button', { name: 'Examen de A1' }));
      const pantalla = await screen.findByTestId('exam-pending');
      expect(pantalla).toHaveTextContent('Estamos calificando tu examen');
      expect(within(pantalla).getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
    },
  );

  it('día gastado: cerrada, con la hora del servidor', async () => {
    const { caja, dentro } = await puerta({
      canStart: false,
      blocked: 'attempt_used',
      reopensAt: '2026-10-28T05:00:00.000Z',
    });
    expect(caja).toHaveTextContent('Vuelve mañana a las 5:00 a. m.');
    expect(dentro.getByRole('button', { name: 'Examen de A1' })).toBeDisabled();
  });

  it('día gastado sin la hora: el texto de siempre', async () => {
    const { caja } = await puerta({ canStart: false, blocked: 'attempt_used' });
    expect(caja).toHaveTextContent('Ya presentaste el examen hoy.');
  });
});

describe('«Ver mi resultado»', () => {
  it.each([
    ['con el día gastado', { canStart: false, blocked: 'attempt_used' as const }],
    ['aunque se pueda empezar otro', {}],
  ])('%s abre el resultado sin confeti ni sonido', async (_nombre, parcial) => {
    const { router, play, dentro } = await puerta({
      ...parcial,
      result: { attemptId: INTENTO, level: 'A1', passed: true, scores },
    });
    await userEvent.click(dentro.getByRole('button', { name: 'Ver mi resultado' }));
    expect(router.state.location.pathname).toBe('/mundo/A1/examen');
    expect(await screen.findByTestId('exam-result')).toHaveTextContent('¡APROBASTE!');
    expect(screen.queryByTestId('confetti')).toBeNull();
    expect(play).not.toHaveBeenCalled();
  });

  it('tras aprobar, en la puerta del nivel nuevo aunque ese examen esté cerrado', async () => {
    const { router, dentro } = await puerta({
      canStart: false,
      blocked: 'not_eligible',
      detail: 'sin_banco',
      result: { attemptId: INTENTO, level: 'A2', passed: true, scores },
    });
    // Ese examen no se ofrece: solo está el resultado.
    expect(dentro.queryByRole('button', { name: 'Examen de A1' })).toBeNull();
    await userEvent.click(dentro.getByRole('button', { name: 'Ver mi resultado de A2' }));
    expect(router.state.location.pathname).toBe('/mundo/A2/examen');
    expect(await screen.findByTestId('exam-result')).toBeInTheDocument();
  });

  it('cerrado y sin resultado de hoy no hay puerta', async () => {
    expect((await puerta({ canStart: false, blocked: 'not_eligible' })).caja).toBeNull();
  });
});

describe('simulacro y preparación (historia 8)', () => {
  it('sin simulacro aprobado: «Prepárate para el examen de A1» abre la preparación', async () => {
    const { router, caja, dentro, exam } = await puerta({
      canStart: false,
      blocked: 'not_eligible',
      detail: 'sin_simulacro',
    });
    expect(caja).toHaveTextContent('Aprueba un simulacro para abrirlo');
    await userEvent.click(dentro.getByRole('button', { name: 'Prepárate para el examen de A1' }));
    expect(router.state.location.pathname).toBe('/mundo/A1/preparacion');
    expect(exam.start).not.toHaveBeenCalled();
  });

  it('con el examen abierto hay un enlace a la preparación; con el día gastado, no', async () => {
    const abierta = await puerta({});
    expect(abierta.dentro.getByRole('link', { name: 'Ir a la preparación' })).toHaveAttribute(
      'href',
      '/mundo/A1/preparacion',
    );
    abierta.unmount();
    const gastada = await puerta({ canStart: false, blocked: 'attempt_used' });
    expect(gastada.dentro.queryByRole('link')).toBeNull();
  });

  it('sin cupo de IA: su propio texto', async () => {
    const { exam, dentro } = await puerta({});
    vi.mocked(exam.start).mockRejectedValue(new ExamError('quota'));
    await userEvent.click(dentro.getByRole('button', { name: 'Examen de A1' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Empezar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ahora no hay cupo para el examen.');
  });

  it('si otro dispositivo gastó el intento, cierra las reglas y relee el estado', async () => {
    const { exam, dentro } = await puerta({});
    vi.mocked(exam.start).mockRejectedValue(new ExamError('attempt-used'));
    await userEvent.click(dentro.getByRole('button', { name: 'Examen de A1' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Empezar' }));
    await screen.findByTestId('exam-gate');
    expect(screen.queryByTestId('exam-rules')).toBeNull();
    expect(exam.status).toHaveBeenCalledTimes(2);
  });
});

describe('sincronizar si el servidor va por delante', () => {
  const apelacion = (revision: number, outcome = true) => ({
    attemptId: INTENTO,
    level: 'A1' as const,
    skills: ['write' as const],
    revision,
    outcome: outcome ? { reason: 'ok', previous: scores, scores, passed: false } : null,
  });

  it.each<[string, Partial<ExamStatus>, number]>([
    ['mismo nivel, sin apelaciones', {}, 0],
    ['función anterior', { appeals: null }, 0],
    ['una en revisión', { appeals: [apelacion(1, false)] }, 0],
    ['nivel más alto', { level: 'A2' }, 1],
    ['nota corregida que aquí no está', { appeals: [apelacion(2)] }, 1],
  ])('%s', async (_caso, parcial, veces) => {
    const { requestSync } = await puerta(parcial);
    expect(requestSync).toHaveBeenCalledTimes(veces);
  });
});
