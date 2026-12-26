// @vitest-environment jsdom
import { DialogueAgentError, type DialogueAgent, type DialogueFailure } from '@linguapop/domain';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { AppProvider } from '../../composition/context';
import { setInterfaceLanguage } from '../../i18n';
import { crearServicios, memoria, permisoFalso } from '../../test/helpers';
import { NOVA_CONSENT_VERSION, novaNotice, privacyPolicy } from '../legal/legal-content';
import { FREE_TALK_HISTORY, FreeTalk } from './FreeTalk';

async function abrir(reply: DialogueAgent['reply'], permiso = permisoFalso()) {
  const agente = { reply: vi.fn(reply) };
  const services = await crearServicios({
    storage: memoria().storage,
    dialogueAgent: agente,
    novaConsent: permiso,
  });
  const onClose = vi.fn();
  render(
    <MemoryRouter>
      <AppProvider services={services}>
        <FreeTalk topicId="t-presentarse" topicTitle="Presentarse" level="a1" onClose={onClose} />
      </AppProvider>
    </MemoryRouter>,
  );
  // Espera la respuesta del servidor sobre el permiso.
  await waitFor(() => expect(screen.queryByText('Un momento…')).not.toBeInTheDocument());
  const user = userEvent.setup();
  const campo = () => screen.getByRole('textbox', { name: 'Escribe tu respuesta en inglés…' });
  const decir = async (texto: string) => {
    await user.type(campo(), texto);
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
  };
  return { agente, permiso, services, onClose, user, campo, decir };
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
      const services = await crearServicios({
        storage: memoria().storage,
        dialogueAgent: agente,
        novaConsent: permisoFalso(),
      });
      render(
        <AppProvider services={services}>
          <FreeTalk topicId="t-presentarse" topicTitle="x" level="a1" onClose={vi.fn()} />
        </AppProvider>,
      );
      setInterfaceLanguage('en'); // al montar, la app la fija con los ajustes de la persona
      await userEvent.type(await screen.findByRole('textbox'), 'hello{Enter}');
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

describe('aviso antes de hablar con Nova (historia 14.4)', () => {
  const responde = async () => ({ text: 'Hi!', remaining: 9 });
  const casilla = () => screen.getByRole('checkbox', { name: novaNotice.adult });
  const boton = (name: string) => screen.getByRole('button', { name });

  it('la primera vez muestra el aviso en español en vez del chat, y al aceptar lo abre', async () => {
    const ctx = await abrir(responde, permisoFalso(null));
    const titulo = screen.getByRole('heading', { name: 'Antes de hablar con Nova' });
    expect(titulo).toHaveFocus();
    expect(titulo.closest('[lang]')).toHaveAttribute('lang', 'es');
    for (const punto of novaNotice.points) expect(screen.getByText(punto)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    await ctx.user.click(casilla());
    await ctx.user.click(boton('Acepto'));
    expect(ctx.campo()).toHaveFocus();
    await ctx.decir('hello');
    expect(await screen.findByText('Hi!')).toBeInTheDocument();
    expect(ctx.permiso.accept).toHaveBeenCalledExactlyOnceWith(NOVA_CONSENT_VERSION);
  });

  it('sin marcar la casilla no guarda nada y la señala', async () => {
    const ctx = await abrir(responde, permisoFalso(null));
    await ctx.user.click(boton('Acepto'));
    expect(screen.getByRole('alert')).toHaveTextContent('Para seguir, marca la casilla.');
    expect(casilla()).toBeInvalid();
    expect(casilla()).toHaveAccessibleDescription('Para seguir, marca la casilla.');
    expect(casilla()).toHaveFocus();
    expect(ctx.permiso.accept).not.toHaveBeenCalled();
    await ctx.user.click(casilla());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('«Ahora no» vuelve al resumen sin guardar nada', async () => {
    const ctx = await abrir(responde, permisoFalso(null));
    await ctx.user.click(boton('Ahora no'));
    expect(ctx.onClose).toHaveBeenCalledOnce();
    expect(ctx.permiso.accept).not.toHaveBeenCalled();
  });

  it('si no se puede guardar avisa, no abre el chat y deja reintentar', async () => {
    const permiso = permisoFalso(null);
    permiso.accept.mockRejectedValueOnce(new Error('sin red'));
    const ctx = await abrir(responde, permiso);
    await ctx.user.click(casilla());
    await ctx.user.click(boton('Acepto'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo guardar tu respuesta');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await ctx.user.click(boton('Acepto'));
    expect(await screen.findByRole('textbox')).toBeInTheDocument();
  });

  it('con un aviso anterior aceptado se pide de nuevo', async () => {
    await abrir(responde, permisoFalso(NOVA_CONSENT_VERSION - 1));
    expect(casilla()).toBeInTheDocument();
  });

  it('si no se puede leer el permiso avisa y no deja escribir', async () => {
    const permiso = permisoFalso();
    permiso.accepted.mockRejectedValue(new Error('caído'));
    await abrir(responde, permiso);
    expect(screen.getByRole('alert')).toHaveTextContent('Nova no puede responder ahora');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('la política se lee encima y al cerrarla sigue la casilla marcada', async () => {
    const ctx = await abrir(responde, permisoFalso(null));
    await ctx.user.click(casilla());
    await ctx.user.click(boton('Política de privacidad'));
    expect(
      screen.getByRole('heading', { level: 1, name: privacyPolicy.title }),
    ).toBeInTheDocument();
    await ctx.user.click(boton('Cerrar'));
    expect(casilla()).toBeChecked();
  });

  it('si el permiso se retira a mitad de la charla, se pide de nuevo sin perder nada', async () => {
    const respuestas = [
      responde,
      async () => {
        throw new DialogueAgentError('consent');
      },
      async () => ({ text: 'Great!', remaining: 8 }),
    ];
    const ctx = await abrir(() => respuestas.shift()!());
    await ctx.decir('hello');
    await screen.findByText('Hi!');
    await ctx.decir('i like music');
    await ctx.user.click(await screen.findByRole('checkbox', { name: novaNotice.adult }));
    await ctx.user.click(boton('Acepto'));
    expect(await screen.findByRole('textbox')).toHaveValue('i like music');
    const charla = within(screen.getByTestId('free-talk-log'));
    expect(charla.getByText('Hi!')).toBeInTheDocument();
    expect(charla.queryByText('i like music')).not.toBeInTheDocument();
    await ctx.user.click(boton('Enviar'));
    expect(await screen.findByText('Great!')).toBeInTheDocument();
    expect(ctx.agente.reply.mock.lastCall![0].history).toHaveLength(2);
  });

  it('si se acepta aquí, Nova responde y luego se retira en otro lado, también se pide de nuevo', async () => {
    const respuestas = [
      responde,
      async () => {
        throw new DialogueAgentError('consent');
      },
    ];
    const ctx = await abrir(() => respuestas.shift()!(), permisoFalso(null));
    await ctx.user.click(casilla());
    await ctx.user.click(boton('Acepto'));
    await ctx.decir('hello');
    await screen.findByText('Hi!');
    await ctx.decir('bye');
    expect(await screen.findByRole('checkbox')).not.toBeChecked();
  });

  it('si lo devuelto y lo que se iba escribiendo pasan del tope, lo dice y no deja enviar', async () => {
    let fallar!: (e: Error) => void;
    const ctx = await abrir(() => new Promise((_, rechazar) => (fallar = rechazar)));
    await ctx.user.click(ctx.campo());
    await ctx.user.paste('a'.repeat(200));
    await ctx.user.keyboard('{Enter}');
    await ctx.user.paste('b'.repeat(200));
    fallar(new DialogueAgentError('consent'));
    await ctx.user.click(await screen.findByRole('checkbox'));
    await ctx.user.click(boton('Acepto'));
    expect(await screen.findByRole('alert')).toHaveTextContent('acórtalo a 300 caracteres');
    expect(ctx.campo()).toHaveValue(`${'a'.repeat(200)} ${'b'.repeat(200)}`);
    expect(boton('Enviar')).toBeDisabled();
  });

  it('si tras aceptar el servidor pide otro aviso, lo dice en vez de repetir el mismo', async () => {
    const ctx = await abrir(async () => {
      throw new DialogueAgentError('consent');
    }, permisoFalso(null));
    await ctx.user.click(casilla());
    await ctx.user.click(boton('Acepto'));
    await ctx.decir('hello');
    expect(await screen.findByRole('alert')).toHaveTextContent('Actualiza la app');
  });
});
