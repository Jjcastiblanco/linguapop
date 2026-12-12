import { describe, expect, it, vi } from 'vitest';
import {
  createSupabaseLevelPackRemote,
  unavailableLevelPackRemote,
  type LevelPackClientLike,
} from './supabase-level-pack-remote';

function cliente(respuesta: { data: unknown; error: { message: string } | null }) {
  const eq = vi.fn(() => ({ maybeSingle: async () => respuesta }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { client: { from } as unknown as LevelPackClientLike, from, select, eq };
}

describe('paquetes por nivel publicados en Supabase', () => {
  it('lee el paquete al que apunta el puntero del nivel', async () => {
    const { client, from, select, eq } = cliente({
      data: { content_pack: { version: 3, content: { level: 'A1' } } },
      error: null,
    });
    expect(await createSupabaseLevelPackRemote(client).latest('A1')).toEqual({
      version: 3,
      content: { level: 'A1' },
    });
    expect(from).toHaveBeenCalledWith('content_pack_latest');
    expect(select).toHaveBeenCalledWith('content_pack(version, content)');
    expect(eq).toHaveBeenCalledWith('level', 'A1');
  });

  it('la versión sola se pide sin el contenido', async () => {
    const { client, select, eq } = cliente({ data: { content_pack: { version: 7 } }, error: null });
    expect(await createSupabaseLevelPackRemote(client).latestVersion('A2')).toBe(7);
    expect(select).toHaveBeenCalledWith('content_pack(version)');
    expect(eq).toHaveBeenCalledWith('level', 'A2');
  });

  it('sin puntero o sin paquete visible devuelve null; un error lanza', async () => {
    const remoto = (r: Parameters<typeof cliente>[0]) =>
      createSupabaseLevelPackRemote(cliente(r).client);
    expect(await remoto({ data: null, error: null }).latest('A1')).toBeNull();
    expect(await remoto({ data: { content_pack: null }, error: null }).latest('A1')).toBeNull();
    expect(await remoto({ data: null, error: null }).latestVersion('A1')).toBeNull();
    expect(
      await remoto({ data: { content_pack: null }, error: null }).latestVersion('A1'),
    ).toBeNull();
    await expect(remoto({ data: null, error: { message: 'caído' } }).latest('A1')).rejects.toThrow(
      'caído',
    );
    await expect(
      remoto({ data: null, error: { message: 'caído' } }).latestVersion('A1'),
    ).rejects.toThrow('caído');
  });

  it('sin servidor no está disponible', async () => {
    expect(unavailableLevelPackRemote.available()).toBe(false);
    expect(await unavailableLevelPackRemote.latest('A1')).toBeNull();
    expect(await unavailableLevelPackRemote.latestVersion('A1')).toBeNull();
  });
});
