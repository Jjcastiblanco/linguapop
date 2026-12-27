/**
 * Textos legales de la app: política de tratamiento de datos (Ley 1581 de 2012 y Decreto 1377 de
 * 2013, Colombia) y condiciones de uso. Van solo en español, también con el modo inmersión: son
 * documentos con efecto legal y una traducción aparte podría decir algo distinto. Por eso no están
 * en el catálogo de `i18n` (que exige las mismas claves en inglés); los rótulos de la pantalla sí.
 *
 * Al cambiar un texto, actualizar `LEGAL_UPDATED`. Lo que se describe aquí debe seguir siendo
 * cierto: si la app empieza a guardar otro dato o a usar otro proveedor, se cambia este archivo.
 */

/** Canal de contacto para consultas, reclamos y ejercicio de derechos sobre los datos. */
export const LEGAL_CONTACT_EMAIL = 'llinguapop@gmail.com';

/** Fecha de la última actualización de los dos documentos. */
export const LEGAL_UPDATED = '27 de diciembre de 2026';

export type LegalSection = { heading: string; paragraphs: string[] };
export type LegalDocument = { title: string; intro: string; sections: LegalSection[] };

/**
 * Versión del aviso de Nova. Sube cuando cambia el fondo del aviso, y entonces se pide aceptarlo de nuevo; tiene que
 * ser la misma que exige la función `nova` (`NOVA_CONSENT_VERSION` de `supabase/functions/nova/core.ts`).
 */
export const NOVA_CONSENT_VERSION = 1;

/** Lo pide la licencia del modelo que usa Nova. */
const MODELO = 'Built with Llama';

/** Como `NOVA_CONSENT_VERSION`, para el aviso del resumen (`SUMMARY_CONSENT_VERSION` de la función `resumen`). */
export const SUMMARY_CONSENT_VERSION = 1;

/** Aviso que se acepta antes de hablar con Nova. */
export const novaNotice = {
  title: 'Antes de hablar con Nova',
  points: [
    'Nova es una inteligencia artificial, no una persona, y puede equivocarse.',
    'Lo que le escribes lo procesa Cloudflare, un proveedor externo, en Estados Unidos u otros países.',
    'Cloudflare no usa tus mensajes para entrenar modelos ni los guarda después de responder. LinguaPop tampoco guarda la conversación.',
    'No escribas datos personales ni sensibles, tuyos o de otras personas: nombres completos, direcciones, teléfonos, contraseñas, datos de salud.',
    'Aceptar es opcional y puedes retirar tu permiso cuando quieras desde Perfil. El resto de la app funciona igual.',
  ],
  adult: 'Tengo 18 años o más, o mi madre, padre o representante me autoriza.',
  model: MODELO,
};

export type ConsentNoticeText = typeof novaNotice;

/** Aviso que se acepta antes de corregir el primer resumen de un clip. */
export const summaryNotice: ConsentNoticeText = {
  title: 'Antes de corregir tu resumen',
  points: [
    'Tu resumen lo revisa una inteligencia artificial, no una persona, y puede equivocarse. No pone nota.',
    'Lo que escribes lo procesa Cloudflare, un proveedor externo, en Estados Unidos u otros países.',
    'Cloudflare no usa tus textos para entrenar modelos ni los guarda después de responder. LinguaPop no guarda el resumen: solo guarda en tu progreso los trozos que no logres corregir, para repasarlos.',
    'No escribas datos personales ni sensibles, tuyos o de otras personas: nombres completos, direcciones, teléfonos, contraseñas, datos de salud.',
    'Aceptar es opcional y puedes retirar tu permiso cuando quieras desde Perfil. El resto de la app funciona igual.',
  ],
  adult: novaNotice.adult,
  model: MODELO,
};

const contacto = `escribe a ${LEGAL_CONTACT_EMAIL}`;

