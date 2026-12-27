import type { Clock, LocalStore } from '@linguapop/domain';
import { useEffect, useState } from 'react';
import { useServices } from '../../composition/context';

/** Los videos que YouTube no dejó ver en este dispositivo, con hasta cuándo se ocultan (ms). */
const KEY = 'linguapop:videos-ocultos';
/** Un video retirado se vuelve a probar al día siguiente: pudo ser una falla de YouTube. */
export const HIDE_VIDEO_MS = 24 * 60 * 60 * 1000;

type Deps = { store: LocalStore; clock: Clock };

async function read({ store, clock }: Deps): Promise<Record<string, number>> {
  try {
    const raw: unknown = JSON.parse((await store.get(KEY)) ?? '{}');
    if (typeof raw !== 'object' || raw === null) return {};
    const now = clock.now();
    return Object.fromEntries(
      Object.entries(raw).filter(
        // Un reloj que se atrasó no puede alargar la espera.
        ([, until]) => typeof until === 'number' && until > now && until <= now + HIDE_VIDEO_MS,
      ),
    );
  } catch {
    return {};
  }
}

export async function hideVideo(deps: Deps, youtubeId: string): Promise<void> {
  const hidden = await read(deps);
  await deps.store.set(
    KEY,
    JSON.stringify({ ...hidden, [youtubeId]: deps.clock.now() + HIDE_VIDEO_MS }),
  );
}

/** Los ids de YouTube ocultos ahora; `null` mientras se leen. */
export function useHiddenVideos(): ReadonlySet<string> | null {
  const { composition } = useServices();
  const [hidden, setHidden] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    let alive = true;
    void read(composition).then((h) => alive && setHidden(new Set(Object.keys(h))));
    return () => {
      alive = false;
    };
  }, [composition]);
  return hidden;
}
