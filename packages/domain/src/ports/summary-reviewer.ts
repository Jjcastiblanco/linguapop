/** Un error del resumen: dónde empieza en el texto enviado, cómo se escribe bien y la pista, si la hay. */
export type SummaryMistake = { start: number; wrong: string; correct: string; hint?: string };

export type SummaryReview = {
  /** El texto trae señales de daño o abuso: no se corrige y se invita a pedir ayuda. */
  danger: boolean;
  mistakes: SummaryMistake[];
};

/** Por qué no se revisó: `closed` es sin el currículo nuevo; lo demás, como en `DialogueFailure`. */
export type SummaryFailure =
  | 'signed-out'
  | 'closed'
  | 'consent'
  | 'user-limit'
  | 'global-limit'
  | 'invalid'
  | 'unavailable'
  | 'network';

/** Fallo tipado de `SummaryReviewer.review`. */
export class SummaryReviewError extends Error {
  readonly reason: SummaryFailure;

  constructor(reason: SummaryFailure) {
    super(`El resumen no se revisó: ${reason}`);
    this.reason = reason;
    this.name = 'SummaryReviewError';
  }
}

/** Revisa con IA el resumen que la persona escribe de un clip, a través del servidor; el texto no se guarda allí. */
export interface SummaryReviewer {
  /** `text` va ya recortado. Falla con `SummaryReviewError`. */
  review(input: { text: string; language: 'es' | 'en' }): Promise<SummaryReview>;
}
