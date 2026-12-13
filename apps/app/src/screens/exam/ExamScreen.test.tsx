// @vitest-environment jsdom
import { buildTestLevelPacks } from '@linguapop/content';
import { ExamError, type ExamQuestion, type ExamRemote, type ExamStatus } from '@linguapop/domain';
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
const INTENTO = '00000000-0000-4000-8000-0000000000c1';

const preguntas = (): ExamQuestion[] =>
  Array.from({ length: 8 }, (_, i) => ({
    slot: i + 1,
    skill: 'read',
    passage: `Tom has ${i + 2} apples.`,
    question: `How many apples does Tom have? (${i + 1})`,
    options: ['1', `${i + 2}`, '99', '100'],
    answer: null,
  }));

const base: ExamStatus = {
  level: 'A1',
  canStart: true,
  blocked: null,
  detail: null,
  reopensAt: null,
  attempt: null,
  result: null,
  sections: [{ skill: 'read', count: 8, minutes: 20 }],
};

/** Examen en memoria: empezar fija 8 preguntas; enviar aprueba si acierta 6 o más (la opción 1). */
function examenFingido(inicial: Partial<ExamStatus> | ExamError = {}) {
  let estado: ExamStatus = inicial instanceof ExamError ? base : { ...base, ...inicial };
  const respuestas = new Map<number, number>();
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
        attempt: { id: INTENTO, status: 'abierto', level: 'A1', questions: preguntas() },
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
    submit: vi.fn(async () => {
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

async function abrir(ruta: string, exam: ExamRemote, { online = true } = {}) {
  const packStore = createMemoryPackStore();
  await packStore.put('A1', { version: 1, content: A1 });
  const services = await crearServicios({
    storage: memoria().storage,
    clock: relojFalso(),
    featureFlags: interruptorFingido(true),
    levelPackRemote: paquetesFingidos({ A1: { version: 1, content: A1 } }).remoto,
    packStore,
    exam,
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
    expect(reglas.textContent).toContain('75 %');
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

  it('una pregunta por pantalla, sin vidas ni chip; al aprobar «¡APROBASTE!» y vuelve al mapa sincronizando', async () => {
    const exam = examenFingido();
    await exam.start();
    const { router, requestSync } = await abrir('/mundo/A1/examen', exam);
    expect(await screen.findByTestId('exam-progress')).toHaveTextContent('Pregunta 1 de 8');
    const pantalla = screen.getByTestId('exam-screen');
    expect(pantalla.textContent).not.toMatch(/¿qué quiere decir\?|Vidas/);
    expect(pantalla.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
    await responderTodas(8);
    expect(exam.answer).toHaveBeenCalledTimes(8);
    expect(exam.submit).toHaveBeenCalledWith(INTENTO);
    const resultado = await screen.findByTestId('exam-result');
    expect(resultado).toHaveTextContent('¡APROBASTE!');
    expect(resultado).toHaveTextContent('Nivel A1 alcanzado en LinguaPop.');
    await userEvent.click(screen.getByRole('button', { name: 'Volver al mapa' }));
    expect(requestSync).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname).toBe('/aprender');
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
