import { vi } from 'vitest';
import { render } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { createComposition, type CompositionOverrides } from '../composition';
import type {
  ClientVersionRemote,
  FeatureFlags,
  LevelPackRemote,
  LevelPackSnapshot,
  PackLevel,
} from '@linguapop/domain';
import { AppProvider, createServices, type AppServices } from '../composition/context';
import { NOVA_CONSENT_VERSION } from '../screens/legal/legal-content';
import { appRoutes } from '../routes';

export type Memoria = {
  data: Map<string, string>;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
};

/** Un `localStorage` falso en memoria; permite simular "recargar" creando otra composición con el mismo almacén. */
export function memoria(): Memoria {
  const data = new Map<string, string>();
  return {
    data,
    storage: {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    },
  };
}

let contador = 0;
/** UUID válidos y distintos en cada llamada, para pruebas repetibles. */
export const nuevoId = () => `00000000-0000-4000-8000-${String(++contador).padStart(12, '0')}`;

/** Un reloj que se puede mover. */
export function relojFalso(inicio = Date.UTC(2026, 9, 27, 12, 0, 0)) {
  let ahora = inicio;
  return {
    now: () => ahora,
    set: (ms: number) => (ahora = ms),
    avanzar: (ms: number) => (ahora += ms),
  };
}

/** Un interruptor remoto fingido que responde siempre `encendido` (o falla, como sin red). */
export function interruptorFingido(encendido: boolean | 'sin-red'): FeatureFlags {
  return {
    available: () => true,
    enabled: () =>
      encendido === 'sin-red' ? Promise.reject(new Error('sin red')) : Promise.resolve(encendido),
  };
}

/** Una versión mínima fingida: responde `minima` (o falla, como sin red). */
export function minimaFingida(minima: number | null | 'sin-red' = 1): ClientVersionRemote {
  return {
    available: () => true,
    minimum: () =>
      minima === 'sin-red' ? Promise.reject(new Error('sin red')) : Promise.resolve(minima),
  };
}

/**
 * Un servidor de paquetes por nivel fingido: publica lo que haya en `publicados` (se puede cambiar
 * después) o falla como sin red. Cuenta las consultas de versión y las descargas.
 */
export function paquetesFingidos(
  publicados: Partial<Record<PackLevel, LevelPackSnapshot>> | 'sin-red' = {},
) {
  const estado = { publicados, versiones: 0, descargas: [] as PackLevel[] };
  const remoto: LevelPackRemote = {
    available: () => true,
    latestVersion: async (level) => {
      estado.versiones++;
      if (estado.publicados === 'sin-red') throw new Error('sin red');
      return estado.publicados[level]?.version ?? null;
    },
    latest: async (level) => {
      if (estado.publicados === 'sin-red') throw new Error('sin red');
      estado.descargas.push(level);
      return estado.publicados[level] ?? null;
    },
  };
  return Object.assign(estado, { remoto });
}

/** Un permiso de Nova falso que guarda lo aceptado, como el servidor. */
export function permisoFalso(version: number | null = NOVA_CONSENT_VERSION) {
  const estado = { version };
  return {
    estado,
    accepted: vi.fn(async () => estado.version),
    accept: vi.fn(async (nueva: number) => {
      estado.version = nueva;
    }),
    withdraw: vi.fn(async () => {
      estado.version = null;
    }),
  };
}

export async function crearServicios(overrides: CompositionOverrides = {}): Promise<AppServices> {
  const services = createServices(
    createComposition({
      timeZone: 'UTC',
      newId: nuevoId,
      clientVersion: minimaFingida(),
      ...overrides,
    }),
  );
  await Promise.all([
    services.ui.getState().load(),
    services.progress.getState().load(),
    services.curriculumFlag.getState().load(),
    services.clientVersion.getState().load(),
  ]);
  // Con un interruptor fingido (`featureFlags`), su valor ya está puesto al dibujar; igual la mínima.
  await services.curriculumFlag.getState().refresh();
  await services.clientVersion.getState().refresh();
  return services;
}

/** Dibuja la app completa en una ruta, con rutas en memoria. */
export function renderApp(services: AppServices, ruta = '/aprender') {
  const router = createMemoryRouter(appRoutes, { initialEntries: [ruta] });
  const utils = render(
    <AppProvider services={services}>
      <RouterProvider router={router} />
    </AppProvider>,
  );
  return { ...utils, router };
}
