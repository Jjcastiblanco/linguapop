// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoria } from '../test/helpers';
import { createWebUpdate } from './adapters/web-update';
import { RELEASES_URL, createNativeComposition } from './native';
import { createComposition } from '.';

/** Cambia `window.location` por uno falso que anota recargas y navegaciones. */
function locationFalsa() {
  const original = window.location;
  const falsa = { href: 'http://localhost/', reload: vi.fn() };
  Object.defineProperty(window, 'location', { value: falsa, configurable: true, writable: true });
  return { falsa, restaurar: () => Object.defineProperty(window, 'location', { value: original }) };
}

describe('salir de «Actualiza LinguaPop»', () => {
  let restaurar = () => undefined as unknown;
  afterEach(() => restaurar());

  it('en la web activa la versión nueva que ofrece el service worker', () => {
    const l = locationFalsa();
    restaurar = l.restaurar;
    const update = createWebUpdate();
    const activar = vi.fn();
    update.offer(activar);
    createComposition({ storage: memoria().storage, update }).openUpdate();
    expect(activar).toHaveBeenCalledTimes(1);
    expect(l.falsa.reload).not.toHaveBeenCalled();
  });

  it('en la web, sin versión nueva ofrecida, recarga', () => {
    const l = locationFalsa();
    restaurar = l.restaurar;
    createComposition({ storage: memoria().storage, update: createWebUpdate() }).openUpdate();
    expect(l.falsa.reload).toHaveBeenCalledTimes(1);
  });

  it('en el APK abre la página de versiones publicadas', () => {
    const l = locationFalsa();
    restaurar = l.restaurar;
    createNativeComposition({ storage: memoria().storage }).openUpdate();
    expect(l.falsa.href).toBe('https://github.com/Jjcastiblanco/linguapop/releases/latest');
    expect(RELEASES_URL).toBe(l.falsa.href);
    expect(l.falsa.reload).not.toHaveBeenCalled();
  });
});
