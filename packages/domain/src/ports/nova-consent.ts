/**
 * Consentimiento para hablar con Nova o para corregir el resumen de un clip, cada uno por su lado (Ley 1581): el servidor guarda qué versión del aviso aceptó la cuenta, así
 * vale en todos sus dispositivos. Todas las llamadas lanzan si no se pudo hablar con el servidor.
 */
export interface NovaConsent {
  /** La versión aceptada, o `null` si no aceptó ninguna o la retiró. */
  accepted(): Promise<number | null>;
  /** Acepta la versión del aviso que se mostró. */
  accept(version: number): Promise<void>;
  /** Retira el permiso: la IA deja de responder hasta aceptarlo otra vez. */
  withdraw(): Promise<void>;
}
