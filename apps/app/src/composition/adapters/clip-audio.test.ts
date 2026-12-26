import { audioKey } from '@linguapop/content';
import { describe, expect, it, vi } from 'vitest';
import { createClipAudio } from './clip-audio';
import { createRemoteClips } from './remote-clips';

const BASE = 'https://proyecto.supabase.co/storage/v1/object/public/audio/';
const EMMA = { text: 'Good afternoon.', voice: 'bf_emma' };
const GEORGE = { text: 'Good afternoon.', voice: 'bm_george' };
const claveDe = (l: typeof EMMA) => audioKey(l.text, 'normal', l.voice);

function montar() {
  const datos = new Map<string, Response>();
  const fetchClip = vi.fn(
    async (_url: string) => new Response(new Blob(['x'], { type: 'audio/mpeg' }), { status: 200 }),
  );
  const remote = createRemoteClips({
    openCache: async () => ({
      match: async (url) => datos.get(url)?.clone(),
      put: async (url, r) => void datos.set(url, r.clone()),
      keys: async () => [...datos.keys()],
      delete: async (url) => datos.delete(url),
    }),
    fetchClip: fetchClip as never,
    objectUrl: () => `blob:${objetos++}`,
    revokeUrl: () => undefined,
    saveData: () => true,
  });
  let objetos = 0;
  const player = { play: vi.fn(async () => 'ended' as const), stop: vi.fn() };
  return { audio: createClipAudio({ player, remote, log: vi.fn() }), fetchClip, player };
}

describe('audio de los clips', () => {
  it('cada hablante suena con la grabación de su voz', async () => {
    const { audio, fetchClip, player } = montar();
    audio.use('A1', { baseUrl: BASE, keys: [claveDe(EMMA), claveDe(GEORGE)] });
    expect(await audio.play(EMMA)).toBe('ended');
    expect(await audio.play(GEORGE)).toBe('ended');
    expect(fetchClip.mock.calls.map(([url]) => url)).toEqual(
      [EMMA, GEORGE].map((l) => `${BASE}${claveDe(l)}.mp3`),
    );
    expect(player.play.mock.calls).toEqual([
      ['blob:0', 1],
      ['blob:1', 1],
    ]);
  });

  it('sin la grabación de esa voz lanza: no hay voz de respaldo', async () => {
    const { audio, player } = montar();
    audio.use('A1', { baseUrl: BASE, keys: [claveDe(EMMA)] });
    await expect(audio.play(GEORGE)).rejects.toThrow('clip desconocido');
    expect(player.play).not.toHaveBeenCalled();
  });

  it('descargado, suena sin red', async () => {
    const { audio, fetchClip } = montar();
    audio.use('A1', { baseUrl: BASE, keys: [claveDe(EMMA)] });
    expect(await audio.saved([EMMA])).toBe(false);
    expect(await audio.download([EMMA])).toBe(true);
    fetchClip.mockRejectedValue(new Error('sin red'));
    expect(await audio.saved([EMMA])).toBe(true);
    expect(await audio.play(EMMA)).toBe('ended');
  });

  it('si se corta antes de empezar a sonar, ya no suena', async () => {
    const { audio, player } = montar();
    audio.use('A1', { baseUrl: BASE, keys: [claveDe(EMMA)] });
    const pedido = audio.play(EMMA);
    audio.stop();
    expect(await pedido).toBe('stopped');
    expect(player.play).not.toHaveBeenCalled();
  });
});
