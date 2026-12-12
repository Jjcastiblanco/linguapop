/**
 * Versión de esta app (AD-36), igual para la web y el APK. Se compara con la mínima que publica el
 * servidor: si queda por debajo, la app se bloquea con «Actualiza LinguaPop» y no envía eventos.
 * Subirla solo cuando cambia la forma de los datos que la app envía o lee, no en cada versión.
 */
export const CLIENT_VERSION = 1;
