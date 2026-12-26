import { LEVELS, type Level, type LevelPack } from '@linguapop/content';
import type { ClipAudio } from '@linguapop/domain';

type Source<S> = { getState(): S; subscribe(listener: (s: S) => void): () => void };

/** Dos lecturas del mismo paquete traen objetos distintos: se compara lo que dicen. */
const signature = (pack?: Pick<LevelPack, 'audio' | 'audioGb'>) =>
  [pack?.audio, pack?.audioGb]
    .map((audio) => (audio ? `${audio.baseUrl} ${audio.keys.join(' ')}` : ''))
    .join('|');

/**
 * Registra el audio que publica cada paquete listo, solo con el interruptor encendido (AD-23), y al
 * volver la red reintenta lo que faltó. Un nivel que deja de estar en memoria solo se da de baja: sus
 * archivos siguen en el dispositivo mientras siga guardado su paquete. Devuelve cómo parar.
 */
export function startPackAudio(
  flag: Source<{ enabled: boolean }>,
  packs: Source<{ packs: Partial<Record<Level, LevelPack>> }>,
  audio: Pick<ClipAudio, 'use' | 'retry'>,
  connectivity?: Source<{ online: boolean }>,
): () => void {
  const registered = new Map<Level, string>();
  const follow = () => {
    const current = flag.getState().enabled ? packs.getState().packs : {};
    for (const level of LEVELS) {
      const next = current[level];
      if (signature(next) === (registered.get(level) ?? signature())) continue;
      registered.set(level, signature(next));
      audio.use(level, next?.audio, next?.audioGb);
    }
  };
  follow();
  const stops = [flag.subscribe(follow), packs.subscribe(follow)];
  if (connectivity) {
    let wasOnline = connectivity.getState().online;
    stops.push(
      connectivity.subscribe(({ online }) => {
        if (online && !wasOnline && flag.getState().enabled) audio.retry();
        wasOnline = online;
      }),
    );
  }
  return () => stops.forEach((stop) => stop());
}
