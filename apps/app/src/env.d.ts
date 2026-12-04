/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** URL del proyecto de Supabase; sin ella la app no ofrece cuentas. */
  readonly VITE_SUPABASE_URL?: string;
  /** Clave anónima pública de Supabase (AD-9); nunca la de servicio. */
  readonly VITE_SUPABASE_ANON_KEY?: string;
  /** ID del cliente OAuth web de Google (público); sin él el APK no ofrece Google. Nunca el del cliente Android. */
  readonly VITE_GOOGLE_WEB_CLIENT_ID?: string;
  /** Clave del sitio de Cloudflare Turnstile (pública); sin ella el alta y el acceso con correo no piden captcha. El secreto vive solo en Supabase. */
  readonly VITE_TURNSTILE_SITE_KEY?: string;
  /** `on` ofrece «Seguir hablando con Nova» al terminar un tema (hoy solo en staging). La clave del proveedor nunca llega aquí. */
  readonly VITE_NOVA_IA?: string;
}
