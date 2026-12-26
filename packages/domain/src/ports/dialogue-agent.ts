import type { EstimatedLevel } from '../progress/level';

export type DialogueMessage = { role: 'user' | 'nova'; text: string };

/**
 * Por qué no respondió Nova: sin sesión, sin el aviso aceptado (historia 14.4), sin turnos de la persona hoy, sin turnos globales hoy,
 * entrada rechazada, proveedor o función caídos, o sin red.
 */
export type DialogueFailure =
  'signed-out' | 'consent' | 'user-limit' | 'global-limit' | 'invalid' | 'unavailable' | 'network';

/** Fallo tipado de `DialogueAgent.reply`. */
export class DialogueAgentError extends Error {
  readonly reason: DialogueFailure;

  constructor(reason: DialogueFailure) {
    super(`Nova no respondió: ${reason}`);
    this.reason = reason;
    this.name = 'DialogueAgentError';
  }
}

/** Respuesta de Nova. Con el currículo nuevo trae además `step` y, tras un intento de corrección, `note`. */
export type DialogueReply = {
  text: string;
  /** Turnos que le quedan hoy a la persona. */
  remaining: number;
  /** `ask`: Nova pidió corregir algo y el próximo mensaje es el intento. */
  step?: 'ask' | 'none';
  /** Por qué la forma correcta es así, en el idioma de las explicaciones. */
  note?: string;
};

/** Conversación libre con Nova a través del servidor (AD-9); el árbol de diálogo no la usa. */
export interface DialogueAgent {
  /** Falla con `DialogueAgentError`. */
  reply(input: {
    topicId: string;
    level: EstimatedLevel;
    history: DialogueMessage[];
    userText: string;
    /** ¿Este mensaje responde a una corrección que pidió Nova? */
    awaiting: boolean;
    /** Idioma de las explicaciones: el de la interfaz. */
    language: 'es' | 'en';
  }): Promise<DialogueReply>;
}
