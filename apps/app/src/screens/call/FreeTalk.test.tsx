// @vitest-environment jsdom
import { DialogueAgentError, type DialogueAgent, type DialogueFailure } from '@linguapop/domain';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../../composition/context';
import { setInterfaceLanguage } from '../../i18n';
import { crearServicios, memoria } from '../../test/helpers';
import { FREE_TALK_HISTORY, FreeTalk } from './FreeTalk';

async function abrir(reply: DialogueAgent['reply']) {
  const agente = { reply: vi.fn(reply) };
  const services = await crearServicios({ storage: memoria().storage, dialogueAgent: agente });
  const onClose = vi.fn();
  render(
    <AppProvider services={services}>
      <FreeTalk topicId="t-presentarse" topicTitle="Presentarse" level="a1" onClose={onClose} />
    </AppProvider>,
  );
  const user = userEvent.setup();
  const campo = () => screen.getByRole('textbox', { name: 'Escribe tu respuesta en inglés…' });
  const decir = async (texto: string) => {
    await user.type(campo(), texto);
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
  };
  return { agente, services, onClose, user, campo, decir };
}

describe('conversación libre con Nova', () => {
  it('manda el tema, el nivel y el historial, y muestra las respuestas', async () => {
    let n = 0;
    const ctx = await abrir(async () => ({ text: `Reply ${++n}`, remaining: 20 - n }));
    await ctx.decir('hello');
    expect(await screen.findByText('Reply 1')).toBeInTheDocument();
    await ctx.decir('i am fine');
    expect(await screen.findByText('Reply 2')).toBeInTheDocument();
    expect(ctx.agente.reply).toHaveBeenLastCalledWith({
      topicId: 't-presentarse',
      level: 'a1',
      history: [
        { role: 'user', text: 'hello' },
        { role: 'nova', text: 'Reply 1' },
      ],
      userText: 'i am fine',
      awaiting: false,
      language: 'es',
    });
    expect(screen.getByText(/«Presentarse»/)).toBeInTheDocument();
  });

  it('tras enviar el campo sigue con el foco, también mientras Nova piensa', async () => {
    let responder!: (r: { text: string; remaining: number }) => void;
    const ctx = await abrir(() => new Promise((res) => (responder = res)));
    await ctx.decir('hello');
    expect(screen.getByText('Nova está escribiendo…')).toBeInTheDocument();
    expect(ctx.campo()).toBeEnabled();
    expect(ctx.campo()).toHaveFocus();
    await ctx.user.type(ctx.campo(), 'next{Enter}');
    expect(ctx.agente.reply).toHaveBeenCalledTimes(1);
    expect(ctx.campo()).toHaveValue('next');
    responder({ text: 'Reply 1', remaining: 19 });
    expect(await screen.findByText('Reply 1')).toBeInTheDocument();
    expect(ctx.campo()).toHaveFocus();
    expect(ctx.campo()).toHaveValue('next');
  });

  it('el historial que viaja se recorta a los últimos 10 mensajes', async () => {
    let n = 0;
    const ctx = await abrir(async () => ({ text: `Reply ${++n}`, remaining: 20 - n }));
    for (let i = 1; i <= 7; i++) {
      await ctx.decir(`turn ${i}`);
      await screen.findByText(`Reply ${i}`);
    }
    const ultima = ctx.agente.reply.mock.lastCall![0];
    expect(ultima.history).toHaveLength(FREE_TALK_HISTORY);
    expect(ultima.history[0]).toEqual({ role: 'user', text: 'turn 2' });
    expect(ultima.history.at(-1)).toEqual({ role: 'nova', text: 'Reply 6' });
  });

  it('el campo no admite más de 300 caracteres', async () => {
    const ctx = await abrir(async () => ({ text: 'Hi', remaining: 1 }));
    expect(ctx.campo()).toHaveAttribute('maxLength', '300');
  });

  it.each([
    ['user-limit', 'Ya practicaste mucho con Nova hoy. Vuelve mañana.'],
    ['global-limit', 'Nova ya habló mucho hoy. Vuelve mañana.'],
    ['signed-out', 'Inicia sesión para seguir hablando con Nova.'],
    ['unavailable', 'Nova no puede responder ahora. Inténtalo más tarde.'],
    ['network', 'Sin conexión: Nova no puede responder ahora.'],
  ] as [DialogueFailure, string][])(
    'ante %s avisa y la conversación termina',
    async (motivo, aviso) => {
      const ctx = await abrir(async () => {
        throw new DialogueAgentError(motivo);
      });
      await ctx.decir('hello');
      expect(await screen.findByRole('alert')).toHaveTextContent(aviso);
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      await ctx.user.click(screen.getByRole('button', { name: 'Terminar' }));
      expect(ctx.onClose).toHaveBeenCalled();
    },
  );

  it('un error inesperado también termina la conversación con aviso', async () => {
    const ctx = await abrir(async () => {
      throw new Error('raro');
    });
    await ctx.decir('hello');
    expect(await screen.findByRole('alert')).toHaveTextContent('Nova no puede responder ahora');
  });

  it('si Nova pide corregirse, el turno siguiente es el intento y la explicación sale aparte', async () => {
    const respuestas = [
      { text: 'Almost! Try your age again.', remaining: 9, step: 'ask' as const },
      { text: 'Great!', remaining: 8, step: 'none' as const, note: 'La edad va con «to be».' },
      { text: 'Nice!', remaining: 7, step: 'none' as const },
    ];
    const ctx = await abrir(async () => respuestas.shift()!);
    await ctx.decir('i have 15 years');
    await screen.findByText('Almost! Try your age again.');
    expect(screen.queryByTestId('free-talk-note')).not.toBeInTheDocument();
    await ctx.decir('i am 15');
    const nota = await screen.findByTestId('free-talk-note');
    expect(nota).toHaveTextContent('¿Por qué? La edad va con «to be».');
    expect(nota).toHaveAttribute('lang', 'es');
    await ctx.decir('thanks');
    await screen.findByText('Nice!');
    expect(ctx.agente.reply.mock.calls.map(([e]) => e.awaiting)).toEqual([false, true, false]);
    // La explicación no viaja al modelo.
    expect(ctx.agente.reply.mock.lastCall![0].history.at(-1)).toEqual({
      role: 'nova',
      text: 'Great!',
    });
  });

  it('con inmersión pide la explicación en inglés y la marca así', async () => {
    try {
      const agente = {
        reply: vi.fn(async () => ({ text: 'Great!', remaining: 8, note: 'Use "to be".' })),
      };
      const services = await crearServicios({ storage: memoria().storage, dialogueAgent: agente });
      render(
        <AppProvider services={services}>
          <FreeTalk topicId="t-presentarse" topicTitle="x" level="a1" onClose={vi.fn()} />
        </AppProvider>,
      );
      setInterfaceLanguage('en'); // al montar, la app la fija con los ajustes de la persona
      await userEvent.type(screen.getByRole('textbox'), 'hello{Enter}');
      expect(await screen.findByTestId('free-talk-note')).toHaveAttribute('lang', 'en');
      expect(agente.reply).toHaveBeenCalledWith(expect.objectContaining({ language: 'en' }));
    } finally {
      setInterfaceLanguage('es');
    }
  });

  it('no registra eventos de progreso ni da XP', async () => {
    const ctx = await abrir(async () => ({ text: 'Great!', remaining: 3 }));
    const antes = ctx.services.progress.getState().events.length;
    const xp = ctx.services.progress.getState().progress.xp;
    await ctx.decir('hello');
    await within(screen.getByTestId('free-talk-log')).findByText('Great!');
    expect(ctx.services.progress.getState().events).toHaveLength(antes);
    expect(ctx.services.progress.getState().progress.xp).toBe(xp);
  });
});
