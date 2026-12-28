// @vitest-environment jsdom
import { buildTestLevelPacks, clipExercises, type LevelPack } from '@linguapop/content';
import { practiceConfig, type ClipAudio, type ClipLineAudio } from '@linguapop/domain';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAccentAudio } from '../../composition/adapters/accent-audio';
import { createMemoryPackStore } from '../../composition/adapters/indexeddb-pack-store';
import {
  crearServicios,
  interruptorFingido,
  memoria,
  paquetesFingidos,
  relojFalso,
  renderApp,
} from '../../test/helpers';

const A1 = buildTestLevelPacks()[0]!;
const SALUDOS = A1.units[0]!;
const CLIP = SALUDOS.clips![0]!;
const RUTA = `/mundo/A1/clip/${SALUDOS.id}/${CLIP.id}`;

/** Audio de clips fingido: cada línea suena hasta que la prueba la termina. */
function audioFingido({ guardado = true, baja = true } = {}) {
  const avisos = new Set<() => void>();
  const estado = { guardado, sonadas: [] as ClipLineAudio[] };
  let terminar: ((r: 'ended' | 'stopped') => void) | null = null;
  const cortar = (r: 'ended' | 'stopped') => {
    const fin = terminar;
    terminar = null;
    fin?.(r);
  };
  const audio = {
    use: vi.fn(),
    retry: vi.fn(),
    saved: vi.fn(async () => estado.guardado),
    download: vi.fn(async () => {
      if (baja) estado.guardado = true;
      return baja;
    }),
    play: vi.fn((line: ClipLineAudio) => {
      cortar('stopped');
      estado.sonadas.push(line);
      return new Promise<'ended' | 'stopped'>((r) => (terminar = r));
    }),
    stop: vi.fn(() => cortar('stopped')),
    subscribe: (l: () => void) => {
      avisos.add(l);
      return () => void avisos.delete(l);
    },
  } satisfies ClipAudio;
  return Object.assign(estado, {
    audio,
    acabaLinea: () => act(async () => cortar('ended')),
    avisa: () => act(async () => avisos.forEach((l) => l())),
  });
}

async function abrir(
  fingido = audioFingido(),
  {
    ruta = RUTA,
    hechas = 2,
    pack = A1,
    encendido = true,
  }: { ruta?: string; hechas?: number; pack?: LevelPack; encendido?: boolean } = {},
) {
  const packStore = createMemoryPackStore();
  await packStore.put('A1', { version: 1, content: pack });
  const services = await crearServicios({
    storage: memoria().storage,
    clock: relojFalso(),
    featureFlags: interruptorFingido(encendido),
    levelPackRemote: paquetesFingidos({ A1: { version: 1, content: pack } }).remoto,
    packStore,
    clipAudio: fingido.audio,
  });
  await services.progress.getState().record(
    SALUDOS.lessons.slice(0, hechas).map((l) => ({
      type: 'session_completed@1' as const,
      payload: {
        mode: 'lesson' as const,
        unitId: SALUDOS.id,
        lessonId: l.id,
        correct: 10,
        wrong: 0,
        answered: 10,
        durationSec: 60,
        outOfHearts: false,
      },
    })),
  );
  return { services, fingido, ...renderApp(services, ruta) };
}

const boton = (name: string | RegExp) => screen.findByRole('button', { name });
const conRed = (online: boolean) =>
  vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(online);

afterEach(() => vi.restoreAllMocks());

