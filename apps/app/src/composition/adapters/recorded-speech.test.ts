import { describe, expect, it, vi } from 'vitest';
import { audioKey } from '@linguapop/content';
import type { Speech } from '@linguapop/domain';
import { createMemoryPackStore } from './indexeddb-pack-store';
import {
  audioOfStoredPacks,
  withRecordings,
  type ClipPlayer,
  type RecordingsEnv,
} from './recorded-speech';

function baseFalsa(canSpeak = true) {
  const base: Speech = {
    capabilities: () => ({ canSpeak, canListen: true }),
    speak: vi.fn(async () => true),
    listen: vi.fn(async () => ({ kind: 'silence' as const })),
    cancel: vi.fn(),
  };
  return base;
}

function entornoFalso(claves: string[] | Error) {
  const player = {
    play: vi.fn<ClipPlayer['play']>(async () => 'ended'),
    stop: vi.fn<ClipPlayer['stop']>(),
  };
  const env: RecordingsEnv = {
    baseUrl: '/audio/',
    loadManifest: () =>
      claves instanceof Error ? Promise.reject(claves) : Promise.resolve(claves),
    player,
  };
  return { env, player };
}

describe('voz pregrabada', () => {
  it('con grabación la reproduce y no usa la voz de respaldo', async () => {
    const { env, player } = entornoFalso([audioKey('Hello')]);
    const base = baseFalsa();
    const speech = withRecordings(base, env);
    expect(await speech.speak('Hello')).toBe(true);
    expect(player.play).toHaveBeenCalledWith(`/audio/${audioKey('Hello')}.mp3`, 1);
    expect(base.speak).not.toHaveBeenCalled();
  });

  it('ignora espacios sobrantes al buscar la grabación', async () => {
    const { env, player } = entornoFalso([audioKey('Good morning')]);
    const speech = withRecordings(baseFalsa(), env);
    await speech.speak('  Good   morning ');
    expect(player.play).toHaveBeenCalledTimes(1);
  });

  it('despacio usa la grabación lenta sin estirarla', async () => {
    const { env, player } = entornoFalso([audioKey('Hello', 'slow'), audioKey('Hello')]);
    await withRecordings(baseFalsa(), env).speak('Hello', { rate: 0.55 });
    expect(player.play).toHaveBeenCalledWith(`/audio/${audioKey('Hello', 'slow')}.mp3`, 1);
  });

  it('una palabra sin versión lenta estira la normal', async () => {
    const { env, player } = entornoFalso([audioKey('Hello')]);
    await withRecordings(baseFalsa(), env).speak('Hello', { rate: 0.55 });
    expect(player.play).toHaveBeenCalledWith(`/audio/${audioKey('Hello')}.mp3`, 0.55);
  });

  it('velocidades intermedias ajustan la reproducción de la grabación normal', async () => {
    const { env, player } = entornoFalso([audioKey('Hello')]);
    const speech = withRecordings(baseFalsa(), env);
    await speech.speak('Hello', { rate: 0.8 });
    await speech.speak('Hello', { rate: 1.1 });
    expect(player.play).toHaveBeenNthCalledWith(1, expect.any(String), 0.8);
    expect(player.play).toHaveBeenNthCalledWith(2, expect.any(String), 1.1);
  });

  it('sin grabación para el texto lo dice la voz de respaldo', async () => {
    const { env, player } = entornoFalso([audioKey('Hello')]);
    const base = baseFalsa();
    expect(await withRecordings(base, env).speak('Something new', { rate: 1 })).toBe(true);
    expect(player.play).not.toHaveBeenCalled();
    expect(base.speak).toHaveBeenCalledWith('Something new', { rate: 1 });
  });

  it('si el archivo no se puede reproducir cae a la voz de respaldo', async () => {
    const { env, player } = entornoFalso([audioKey('Hello')]);
    player.play.mockRejectedValueOnce(new Error('404'));
    const base = baseFalsa();
    expect(await withRecordings(base, env).speak('Hello')).toBe(true);
    expect(base.speak).toHaveBeenCalledWith('Hello', {});
  });

  it('cortar la grabación no la reemplaza por la voz de respaldo', async () => {
    const { env, player } = entornoFalso([audioKey('Hello')]);
    player.play.mockResolvedValueOnce('stopped');
    const base = baseFalsa();
    expect(await withRecordings(base, env).speak('Hello')).toBe(false);
    expect(base.speak).not.toHaveBeenCalled();
  });

  it('sin manifiesto todo lo dice la voz de respaldo y puede hablar según ella', async () => {
    const { env } = entornoFalso(new Error('sin red'));
    const mudo = withRecordings(baseFalsa(false), env);
    expect(await mudo.speak('Hello')).toBe(true); // la voz de respaldo (falsa) responde
    expect(mudo.capabilities().canSpeak).toBe(false);
    const habla = withRecordings(baseFalsa(true), env);
    await habla.speak('Hello');
    expect(habla.capabilities().canSpeak).toBe(true);
  });

  it('con grabaciones puede hablar aunque el navegador no tenga voz', async () => {
    const { env } = entornoFalso([audioKey('Hello')]);
    const speech = withRecordings(baseFalsa(false), env);
    await speech.speak('Hello');
    expect(speech.capabilities().canSpeak).toBe(true);
  });

  it('escuchar es de la voz de respaldo y cancelar corta las dos', async () => {
    const { env, player } = entornoFalso([]);
    const base = baseFalsa();
    const speech = withRecordings(base, env);
    expect(speech.capabilities().canListen).toBe(true);
    await speech.listen({ timeoutMs: 100 });
    expect(base.listen).toHaveBeenCalledWith({ timeoutMs: 100 });
    speech.cancel();
    expect(player.stop).toHaveBeenCalled();
    expect(base.cancel).toHaveBeenCalled();
  });

  it('con una voz pedida reproduce la grabación de esa voz', async () => {
    const { env, player } = entornoFalso([audioKey('sheep', 'normal', 'am_michael')]);
    const base = baseFalsa();
    await withRecordings(base, env).speak('sheep', { rate: 1, voice: 'am_michael' });
    expect(player.play).toHaveBeenCalledWith(
      `/audio/${audioKey('sheep', 'normal', 'am_michael')}.mp3`,
      1,
    );
    expect(base.speak).not.toHaveBeenCalled();
  });

  it('sin la grabación de esa voz suena la voz por defecto', async () => {
    const { env, player } = entornoFalso([audioKey('sheep')]);
    const base = baseFalsa();
    expect(await withRecordings(base, env).speak('sheep', { voice: 'am_michael' })).toBe(true);
    expect(player.play).toHaveBeenCalledWith(`/audio/${audioKey('sheep')}.mp3`, 1);
    expect(base.speak).not.toHaveBeenCalled();
  });

  it('sin ninguna grabación habla la voz de respaldo con las mismas opciones', async () => {
    const { env, player } = entornoFalso([]);
    const base = baseFalsa();
    await withRecordings(base, env).speak('sheep', { rate: 1, voice: 'am_michael' });
    expect(player.play).not.toHaveBeenCalled();
    expect(base.speak).toHaveBeenCalledWith('sheep', { rate: 1, voice: 'am_michael' });
  });
});