export const privacyPolicy: LegalDocument = {
  title: 'Política de privacidad y tratamiento de datos',
  intro:
    'Esta política explica qué datos personales trata LinguaPop, para qué, con quién se comparten y cómo puedes ejercer tus derechos como titular, según la Ley 1581 de 2012 y el Decreto 1377 de 2013 de Colombia.',
  sections: [
    {
      heading: '1. Responsable del tratamiento',
      paragraphs: [
        `El responsable es LinguaPop, proyecto con domicilio en Colombia. Para cualquier asunto sobre tus datos, ${contacto}.`,
      ],
    },
    {
      heading: '2. Qué datos tratamos',
      paragraphs: [
        'Sin cuenta: tu progreso (lecciones, respuestas, racha, gemas y ajustes) se guarda solo en tu dispositivo y no se envía a nuestros servidores.',
        'Con cuenta: tu correo electrónico y tu contraseña (guardada cifrada, nunca en texto plano). Si entras con Google, recibimos de Google tu correo y los datos básicos de tu perfil (nombre e imagen).',
        'Si creas cuenta también guardamos: el nombre que eliges mostrar (opcional), tu progreso de aprendizaje (lecciones completadas, respuestas, puntos de experiencia, compras con gemas virtuales) y tu participación en las ligas semanales.',
        'Datos técnicos: al usar la app, nuestros proveedores reciben datos de conexión como la dirección IP y el tipo de navegador, necesarios para servir la app, proteger el registro contra robots y mantener la seguridad.',
        'Micrófono en los ejercicios: solo se usa cuando un ejercicio te pide hablar. Si tu navegador tiene reconocimiento de voz propio (por ejemplo Chrome), el audio lo procesa el proveedor del navegador según sus condiciones; si usas el modelo de voz descargable, el audio se procesa en tu dispositivo y no sale de él. No guardamos grabaciones de los ejercicios.',
        'Micrófono en el examen de nivel: en la parte de habla grabamos tu voz (hasta 60 segundos por tarea) y la subimos a nuestro servidor para calificarla. Un sistema de inteligencia artificial la pasa a texto y califica ese texto; no evaluamos tu pronunciación ni usamos tu voz para identificarte. La grabación se borra cuando se califica y nunca se guarda más de 48 horas.',
        'Examen de nivel: guardamos tus respuestas, lo que escribes, la transcripción de lo que dices, las notas y los comentarios de la calificación.',
        'Conversación libre con Nova: no guardamos lo que escribes ni lo que Nova responde. Solo guardamos qué versión del aviso aceptaste, cuándo la aceptaste, cuándo la retiraste y cuánto usas la inteligencia artificial, para respetar el límite diario.',
        'Resumen de un clip: no guardamos en nuestro servidor el texto que escribes; el borrador queda solo en tu dispositivo hasta que terminas o cierras sesión. En tu progreso guardamos los trozos con error que no lograste corregir y su corrección, para repasarlos, y además qué versión del aviso aceptaste, cuándo la aceptaste, cuándo la retiraste y cuánto usas la inteligencia artificial.',
        'Videos de YouTube: algunas unidades traen un video que se ve con el reproductor oficial de YouTube, un servicio de Google. Solo cuando abres uno, tu dispositivo se conecta con YouTube, que recibe datos como tu dirección IP, el tipo de dispositivo y lo que haces en el reproductor, puede guardar información en tu dispositivo y puede mostrar anuncios. No guardamos si viste el video; sí tus respuestas a sus preguntas, como en cualquier ejercicio. Los videos son opcionales.',
        'No tratamos datos sensibles, no ponemos publicidad propia, no usamos herramientas de analítica de terceros y no vendemos tus datos. Lo que muestra y mide el reproductor de YouTube depende de Google.',
      ],
    },
    {
      heading: '3. Para qué los usamos',
      paragraphs: [
        'Crear y proteger tu cuenta, guardar tu progreso para que lo recuperes en otro dispositivo, organizar las ligas semanales, prevenir abusos y responder tus consultas. No usamos tus datos para fines distintos sin pedirte una nueva autorización.',
      ],
    },
    {
      heading: '4. Autorización',
      paragraphs: [
        'Al crear una cuenta, con correo o con Google, autorizas de forma previa, expresa e informada el tratamiento de tus datos para las finalidades de esta política. Puedes usar la app sin cuenta, como invitado, sin entregar datos personales.',
        'Para la conversación libre con Nova te pedimos además una autorización aparte, con su propio aviso, antes del primer mensaje. Es opcional: puedes retirarla cuando quieras desde Perfil → Retirar el permiso de Nova, y Nova deja de responder hasta que la aceptes otra vez. Si el aviso cambia de fondo, te lo pedimos de nuevo.',
        'Para corregir el resumen de un clip con inteligencia artificial te pedimos otra autorización, también aparte y opcional. Puedes retirarla desde Perfil → Retirar el permiso de corregir resúmenes.',
      ],
    },
    {
      heading: '5. Quién más ve tus datos',
      paragraphs: [
        'En las ligas, los demás participantes de tu grupo ven el nombre que elegiste mostrar y tus puntos de la semana. Nunca ven tu correo.',
        'Para funcionar usamos proveedores que tratan datos por cuenta nuestra (encargados): Supabase (base de datos y cuentas), Cloudflare (alojamiento de la web, verificación contra robots con Turnstile e inteligencia artificial: procesa los textos que escribes a Nova, en el resumen de un clip y en el examen, y tu voz del examen para transcribirla y calificarla) y Google (inicio de sesión con Google). Sus servidores pueden estar fuera de Colombia, lo que implica una transmisión internacional de datos a países con medidas de protección adecuadas o bajo las garantías contractuales de esos proveedores.',
        'Nova es una inteligencia artificial y puede equivocarse. Cuando le escribes, enviamos a Cloudflare tu mensaje y los últimos de esa conversación, sin tu nombre ni tu correo. Cloudflare los procesa en Estados Unidos u otros países, no los usa para entrenar modelos y no los guarda después de responder; conserva solo datos técnicos del servicio. No escribas datos personales ni sensibles en la conversación.',
        'Cuando pides corregir un resumen, enviamos a Cloudflare solo ese texto, sin tu nombre ni tu correo, con las mismas condiciones. No escribas en él datos personales ni sensibles.',
        'YouTube no trata datos por cuenta nuestra: cuando abres un video, Google decide qué datos recoge y para qué, según su Política de Privacidad (https://policies.google.com/privacy).',
        `La conversación con Nova, la corrección de resúmenes y la calificación de los textos del examen usan un modelo Llama, de Meta, que funciona en los servidores de Cloudflare. ${MODELO}.`,
      ],
    },
    {
      heading: '6. Cuánto tiempo los guardamos',
      paragraphs: [
        'Mientras tengas tu cuenta. Puedes borrarla cuando quieras desde Perfil → Borrar cuenta: se eliminan tu cuenta, tu perfil, tu progreso, tus exámenes y tu participación en las ligas; si quedaba una grabación tuya sin calificar, se borra en las horas siguientes. La voz del examen se guarda solo hasta calificarla, máximo 48 horas; la transcripción y la nota se conservan mientras tengas tu cuenta. La conversación con Nova y los resúmenes no se guardan; la constancia de tus autorizaciones se borra con tu cuenta. Algunos registros técnicos se borran solos: los mensajes en tiempo real a los 7 días y los eventos rechazados a los 30 días.',
      ],
    },
    {
      heading: '7. Tus derechos',
      paragraphs: [
        'Como titular puedes: conocer, actualizar y rectificar tus datos; pedir prueba de la autorización que diste; saber qué uso les hemos dado; revocar la autorización o pedir que se supriman, cuando no exista un deber legal de conservarlos; acceder gratis a tus datos; y presentar quejas ante la Superintendencia de Industria y Comercio después de haber hecho tu consulta o reclamo ante nosotros.',
      ],
    },
    {
      heading: '8. Cómo ejercerlos',
      paragraphs: [
        `Para consultas o reclamos ${contacto}, indicando tu nombre, el correo de tu cuenta y lo que pides. Las consultas se responden en un máximo de 10 días hábiles y los reclamos en un máximo de 15 días hábiles, prorrogables según la ley. Para borrar tu cuenta no necesitas escribirnos: puedes hacerlo desde Perfil.`,
      ],
    },
    {
      heading: '9. Niñas, niños y adolescentes',
      paragraphs: [
        'Si eres menor de 18 años, crea una cuenta solo con la autorización de tu madre, padre o representante legal. Respetamos el interés superior de los menores y solo tratamos los datos necesarios para la app. Para hablar con Nova o corregir un resumen con inteligencia artificial pedimos confirmar que tienes 18 años o más, o que cuentas con esa autorización.',
      ],
    },
    {
      heading: '10. Seguridad',
      paragraphs: [
        'Las conexiones van cifradas, las contraseñas se guardan cifradas y cada cuenta solo puede leer y modificar sus propios datos. Ningún sistema es infalible: si detectamos un incidente que afecte tus datos, te lo informaremos y lo reportaremos según la ley.',
      ],
    },
    {
      heading: '11. Cambios y vigencia',
      paragraphs: [
        'Esta política rige desde su publicación. Si la cambiamos de forma importante, lo avisaremos en la app antes de aplicar el cambio. La fecha de la última actualización aparece al final.',
      ],
    },
  ],
};

