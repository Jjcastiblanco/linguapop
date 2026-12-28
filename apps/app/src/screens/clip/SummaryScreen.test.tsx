// @vitest-environment jsdom
import { buildTestLevelPacks, clipExercises } from '@linguapop/content';
import { SummaryReviewError, type Auth, type SummaryReview } from '@linguapop/domain';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryPackStore } from '../../composition/adapters/indexeddb-pack-store';
import { SUMMARY_DRAFTS_KEY, signOut } from '../../stores';
import {
  crearServicios,
  interruptorFingido,
  memoria,
  paquetesFingidos,
  permisoFalso,
  relojFalso,
  renderApp,
} from '../../test/helpers';
import { summaryNotice } from '../legal/legal-content';

const A1 = buildTestLevelPacks()[0]!;
const UNIDAD = A1.units[0]!;
const CLIP = UNIDAD.clips![0]!;
const RUTA = `/mundo/A1/clip/${UNIDAD.id}/${CLIP.id}`;
const TEXTO = 'Mark is the new neighbor and he have went to the shop with contry food.';
const en = (wrong: string, correct: string, hint?: string) => ({
  start: TEXTO.indexOf(wrong),
  wrong,
  correct,
  ...(hint ? { hint } : {}),
});
const DOS: SummaryReview = {
  danger: false,
  mistakes: [en('have went', 'went', 'Esto ya terminó.'), en('contry', 'country')],
};

function sesion(conCuenta: boolean) {
  let cuenta = conCuenta ? { id: 'ana', email: 'ana@prueba.test' } : null;
  return {
    available: () => true,
    googleAvailable: () => false,
    account: () => cuenta,
    subscribe: () => () => undefined,
    signOut: async () => void (cuenta = null),
  } as unknown as Auth;
}

async function abrir({
  review = vi.fn(async (): Promise<SummaryReview> => DOS),
  cuenta = true,
  permiso = permisoFalso(),
  store = memoria(),
} = {}) {
  const packStore = createMemoryPackStore();
  await packStore.put('A1', { version: 1, content: A1 });
  const services = await crearServicios({
    storage: store.storage,
    clock: relojFalso(),
    featureFlags: interruptorFingido(true),
    levelPackRemote: paquetesFingidos({ A1: { version: 1, content: A1 } }).remoto,
    packStore,
    auth: sesion(cuenta),
    summaryReviewer: { review },
    summaryConsent: permiso,
  });
  await services.progress.getState().record([
    ...UNIDAD.lessons.slice(0, 2).map((l) => ({
      type: 'session_completed@1' as const,
      payload: {
        mode: 'lesson' as const,
        unitId: UNIDAD.id,
        lessonId: l.id,
        correct: 10,
        wrong: 0,
        answered: 10,
        durationSec: 60,
        outOfHearts: false,
      },
    })),
    ...clipExercises(CLIP).map((e) => ({
      type: 'exercise_answered@1' as const,
      payload: { exerciseId: e.id, correct: true, mode: 'practice' as const },
    })),
  ]);
  const vista = renderApp(services, RUTA);
  await userEvent.click(await screen.findByRole('button', { name: 'Escribir un resumen' }));
  return { services, review, permiso, store, ...vista };
}
const campo = () => screen.findByRole('textbox', { name: 'Tu resumen en inglés' });
const pulsar = async (name: string) => userEvent.click(await screen.findByRole('button', { name }));
async function escribir(texto = TEXTO) {
  const c = await campo();
  await waitFor(() => expect(c).not.toHaveAttribute('readonly'));
  await userEvent.clear(c);
  await userEvent.type(c, texto);
}
const intento = () => screen.getByRole('textbox', { name: 'Escríbelo bien' });
const texto = () => screen.getByTestId('summary-text');

afterEach(() => vi.restoreAllMocks());

