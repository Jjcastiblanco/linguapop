import type { Accent } from '@linguapop/content';
import type { AccentAudio, AccentAudioStatus } from '@linguapop/domain';
import type { RemoteClips } from './remote-clips';

/** Lo que pesa en promedio una grabación (medido con las del curso y los pares). */
const CLIP_KB = 8.4;
/** Al bajar cientos de clips no hace falta contar lo guardado con cada uno. */
export const STATUS_EVERY_MS = 300;

const NOTHING: AccentAudioStatus = {
  available: false,
  total: 0,
  saved: 0,
  sizeMb: 0,
  downloading: false,
  courseMissing: false,
};

/** El acento de la app sobre la caché de clips remotos; sin ella (`null`) siempre es el americano. */
export function createAccentAudio(
  remote: Pick<
    RemoteClips,
    'setAccent' | 'accent' | 'fetchBritish' | 'british' | 'subscribe'
  > | null,
  log: (message: string) => void = (m) => console.warn(m),
): AccentAudio {
  let status = NOTHING;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();
  const failed = (error: unknown) =>
    log(`Audio británico: ${error instanceof Error ? error.message : String(error)}`);

  async function refresh() {
    if (!remote) return;
    const { total, saved, downloading, courseMissing } = await remote.british();
    const next: AccentAudioStatus = {
      available: total > 0,
      total,
      saved,
      sizeMb: Math.max(total > 0 ? 1 : 0, Math.round((total * CLIP_KB) / 1000)),
      downloading,
      courseMissing,
    };
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    listeners.forEach((listener) => listener());
  }

  remote?.subscribe(() => {
    timer ??= setTimeout(() => {
      timer = null;
      void refresh().catch(failed);
    }, STATUS_EVERY_MS);
  });

  return {
    choose: (accent: Accent) => void remote?.setAccent(accent).catch(failed),
    current: () => remote?.accent() ?? 'us',
    status: () => status,
    download: () => void remote?.fetchBritish(true).catch(failed),
    retry: () => void remote?.fetchBritish().catch(failed),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