export const termsOfService: LegalDocument = {
  title: 'Condiciones de uso',
  intro:
    'Estas condiciones regulan el uso de LinguaPop, una app gratuita para aprender inglés. Al usarla o crear una cuenta, las aceptas.',
  sections: [
    {
      heading: '1. El servicio',
      paragraphs: [
        'LinguaPop ofrece lecciones, práctica, ligas y otras funciones para aprender inglés. Es gratuita y no cobra dinero. Las gemas, las vidas y el plan PRO son elementos virtuales de la app: no tienen valor monetario, no se compran con dinero y no se pueden cambiar por dinero.',
        'Podemos mejorar, cambiar o suspender funciones, y el contenido de los cursos puede actualizarse. Hacemos lo posible por que la app esté disponible, pero no garantizamos que funcione siempre sin interrupciones ni errores.',
      ],
    },
    {
      heading: '2. Tu cuenta',
      paragraphs: [
        'Puedes usar la app sin cuenta. Si creas una, eres responsable de mantener segura tu contraseña y de lo que se haga con tu cuenta. Si eres menor de 18 años, necesitas la autorización de tu madre, padre o representante legal.',
        'Puedes borrar tu cuenta cuando quieras desde Perfil. Podemos suspender o cerrar una cuenta que incumpla estas condiciones.',
      ],
    },
    {
      heading: '3. Uso aceptable',
      paragraphs: [
        'No está permitido: usar nombres ofensivos o que suplanten a otra persona; manipular el progreso, las ligas o los puntos con programas automáticos o de cualquier otra forma; intentar acceder a datos de otras personas o a partes del sistema que no te corresponden; ni usar la app para algo ilegal o que perjudique a otros.',
      ],
    },
    {
      heading: '4. Contenido',
      paragraphs: [
        'Las lecciones, textos, audios, ilustraciones y personajes de LinguaPop son del proyecto o se usan con permiso. Puedes usarlos para aprender, pero no copiarlos ni distribuirlos con otros fines sin autorización.',
        'Los videos de YouTube son de quienes los publican y se ven con el reproductor oficial. Al verlos aceptas las Condiciones del Servicio de YouTube (https://www.youtube.com/t/terms). Verlos es gratis, no da puntos ni premios, y un video puede dejar de estar disponible.',
      ],
    },
    {
      heading: '5. Responsabilidad',
      paragraphs: [
        'La app se ofrece tal como está, con fines educativos. En la medida que lo permita la ley, no respondemos por daños derivados de interrupciones, errores, pérdida de progreso guardado solo en tu dispositivo o del uso que hagas de lo aprendido. Nada de esto limita los derechos que te reconoce la ley colombiana.',
      ],
    },
    {
      heading: '6. Datos personales',
      paragraphs: [
        'El tratamiento de tus datos se rige por la Política de privacidad y tratamiento de datos, que forma parte de estas condiciones.',
      ],
    },
    {
      heading: '7. Cambios, ley y contacto',
      paragraphs: [
        'Si cambiamos estas condiciones de forma importante, lo avisaremos en la app. Se rigen por las leyes de la República de Colombia.',
        `Para dudas o reclamos, ${contacto}.`,
      ],
    },
  ],
};