describe('voz pregrabada con clips remotos', () => {
  const remotoFalso = (claves: string[], urlOf?: (k: string) => Promise<string>) => ({
    has: (k: string) => claves.includes(k),
    urlOf: vi.fn(urlOf ?? (async (k: string) => `blob:${k}`)),
    use: vi.fn(async () => undefined),
  });

  it('una clave que solo tiene el snapshot suena desde el clip remoto', async () => {
    const { env, player } = entornoFalso([]);
    const remote = remotoFalso([audioKey('Brand new')]);
    const base = baseFalsa();
    await withRecordings(base, { ...env, remote }).speak('Brand new');
    expect(player.play).toHaveBeenCalledWith(`blob:${audioKey('Brand new')}`, 1);
    expect(base.speak).not.toHaveBeenCalled();
  });

  it('lo empaquetado manda sobre lo remoto', async () => {
    const { env, player } = entornoFalso([audioKey('Hello')]);
    const remote = remotoFalso([audioKey('Hello')]);
    await withRecordings(baseFalsa(), { ...env, remote }).speak('Hello');
    expect(player.play).toHaveBeenCalledWith(`/audio/${audioKey('Hello')}.mp3`, 1);
    expect(remote.urlOf).not.toHaveBeenCalled();
  });

  it('si el clip remoto no se puede obtener suena la voz de respaldo', async () => {
    const { env, player } = entornoFalso([]);
    const remote = remotoFalso([audioKey('Brand new')], async () => {
      throw new Error('sin red');
    });
    const base = baseFalsa();
    expect(await withRecordings(base, { ...env, remote }).speak('Brand new')).toBe(true);
    expect(player.play).not.toHaveBeenCalled();
    expect(base.speak).toHaveBeenCalledWith('Brand new', {});
  });

  it('la velocidad lenta y la voz por defecto también encuentran lo remoto', async () => {
    const { env, player } = entornoFalso([]);
    const remote = remotoFalso([audioKey('Brand new')]);
    await withRecordings(baseFalsa(), { ...env, remote }).speak('Brand new', {
      rate: 0.55,
      voice: 'am_michael',
    });
    expect(player.play).toHaveBeenCalledWith(`blob:${audioKey('Brand new')}`, 0.55);
  });

  it('si el clip remoto falla y existe el empaquetado de la voz por defecto, suena ese y no la voz del sistema', async () => {
    const { env, player } = entornoFalso([audioKey('Hello')]);
    const remote = remotoFalso([audioKey('Hello', 'normal', 'am_michael')], async () => {
      throw new Error('sin red');
    });
    const base = baseFalsa();
    await withRecordings(base, { ...env, remote }).speak('Hello', { voice: 'am_michael' });
    expect(player.play).toHaveBeenCalledWith(`/audio/${audioKey('Hello')}.mp3`, 1);
    expect(base.speak).not.toHaveBeenCalled();
  });
});

