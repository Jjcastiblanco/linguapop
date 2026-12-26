// @vitest-environment jsdom
import {
  ExamError,
  type ExamAppeal,
  type ExamScores,
  type ExamStatus,
  type ProgressEvent,
} from '@linguapop/domain';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { unavailableExam } from '../../composition/adapters/supabase-exam';
import { crearServicios, interruptorFingido, memoria, renderApp } from '../../test/helpers';

const INTENTO = '00000000-0000-4000-8000-0000000000a1';
const notas = (write: number, total: number): ExamScores => ({
  read: 90,
  write,
  listen: 80,
  speak: 70,
  total,
});
const calificado = (revision: number, modo: 'examen' | 'simulacro' = 'examen'): ProgressEvent => ({
  id: `00000000-0000-4000-8000-0000000000b${revision}`,
  type: 'server.exam_attempt@1',
  occurredAt: '2026-10-27T12:00:00.000Z',
  contentVersion: 1,
  payload: {
    attempt_id: INTENTO,
    level: 'A1',
    modo,
    revision,
    scores: notas(40, 70),
    passed: false,
  },
});
const apelacion = (extra: Partial<ExamAppeal> = {}): ExamAppeal => ({
  attemptId: INTENTO,
  level: 'A1',
  skills: ['write'],
  revision: 1,
  outcome: null,
  ...extra,
});
const revisada = (previous: ExamScores, scores: ExamScores, passed = false) =>
  apelacion({ revision: 2, outcome: { reason: 'Sí se entiende', previous, scores, passed } });

async function abrir(
  opts: {
    appeals?: ExamAppeal[] | null;
    level?: 'A1' | 'A2';
    eventos?: ProgressEvent[];
    encendido?: boolean;
    enLinea?: boolean;
    falla?: ExamError;
  } = {},
) {
  const { appeals = [], level = 'A1', eventos = [calificado(1)] } = opts;
  const status = vi.fn(async () => {
    if (opts.falla) throw opts.falla;
    return { level, appeals } as unknown as ExamStatus;
  });
  const services = await crearServicios({
    storage: memoria().storage,
    featureFlags: interruptorFingido(opts.encendido ?? true),
    exam: { ...unavailableExam, available: () => true, status },
  });
  await services.progress.getState().importEvents(eventos);
  services.connectivity.setState({ online: opts.enLinea ?? true });
  const requestSync = vi.fn();
  services.requestSync = requestSync;
  renderApp(services, '/perfil');
  await screen.findByTestId('profile-name');
  await act(async () => undefined);
  return { status, requestSync, services, tarjeta: screen.queryByTestId('appeal-card') };
}

describe('«Revisión de tu nota» en Perfil', () => {
  it.each<[string, Parameters<typeof abrir>[0]]>([
    ['interruptor apagado', { encendido: false }],
    ['sin ningún examen', { eventos: [] }],
    ['solo simulacros', { eventos: [calificado(1, 'simulacro')] }],
  ])('%s: no pregunta ni se ve', async (_caso, opts) => {
    const { status, tarjeta } = await abrir({ appeals: [apelacion()], ...opts });
    expect(status).not.toHaveBeenCalled();
    expect(tarjeta).toBeNull();
  });

  it('sin apelaciones, con la función vieja o si el servidor falla: no se ve', async () => {
    expect((await abrir()).tarjeta).toBeNull();
    cleanup();
    expect((await abrir({ appeals: null })).tarjeta).toBeNull();
    cleanup();
    expect((await abrir({ falla: new ExamError('unavailable') })).tarjeta).toBeNull();
  });

  it('en revisión: lo dice y no sincroniza', async () => {
    const { tarjeta, requestSync } = await abrir({ appeals: [apelacion()] });
    expect(tarjeta).toHaveTextContent('Examen de A1: Escritura');
    expect(tarjeta).toHaveTextContent('En revisión');
    expect(requestSync).not.toHaveBeenCalled();
  });

  it('aprobada: nota anterior y nueva, la razón, «Aprobaste A1», y sincroniza una vez', async () => {
    const { tarjeta, requestSync } = await abrir({
      level: 'A2',
      appeals: [revisada(notas(40, 70), notas(85, 81), true)],
    });
    expect(tarjeta).toHaveTextContent('Aprobaste A1');
    expect(tarjeta).toHaveTextContent('Escritura: 40 % → 85 %');
    expect(tarjeta).toHaveTextContent('Nota total: 70 % → 81 %');
    expect(tarjeta).toHaveTextContent('Respuesta: Sí se entiende');
    expect(requestSync).toHaveBeenCalledTimes(1);
  });

  it('sin aprobar: «se corrigió» o «se mantiene»; con la revisión ya bajada no sincroniza', async () => {
    const eventos = [calificado(1), calificado(2)];
    const una = await abrir({ eventos, appeals: [revisada(notas(40, 70), notas(50, 73))] });
    expect(una.tarjeta).toHaveTextContent('Tu nota se corrigió');
    expect(una.requestSync).not.toHaveBeenCalled();
    cleanup();
    const otra = await abrir({ eventos, appeals: [revisada(notas(40, 70), notas(40, 70))] });
    expect(otra.tarjeta).toHaveTextContent('Tu nota se mantiene');
  });

  it('muestra las que esperan y solo la última revisada', async () => {
    const vieja = revisada(notas(10, 50), notas(20, 55));
    const { tarjeta } = await abrir({
      appeals: [
        apelacion({ attemptId: 'x', skills: ['write', 'speak'] }),
        revisada(notas(40, 70), notas(50, 73)),
        { ...vieja, attemptId: 'y' },
      ],
    });
    expect(tarjeta).toHaveTextContent('Examen de A1: Escritura, Habla');
    expect(screen.getAllByTestId('appeal-reviewed')).toHaveLength(1);
    expect(tarjeta).toHaveTextContent('Escritura: 40 % → 50 %');
  });

  it('sin conexión lo dice, y pregunta al volver', async () => {
    const { tarjeta, status, services } = await abrir({ enLinea: false, appeals: [apelacion()] });
    expect(tarjeta).toHaveTextContent('Necesitas conexión para esto');
    expect(status).not.toHaveBeenCalled();
    act(() => services.connectivity.setState({ online: true }));
    await waitFor(() => expect(screen.getByTestId('appeal-card')).toHaveTextContent('En revisión'));
  });

  it('la red falla al preguntar: también lo dice, y «Reintentar» vuelve a preguntar', async () => {
    const { tarjeta, status } = await abrir({ falla: new ExamError('network') });
    expect(tarjeta).toHaveTextContent('Necesitas conexión para esto');
    status.mockResolvedValue({ level: 'A1', appeals: [apelacion()] } as unknown as ExamStatus);
    fireEvent.click(within(tarjeta!).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(tarjeta).toHaveTextContent('En revisión'));
    expect(tarjeta).not.toHaveTextContent('Necesitas conexión');
    expect(status).toHaveBeenCalledTimes(2);
  });
});