describe('resumen de un clip', () => {
  it('marca con pista, un intento por error, y la forma correcta sale solo después', async () => {
    const { services, router, store } = await abrir();
    const antes = services.progress.getState().progress;
    await escribir();
    await pulsar('Revisar');
    expect(await screen.findByText(/Esto ya terminó/)).toBeInTheDocument();
    expect(texto()).toHaveTextContent(TEXTO);
    expect(document.body.textContent).not.toMatch(/country|he went/);

    await userEvent.clear(intento());
    await userEvent.type(intento(), 'Went');
    await pulsar('Comprobar');
    expect(await screen.findByText('¡Eso es!')).toBeInTheDocument();
    await pulsar('Siguiente');

    expect(screen.getByText(/algo no está como en inglés/)).toBeInTheDocument();
    await pulsar('Comprobar'); // sin cambiar nada sigue mal
    expect(await screen.findByText(/Una forma correcta es «country»/)).toBeInTheDocument();
    expect(intento()).toHaveAttribute('readonly');
    await pulsar('Siguiente');

    expect(screen.getByText('Corregiste 1 de 2.')).toBeInTheDocument();
    expect(texto()).toHaveTextContent('and he went to the shop with country food.');
    const { progress } = services.progress.getState();
    expect(Object.values(progress.summaryMistakes)).toEqual([
      { wrong: 'contry', correct: 'country' },
    ]);
    expect(progress.xp).toBe(antes.xp);
    expect(JSON.stringify(services.progress.getState().events)).not.toContain('neighbor');

    await pulsar('Terminar');
    await waitFor(() => expect(router.state.location.pathname).toBe('/mundo/A1'));
    await waitFor(() => expect(store.storage.getItem(SUMMARY_DRAFTS_KEY)).toBeNull());
  });

  it('se puede dejar como está: no se enseña la corrección ni entra al repaso', async () => {
    const { services } = await abrir();
    await escribir();
    await pulsar('Revisar');
    await pulsar('Dejarlo así');
    await pulsar('Dejarlo así');
    expect(texto()).toHaveTextContent(TEXTO);
    expect(services.progress.getState().progress.summaryMistakes).toEqual({});
  });

  it('sin errores felicita, sin intento', async () => {
    await abrir({ review: vi.fn(async () => ({ danger: false, mistakes: [] })) });
    await escribir();
    await pulsar('Revisar');
    expect(await screen.findByText(/No encontramos errores/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('con señales de daño no corrige: invita a pedir ayuda', async () => {
    await abrir({ review: vi.fn(async () => ({ danger: true, mistakes: [] })) });
    await escribir();
    await pulsar('Revisar');
    expect(await screen.findByText(/habla ahora con un adulto de confianza/)).toBeInTheDocument();
    expect(screen.queryByText(/errores|muy bien/i)).toBeNull();
  });

  it.each([
    ['user-limit', 'La corrección descansa por hoy. Guardamos tu resumen.'],
    ['global-limit', 'La corrección descansa por hoy. Guardamos tu resumen.'],
    ['network', 'Necesitas conexión para esto. Tu texto queda guardado.'],
    ['unavailable', 'No pudimos revisarlo ahora. Tu texto sigue aquí: inténtalo otra vez.'],
  ] as const)(
    'si falla (%s) lo dice y el texto sigue, también al volver',
    async (reason, aviso) => {
      const store = memoria();
      await abrir({
        store,
        review: vi.fn(async () => Promise.reject(new SummaryReviewError(reason))),
      });
      await escribir();
      await pulsar('Revisar');
      expect(await screen.findByRole('alert')).toHaveTextContent(aviso);
      expect(await campo()).toHaveValue(TEXTO);
      await pulsar('Salir del resumen');
      await pulsar('Escribir un resumen');
      await waitFor(async () => expect(await campo()).toHaveValue(TEXTO));
    },
  );

  it('pide 10 palabras y no pasa de 800 caracteres', async () => {
    const { review } = await abrir();
    await escribir('Mark is my neighbor');
    expect(screen.getByRole('button', { name: 'Revisar' })).toBeDisabled();
    expect(screen.getByText('4 palabras. Desde 10 se puede revisar.')).toBeInTheDocument();
    await userEvent.clear(await campo());
    await userEvent.paste('word '.repeat(170));
    expect(screen.getByText(/acórtalo a 800/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revisar' })).toBeDisabled();
    expect(review).not.toHaveBeenCalled();
  });

  it('la primera vez muestra su aviso; al aceptar revisa sin volver a escribir', async () => {
    const permiso = permisoFalso(null);
    const review = vi.fn(async () => {
      if (permiso.estado.version === null) throw new SummaryReviewError('consent');
      return DOS;
    });
    await abrir({ permiso, review });
    await escribir();
    await pulsar('Revisar');
    expect(await screen.findByRole('heading', { name: summaryNotice.title })).toBeInTheDocument();
    await pulsar('Ahora no');
    expect(await campo()).toHaveValue(TEXTO);
    await pulsar('Revisar');
    await userEvent.click(await screen.findByRole('checkbox'));
    await pulsar('Acepto');
    expect(await screen.findByText(/Esto ya terminó/)).toBeInTheDocument();
    expect(permiso.accept).toHaveBeenCalledWith(1);
  });

  it('sin cuenta invita a entrar y no pide nada', async () => {
    await abrir({ cuenta: false });
    expect(await screen.findByRole('link', { name: 'Ir a Perfil' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('sin conexión no se puede revisar y el texto sigue', async () => {
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    await abrir();
    await escribir();
    expect(screen.getByText(/Necesitas conexión para esto/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revisar' })).toBeDisabled();
  });

  it('cerrar sesión borra los borradores', async () => {
    const { services, store } = await abrir();
    await escribir();
    await waitFor(() => expect(store.storage.getItem(SUMMARY_DRAFTS_KEY)).toContain('neighbor'));
    cleanup();
    await signOut(services.composition, services.progress, { force: true });
    expect(store.storage.getItem(SUMMARY_DRAFTS_KEY)).toBeNull();
  });

  it('en el repaso se ve el trozo y se escribe bien', async () => {
    const { services, unmount } = await abrir();
    await escribir();
    await pulsar('Revisar');
    await pulsar('Comprobar');
    unmount();
    renderApp(services, '/practicar');
    await userEvent.click(await screen.findByRole('button', { name: /Repaso de errores/ }));
    expect(await screen.findByText('“have went”')).toBeInTheDocument();
    expect(
      screen.getByRole('textbox', { name: 'Escribe bien este trozo de tu resumen' }),
    ).toBeInTheDocument();
  });
});