describe('clips en el camino', () => {
  it('el nodo 🎧 va tras su lección y se abre al completarla', async () => {
    const { router } = await abrir(undefined, { ruta: '/mundo/A1' });
    const nodo = await screen.findByTestId(`clip-${CLIP.id}`);
    expect(nodo).toHaveAccessibleName('Clip: El nuevo vecino');
    const ids = [...screen.getByTestId(`unit-${SALUDOS.id}`).querySelectorAll('button')].map((b) =>
      b.getAttribute('data-testid'),
    );
    expect(ids.indexOf(`clip-${CLIP.id}`)).toBe(ids.indexOf(`node-${CLIP.afterLessonId}`) + 1);
    await userEvent.click(nodo);
    expect(router.state.location.pathname).toBe(RUTA);
  });

  it('cerrado hasta hacer la lección anterior, y la lección siguiente no lo espera', async () => {
    await abrir(undefined, { ruta: '/mundo/A1', hechas: 1 });
    expect(await screen.findByTestId(`clip-${CLIP.id}`)).toBeDisabled();
    expect(screen.getByTestId(`node-${SALUDOS.lessons[1]!.id}`)).toBeEnabled();
  });

  it('con la lección hecha y el clip sin oír, la lección siguiente está abierta', async () => {
    await abrir(undefined, { ruta: '/mundo/A1' });
    expect(await screen.findByTestId(`node-${SALUDOS.lessons[2]!.id}`)).toBeEnabled();
  });

  it('muestra su nombre y se anuncia recién abierto, hasta que se hace la lección siguiente', async () => {
    const cerrado = await abrir(undefined, { ruta: '/mundo/A1', hechas: 1 });
    const nodo = () => screen.findByTestId(`clip-${CLIP.id}`);
    expect(await nodo()).toHaveTextContent('El nuevo vecino');
    expect(await nodo()).not.toHaveAttribute('data-next');
    cerrado.unmount();
    const abierto = await abrir(undefined, { ruta: '/mundo/A1' });
    expect(await nodo()).toHaveAttribute('data-next', 'true');
    expect(await nodo()).toHaveAttribute('data-label', 'ESCUCHAR');
    abierto.unmount();
    await abrir(undefined, { ruta: '/mundo/A1', hechas: 3 });
    expect(await nodo()).not.toHaveAttribute('data-next');
    expect(await nodo()).toBeEnabled();
  });

  it('entrar por la ruta a un clip cerrado o inexistente vuelve al mundo', async () => {
    const cerrado = await abrir(undefined, { hechas: 1 });
    await waitFor(() => expect(cerrado.router.state.location.pathname).toBe('/mundo/A1'));
    cerrado.unmount();
    const nada = await abrir(undefined, { ruta: `/mundo/A1/clip/${SALUDOS.id}/otro` });
    await waitFor(() => expect(nada.router.state.location.pathname).toBe('/mundo/A1'));
  });

  it('un paquete sin clips deja el camino como hoy', async () => {
    const pack = JSON.parse(JSON.stringify(A1)) as LevelPack;
    for (const u of pack.units) delete u.clips;
    await abrir(undefined, { ruta: '/mundo/A1', pack });
    await screen.findByTestId(`node-${SALUDOS.lessons[0]!.id}`);
    expect(document.querySelector('[data-testid^="clip-"]')).toBeNull();
  });

  it('con el interruptor apagado no se abre ni se registra audio', async () => {
    const { router, fingido } = await abrir(undefined, { encendido: false });
    await waitFor(() => expect(router.state.location.pathname).toBe('/aprender'));
    expect(fingido.audio.use).not.toHaveBeenCalled();
  });
});

