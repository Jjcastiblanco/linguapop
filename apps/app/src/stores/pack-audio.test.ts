import type { LevelPack } from '@linguapop/content';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { startPackAudio } from './pack-audio';

const audioDe = (...keys: string[]) => ({ baseUrl: 'https://x.example/audio/', keys });
const pack = (audio?: ReturnType<typeof audioDe>, audioGb?: ReturnType<typeof audioDe>) =>
  ({ audio, audioGb }) as LevelPack;
type Packs = { packs: Partial<Record<'A1' | 'A2', LevelPack>> };

function montar(enabled: boolean, inicial: Packs['packs'] = {}) {
  const flag = createStore(() => ({ enabled }));
  const packs = createStore<Packs>(() => ({ packs: inicial }));
  const red = createStore(() => ({ online: false }));
  const audio = { use: vi.fn(), retry: vi.fn() };
  const stop = startPackAudio(flag, packs, audio, red);
  return { flag, packs, red, audio, stop };
}

describe('audio de los paquetes listos', () => {
  it('registra cada nivel con audio y no repite al releer el mismo paquete', () => {
    const { packs, audio } = montar(true, { A1: pack(audioDe('a')) });
    packs.setState({ packs: { A1: pack(audioDe('a')), A2: pack(audioDe('b')) } });
    packs.setState({ packs: { A1: pack(audioDe('a', 'c')), A2: pack(audioDe('b')) } });
    expect(audio.use.mock.calls).toEqual([
      ['A1', audioDe('a'), undefined],
      ['A2', audioDe('b'), undefined],
      ['A1', audioDe('a', 'c'), undefined],
    ]);
  });

  it('una versión que solo agrega el británico también se registra', () => {
    const { packs, audio } = montar(true, { A1: pack(audioDe('a')) });
    packs.setState({ packs: { A1: pack(audioDe('a'), audioDe('g')) } });
    expect(audio.use).toHaveBeenLastCalledWith('A1', audioDe('a'), audioDe('g'));
  });

  it('con el interruptor apagado no registra ni reintenta nada; al encenderse, sí', () => {
    const { flag, red, audio } = montar(false, { A1: pack(audioDe('a')) });
    red.setState({ online: true });
    expect(audio.use).not.toHaveBeenCalled();
    expect(audio.retry).not.toHaveBeenCalled();
    flag.setState({ enabled: true });
    expect(audio.use).toHaveBeenCalledExactlyOnceWith('A1', audioDe('a'), undefined);
    flag.setState({ enabled: false });
    expect(audio.use).toHaveBeenLastCalledWith('A1', undefined, undefined);
  });

  it('reintenta al volver la red y deja de hacerlo al parar', () => {
    const { red, audio, stop } = montar(true);
    red.setState({ online: true });
    expect(audio.retry).toHaveBeenCalledTimes(1);
    red.setState({ online: false });
    stop();
    red.setState({ online: true });
    expect(audio.retry).toHaveBeenCalledTimes(1);
  });
});
