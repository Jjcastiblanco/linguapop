import type { EstimatedLevel } from '../progress/level';

export type DialogueMessage = { role: 'user' | 'nova'; text: string };

/**
 * Por qué no respondió Nova: sin sesión, sin turnos de la persona hoy, sin turnos globales hoy,
 * entrada rechazada, proveedor o función caídos, o sin red.
 */
export type DialogueFailure =
  'signed-out' | 'user-limit' | 'global-limit' | 'invalid' | 'unavailable' | 'network';

/** Fallo tipado de `DialogueAgent.reply`. */
export class DialogueAgentError extends Error {
  readonly reason: DialogueFailure;

  constructor(reason: DialogueFailure) {
    super(`Nova no respondió: ${reason}`);
    this.reason = reason;
    this.name = 'DialogueAgentError';
  }
}

/** Conversación libre con Nova a través del servidor (AD-9); el árbol de diálogo no la usa. */
export interface DialogueAgent {
  /** Falla con `DialogueAgentError`. `remaining` son los turnos que le quedan hoy a la persona. */
  reply(input: {
    topicId: string;
    level: EstimatedLevel;
    history: DialogueMessage[];
    userText: string;
  }): Promise<{ text: string; remaining: number }>;
}