describe('audio de los paquetes guardados', () => {
  it('lee el audio de cada paquete y salta los que no lo traen o está dañado', async () => {
    const audio = { baseUrl: 'https://x.example/audio/', keys: ['0123456789abcd'] };
    const packs = createMemoryPackStore();
    await packs.put('A1', { version: 1, content: { audio, units: 'lo que sea' } });
    await packs.put('A2', { version: 1, content: {} });
    await packs.put('B1', { version: 1, content: null });
    await packs.put('B2', { version: 1, content: { audio: { baseUrl: 'http://x/', keys: [] } } });
    expect(await audioOfStoredPacks(packs)).toEqual([audio]);
  });
});

describe('voz con acento británico', () => {
  const EMMA = 'bf_emma';
  function montar({
    guardadas = [] as string[],
    porBajar = [] as string[],
    vozDelSistema = true,
    empaquetadas = [audioKey('Hello'), audioKey('Hello', 'normal', 'am_michael')],
  } = {}) {
    const { env, player } = entornoFalso(empaquetadas);
    const remote = {
      has: (k: string) => [...guardadas, ...porBajar].includes(k),
      saved: vi.fn(async ([k]: readonly string[]) => guardadas.includes(k!)),
      urlOf: vi.fn(async (k: string) => `blob:${k}`),
    };
    const base = { ...baseFalsa(), hasAccentVoice: vi.fn(async () => vozDelSistema) };
    let acento: 'us' | 'gb' = 'gb';
    const speech = withRecordings(base, { ...env, remote }, () => acento);
    return { speech, player, base, remote, elegir: (a: 'us' | 'gb') => (acento = a) };
  }

  it('suena la grabación británica guardada, y al volver al americano, la americana', async () => {
    const clave = audioKey('Hello', 'normal', EMMA);
    const { speech, player, base, elegir } = montar({ guardadas: [clave] });
    await speech.speak('Hello');
    expect(player.play).toHaveBeenLastCalledWith(`blob:${clave}`, 1);
    elegir('us');
    await speech.speak('Hello');
    expect(player.play).toHaveBeenLastCalledWith(`/audio/${audioKey('Hello')}.mp3`, 1);
    expect(base.speak).not.toHaveBeenCalled();
  });

  it('la tortuga usa la lenta británica y, sin ella, estira la normal', async () => {
    const lenta = audioKey('Hello', 'slow', EMMA);
    const normal = audioKey('Hello', 'normal', EMMA);
    const con = montar({ guardadas: [lenta, normal] });
    await con.speech.speak('Hello', { rate: 0.55 });
    expect(con.player.play).toHaveBeenCalledWith(`blob:${lenta}`, 1);
    const sin = montar({ guardadas: [normal] });
    await sin.speech.speak('Hello', { rate: 0.55 });
    expect(sin.player.play).toHaveBeenCalledWith(`blob:${normal}`, 0.55);
  });

  it('sin guardar aún, habla la voz británica del sistema y no se espera a la red', async () => {
    const { speech, player, base, remote } = montar({
      porBajar: [audioKey('Hello', 'normal', EMMA)],
    });
    expect(await speech.speak('Hello')).toBe(true);
    expect(base.speak).toHaveBeenCalledWith('Hello', {});
    expect(remote.urlOf).not.toHaveBeenCalled();
    expect(player.play).not.toHaveBeenCalled();
  });

  it('sin voz británica del sistema suena la grabación americana, con hablantes variados', async () => {
    const { speech, player, base } = montar({ vozDelSistema: false });
    await speech.speak('Hello');
    expect(player.play).toHaveBeenLastCalledWith(`/audio/${audioKey('Hello')}.mp3`, 1);
    await speech.speak('Hello', { voice: 'bm_george' });
    expect(player.play).toHaveBeenLastCalledWith(
      `/audio/${audioKey('Hello', 'normal', 'am_michael')}.mp3`,
      1,
    );
    expect(base.speak).not.toHaveBeenCalled();
  });

  it('si la voz del sistema falla no queda en silencio: suena la americana', async () => {
    const { speech, player, base } = montar();
    vi.mocked(base.speak).mockResolvedValue(false);
    expect(await speech.speak('Hello')).toBe(true);
    expect(player.play).toHaveBeenCalledWith(`/audio/${audioKey('Hello')}.mp3`, 1);
  });

  it('una grabación corta la voz del sistema que seguía hablando', async () => {
    const { speech, player, base } = montar({ guardadas: [audioKey('Bye', 'normal', EMMA)] });
    vi.mocked(base.speak).mockReturnValue(new Promise(() => undefined));
    void speech.speak('Hello');
    await vi.waitFor(() => expect(base.speak).toHaveBeenCalled());
    await speech.speak('Bye');
    expect(base.cancel).toHaveBeenCalledTimes(1);
    expect(player.play).toHaveBeenCalledTimes(1);
  });

  it('lo que se cancela antes de sonar ya no suena', async () => {
    const { speech, player, base } = montar({ guardadas: [audioKey('Hello', 'normal', EMMA)] });
    const pedido = speech.speak('Hello');
    await Promise.resolve();
    speech.cancel();
    expect(await pedido).toBe(false);
    expect(player.play).not.toHaveBeenCalled();
    expect(base.speak).not.toHaveBeenCalled();
  });
});
