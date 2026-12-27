import { audioKey } from '@linguapop/content';
import type { ClipAudio, ClipLineAudio } from '@linguapop/domain';
import type { ClipPlayer } from './recorded-speech';
import type { RemoteClips } from './remote-clips';

const keyOf = (line: ClipLineAudio) => audioKey(line.text, line.speed ?? 'normal', line.voice);

/**
 * El audio de los clips sobre la caché de clips remotos. Comparte reproductor con la voz del curso
 * (nunca suenan los dos a la vez), pero no su respaldo: sin la grabación de esa voz, `play` lanza.
 */
export function createClipAudio({
  player,
  remote,
  log = (m) => console.warn(m),
}: {
  player: ClipPlayer;
  remote: RemoteClips;
  log?: (message: string) => void;
}): ClipAudio {
  /** Cambia con cada `play` y `stop`: lo que se pidió antes ya no debe sonar. */
  let turn = 0;
  const failed = (error: unknown) =>
    log(`Audio de los paquetes: ${error instanceof Error ? error.message : String(error)}`);
  return {
    use: (level, audio, audioGb) => void remote.useLevel(level, audio, audioGb).catch(failed),
    retry: () => void remote.retryLevels().catch(failed),
    saved: (lines) => remote.saved(lines.map(keyOf)),
    download: (lines) => remote.save(lines.map(keyOf)),
    async play(line) {
      const mine = ++turn;
      player.stop();
      const url = await remote.urlOf(keyOf(line));
      return mine === turn ? player.play(url, 1) : 'stopped';
    },
    stop() {
      turn++;
      player.stop();
    },
    subscribe: remote.subscribe,
  };
}

export const unavailableClipAudio: ClipAudio = {
  use: () => undefined,
  retry: () => undefined,
  saved: async () => false,
  download: async () => false,
  play: () => Promise.reject(new Error('sin audio de clips')),
  stop: () => undefined,
  subscribe: () => () => undefined,
};
