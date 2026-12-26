import type { Accent } from '@linguapop/content';
import type { AccentAudio } from '@linguapop/domain';

type Source<S> = { getState(): S; subscribe(listener: (s: S) => void): () => void };

/**
 * Lleva el acento elegido en Perfil al audio y, al volver la red, reintenta lo que faltó por guardar.
 * Vale para todas las cuentas, con o sin el currículo nuevo. Devuelve cómo parar.
 */
export function startAccentAudio(
  ui: Source<{ accent: Accent }>,
  audio: Pick<AccentAudio, 'choose' | 'retry'>,
  connectivity: Source<{ online: boolean }>,
): () => void {
  let chosen = ui.getState().accent;
  let wasOnline = connectivity.getState().online;
  audio.choose(chosen);
  const stops = [
    ui.subscribe(({ accent }) => {
      if (accent === chosen) return;
      chosen = accent;
      audio.choose(accent);
    }),
    connectivity.subscribe(({ online }) => {
      if (online && !wasOnline) audio.retry();
      wasOnline = online;
    }),
  ];
  return () => stops.forEach((stop) => stop());
}
