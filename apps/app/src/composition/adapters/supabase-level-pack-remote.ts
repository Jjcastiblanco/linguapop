import type { LevelPackRemote, PackLevel } from '@linguapop/domain';

type Row = { content_pack: { version: number; content?: unknown } | null };

/** Lo que el adaptador usa de supabase-js; las pruebas lo reemplazan por uno falso. */
export type LevelPackClientLike = {
  from(table: 'content_pack_latest'): {
    select(columns: string): {
      eq(
        column: 'level',
        value: PackLevel,
      ): {
        maybeSingle(): PromiseLike<{ data: Row | null; error: { message: string } | null }>;
      };
    };
  };
};

/** Sin servidor: no hay paquetes que bajar; la app usa lo que tenga guardado. */
export const unavailableLevelPackRemote: LevelPackRemote = {
  available: () => false,
  latestVersion: async () => null,
  latest: async () => null,
};

/** Lee el puntero `latest` de un nivel y el paquete publicado al que apunta (AD-19). */
export function createSupabaseLevelPackRemote(client: LevelPackClientLike): LevelPackRemote {
  const read = async (level: PackLevel, columns: string) => {
    const { data, error } = await client
      .from('content_pack_latest')
      .select(`content_pack(${columns})`)
      .eq('level', level)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data?.content_pack ?? null;
  };
  return {
    available: () => true,
    // Solo la versión: unos pocos bytes en vez del paquete entero en cada arranque.
    async latestVersion(level) {
      return (await read(level, 'version'))?.version ?? null;
    },
    async latest(level) {
      const pack = await read(level, 'version, content');
      return pack && pack.content !== undefined
        ? { version: pack.version, content: pack.content }
        : null;
    },
  };
}