describe('reproductor de clips', () => {
  it('suena completo, cada línea con la voz de quien habla, y no registra nada', async () => {
    const { fingido, services } = await abrir();
    const antes = services.progress.getState().progress;
    await userEvent.click(await boton('Reproducir'));
    for (let i = 0; i < CLIP.lines.length; i++) await fingido.acabaLinea();
    const voz = new Map(CLIP.speakers.map((s) => [s.id, s.voice]));
    expect(fingido.sonadas).toEqual(
      CLIP.lines.map((l) => ({ text: l.en, voice: voz.get(l.speaker) })),
    );
    expect(await boton('Reproducir')).toBeInTheDocument();
    expect(services.progress.getState().progress).toEqual(antes);
  });

  it('al pausar a mitad de una línea, sigue desde el inicio de esa línea', async () => {
    const { fingido } = await abrir();
    await userEvent.click(await boton('Reproducir'));
    await fingido.acabaLinea();
    await userEvent.click(await boton('Pausar'));
    expect(fingido.audio.stop).toHaveBeenCalled();
    await userEvent.click(await boton('Reproducir'));
    expect(fingido.sonadas.map((s) => s.text)).toEqual([0, 1, 1].map((i) => CLIP.lines[i]!.en));
  });

  it('«Repetir la línea» vuelve al inicio de la que suena y luego sigue', async () => {
    const { fingido } = await abrir();
    await userEvent.click(await boton('Reproducir'));
    await fingido.acabaLinea();
    await userEvent.click(await boton('Repetir la línea'));
    await fingido.acabaLinea();
    expect(fingido.sonadas.map((s) => s.text)).toEqual([0, 1, 1, 2].map((i) => CLIP.lines[i]!.en));
    expect(await boton('Pausar')).toBeInTheDocument();
  });

  it('apagar los subtítulos quita el texto sin cortar el audio', async () => {
    const { fingido } = await abrir();
    const cc = await boton('Subtítulos');
    expect(cc).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(await boton('Reproducir'));
    await userEvent.click(cc);
    expect(screen.queryByTestId('clip-captions')).toBeNull();
    expect(screen.queryByText(/neighbor/)).toBeNull();
    expect(fingido.audio.stop).not.toHaveBeenCalled();
    await fingido.acabaLinea();
    expect(fingido.sonadas).toHaveLength(2);
    await userEvent.click(cc);
    expect(screen.getByTestId('clip-captions')).toBeInTheDocument();
  });

  it('las líneas se leen completas, con su puntuación y sin repetir nada', async () => {
    await abrir();
    await screen.findByTestId('clip-captions');
    const textos = [...document.querySelectorAll('[data-line] p[lang="en"]')].map(
      (p) => p.textContent,
    );
    expect(textos).toEqual(CLIP.lines.map((l) => l.en));
  });

  it('tocar una palabra abre su glosa y otro toque la cierra', async () => {
    await abrir();
    const palabra = await boton('neighbor');
    await userEvent.click(palabra);
    expect(screen.getByTestId('clip-gloss')).toHaveTextContent('vecino, vecina');
    await userEvent.click(palabra);
    expect(screen.queryByTestId('clip-gloss')).toBeNull();
  });

  it('«¿Qué quiere decir?» muestra y oculta el español de las líneas', async () => {
    await abrir();
    const chip = await boton('¿Qué quiere decir?');
    await userEvent.click(chip);
    expect(screen.getByTestId('clip-line-es-0')).toHaveTextContent(CLIP.lines[0]!.es);
    await userEvent.click(chip);
    expect(screen.queryByTestId('clip-line-es-0')).toBeNull();
  });

  it('salir corta el audio y vuelve al mundo', async () => {
    const { fingido, router } = await abrir();
    await userEvent.click(await boton('Reproducir'));
    await userEvent.click(await boton('Salir del clip'));
    expect(router.state.location.pathname).toBe('/mundo/A1');
    expect(fingido.audio.stop).toHaveBeenCalled();
    expect(fingido.sonadas).toHaveLength(1);
  });

  it('sin el audio y sin red lo dice, sin botón de descargar ni de reproducir', async () => {
    conRed(false);
    const { fingido } = await abrir(audioFingido({ guardado: false }));
    const aviso = within(await screen.findByTestId('clip-missing'));
    expect(aviso.getByText(/Este clip aún no está descargado/)).toBeInTheDocument();
    expect(aviso.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reproducir' })).toBeNull();
    expect(fingido.audio.play).not.toHaveBeenCalled();
  });

  it('con red, «Descargar» lo baja y queda listo', async () => {
    const { fingido } = await abrir(audioFingido({ guardado: false }));
    await userEvent.click(await boton('Descargar'));
    expect(fingido.audio.download).toHaveBeenCalledTimes(1);
    expect(await boton('Reproducir')).toBeInTheDocument();
  });

  it('una descarga a medias se avisa y se puede repetir', async () => {
    await abrir(audioFingido({ guardado: false, baja: false }));
    await userEvent.click(await boton('Descargar'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo descargar');
    expect(await boton('Descargar')).toBeEnabled();
  });

  it('cuando el guardado en segundo plano termina, el clip queda listo solo', async () => {
    const { fingido } = await abrir(audioFingido({ guardado: false }));
    await screen.findByTestId('clip-missing');
    fingido.guardado = true;
    await fingido.avisa();
    expect(await boton('Reproducir')).toBeInTheDocument();
  });

  it('si una línea no puede sonar, lo dice y deja reintentar', async () => {
    const { fingido } = await abrir();
    fingido.audio.play.mockRejectedValueOnce(new Error('roto'));
    await userEvent.click(await boton('Reproducir'));
    expect(await screen.findByRole('alert')).toHaveTextContent('El audio no pudo sonar');
    await userEvent.click(await boton('Reproducir'));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('clips con acento británico', () => {
  const GB = { baseUrl: 'https://x.example/audio/', keys: ['0123456789abcd'] };
  const enBritanico = async (pack: LevelPack) => {
    const fingido = audioFingido();
    const packStore = createMemoryPackStore();
    await packStore.put('A1', { version: 1, content: pack });
    const services = await crearServicios({
      storage: memoria().storage,
      clock: relojFalso(),
      featureFlags: interruptorFingido(true),
      levelPackRemote: paquetesFingidos({ A1: { version: 1, content: pack } }).remoto,
      packStore,
      clipAudio: fingido.audio,
      accentAudio: { ...createAccentAudio(null), current: () => 'gb' },
    });
    await services.progress.getState().record(
      SALUDOS.lessons.slice(0, 2).map((l) => ({
        type: 'session_completed@1' as const,
        payload: {
          mode: 'lesson' as const,
          unitId: SALUDOS.id,
          lessonId: l.id,
          correct: 10,
          wrong: 0,
          answered: 10,
          durationSec: 60,
          outOfHearts: false,
        },
      })),
    );
    renderApp(services, RUTA);
    await userEvent.click(await boton(/Reproducir|Escuchar/));
    return fingido.sonadas[0]!.voice;
  };

  it('suena con la voz británica si el paquete la publica; si no, entero en americano', async () => {
    expect(await enBritanico({ ...A1, audioGb: GB })).toBe(CLIP.speakers[0]!.voiceGb);
    cleanup();
    expect(await enBritanico(A1)).toBe(CLIP.speakers[0]!.voice);
  });
});

describe('preguntas del clip', () => {
  const EJERCICIOS = clipExercises(CLIP);
  const PREGUNTAS = CLIP.questions!;
  type Servicios = Awaited<ReturnType<typeof abrir>>['services'];
  const registros = (services: Servicios) =>
    services.progress
      .getState()
      .events.filter((e) => e.type === 'exercise_answered@1')
      .map((e) => e.payload);
  const oirlo = async (fingido: ReturnType<typeof audioFingido>) => {
    await userEvent.click(await boton('Reproducir'));
    for (let i = 0; i < CLIP.lines.length; i++) await fingido.acabaLinea();
  };
  const elegir = async (i: number, bien: boolean) => {
    const q = PREGUNTAS[i]!;
    const opcion = bien ? q.answerIndex : (q.answerIndex + 1) % q.options.length;
    await userEvent.click(await boton(q.options[opcion]!));
  };

  it('solo se ofrecen al oír el clip hasta el final', async () => {
    const { fingido } = await abrir();
    await userEvent.click(await boton('Reproducir'));
    await fingido.acabaLinea();
    expect(screen.queryByRole('button', { name: 'Responder preguntas' })).toBeNull();
    for (let i = 1; i < CLIP.lines.length; i++) await fingido.acabaLinea();
    expect(await boton('Responder preguntas')).toBeInTheDocument();
  });

  it('un clip sin preguntas no las ofrece', async () => {
    const pack = structuredClone(A1);
    delete pack.units[0]!.clips![0]!.questions;
    const { fingido } = await abrir(undefined, { pack });
    await oirlo(fingido);
    expect(await boton('Reproducir')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Responder preguntas' })).toBeNull();
  });

  it('suena la línea sin verse; al responder se ve, y cada respuesta se registra', async () => {
    const { fingido, services, router } = await abrir();
    const antes = services.progress.getState().progress;
    await oirlo(fingido);
    await userEvent.click(await boton('Responder preguntas'));
    const linea = CLIP.lines[PREGUNTAS[0]!.line]!;
    expect(fingido.sonadas.at(-1)!.text).toBe(linea.en);
    expect(screen.queryByTestId('heard-line')).toBeNull();
    expect(screen.queryByText(new RegExp(linea.en.slice(0, 12)))).toBeNull();
    const sonadas = fingido.sonadas.length;
    await userEvent.click(await boton('Repetir la línea'));
    expect(fingido.sonadas).toHaveLength(sonadas + 1);

    await elegir(0, false);
    expect(screen.getByTestId('heard-line')).toHaveTextContent(linea.en);
    expect(screen.getByText(/La respuesta era «Mark»/)).toBeInTheDocument();
    await userEvent.click(await boton('Siguiente'));
    await elegir(1, true);
    await userEvent.click(await boton('Siguiente'));
    await elegir(2, true);
    await userEvent.click(await boton('Ver resumen'));
    expect(screen.getByTestId('clip-score')).toHaveTextContent('Aciertos: 2 de 3');
    expect(screen.getByText(/volverá en tu repaso/)).toBeInTheDocument();
    expect(registros(services)).toEqual(
      EJERCICIOS.map((e, i) => ({ exerciseId: e.id, correct: i > 0, mode: 'practice' })),
    );
    const despues = services.progress.getState().progress;
    expect(despues.errors).toEqual([EJERCICIOS[0]!.id]);
    expect(despues.hearts).toBe(antes.hearts);
    expect(despues.xpByDay).toEqual(antes.xpByDay);

    await userEvent.click(await boton('Continuar'));
    expect(router.state.location.pathname).toBe('/mundo/A1');
    expect(await screen.findByTestId(`clip-${CLIP.id}`)).toHaveAccessibleName(/^Clip hecho/);
  });

  it('al salir a mitad queda lo respondido y al volver empieza en la primera', async () => {
    const { fingido, services } = await abrir();
    await oirlo(fingido);
    await userEvent.click(await boton('Responder preguntas'));
    await elegir(0, true);
    await userEvent.click(await boton('Siguiente'));
    await userEvent.click(await boton('Salir de las preguntas'));
    expect(registros(services)).toHaveLength(1);
    await userEvent.click(await boton('Responder preguntas'));
    expect(screen.getByText('Pregunta 1 de 3')).toBeInTheDocument();
  });

  it('ya respondidas, se ofrecen sin volver a oír el clip', async () => {
    const { services } = await abrir();
    expect(screen.queryByRole('button', { name: 'Responder preguntas' })).toBeNull();
    await act(async () => {
      await services.progress.getState().record([
        {
          type: 'exercise_answered@1',
          payload: { exerciseId: EJERCICIOS[0]!.id, correct: true, mode: 'practice' },
        },
      ]);
    });
    expect(await boton('Responder preguntas')).toBeInTheDocument();
  });

  it('lo fallado vuelve en el repaso de hoy del día siguiente con su audio; sin él, escrito', async () => {
    for (const suena of [true, false]) {
      const fingido = audioFingido();
      if (!suena) fingido.audio.play.mockRejectedValue(new Error('sin red'));
      const { services, router } = await abrir(fingido, { ruta: '/mundo/A1' });
      await act(async () => {
        await services.progress.getState().record([
          {
            type: 'exercise_answered@1',
            payload: { exerciseId: EJERCICIOS[0]!.id, correct: false, mode: 'practice' },
          },
        ]);
        const { composition, lesson } = services;
        const progress = services.progress.getState().progress;
        const r = practiceConfig(
          { kind: 'daily' },
          {
            units: composition.course.units,
            progress,
            random: composition.random,
            levelUnits: [A1.units],
          },
          '2099-01-01',
        );
        if (!r.ok) throw new Error(r.reason);
        lesson.getState().start(r.config);
        await router.navigate('/practicar/sesion');
      });
      const linea = CLIP.lines[PREGUNTAS[0]!.line]!;
      expect(await screen.findByText(PREGUNTAS[0]!.prompt)).toBeInTheDocument();
      expect(screen.getByText('Escucha y responde')).toBeInTheDocument();
      expect(fingido.audio.play).toHaveBeenCalledWith(expect.objectContaining({ text: linea.en }));
      if (suena) expect(screen.queryByTestId('heard-line')).toBeNull();
      else expect(await screen.findByTestId('heard-line')).toHaveTextContent(linea.en);
      cleanup();
    }
  });
});
