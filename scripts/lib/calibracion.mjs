// Calibración de la escritura y del habla del examen (épica examen de nivel, historias 5 y 6; AD-43). Todo lo que toca
// la red o el disco entra por parámetros, así se prueba sin base de datos. La IA la llama la función `examen` (operación
// `calibrar`, solo publicadores): aquí no hay claves de Cloudflare. Las respuestas de referencia y las tareas son
// del banco real: viven en `~/linguapop-banco/`, nunca en el repositorio.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const NIVELES = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
/** Habilidades con IA que se calibran, con su nombre en el formulario. En habla, los textos son transcripciones. */
const NOMBRES = { write: 'escritura', speak: 'habla' };
export const HABILIDADES = Object.keys(NOMBRES);
export const TOTAL = 10;
const MARCAS = /^[sn] [tan] [sn] [sn] [smn]$/;

/** La lista de chequeo en español (decisión de Jhon, spike 2.1): letra, pregunta y opciones. */
export const PREGUNTAS = [
  [
    'A',
    '¿Habla del tema pedido?',
    [
      ['s', 'Sí'],
      ['n', 'No'],
    ],
  ],
  [
    'B',
    '¿Da los datos pedidos?',
    [
      ['t', 'Todos'],
      ['a', 'Algunos'],
      ['n', 'Ninguno'],
    ],
  ],
  [
    'C',
    '¿Hay palabras en español?',
    [
      ['s', 'Sí'],
      ['n', 'No'],
    ],
  ],
  [
    'D',
    '¿Son frases completas (no palabras sueltas)?',
    [
      ['s', 'Sí'],
      ['n', 'No'],
    ],
  ],
  [
    'E',
    '¿Se entiende todo sin esfuerzo?',
    [
      ['s', 'Sí'],
      ['m', 'A medias'],
      ['n', 'No'],
    ],
  ],
];

/** ¿Son 5 marcas válidas de la lista de chequeo («s t n s s»)? */
export const marcasValidas = (marcas) => typeof marcas === 'string' && MARCAS.test(marcas);

/** El archivo de una calibración: `~/linguapop-banco/calibracion-<nivel>-<habilidad>.json`. */
export function rutaCalibracion(nivel, habilidad, home = os.homedir()) {
  return path.join(home, 'linguapop-banco', `calibracion-${nivel}-${habilidad}.json`);
}

export function validarNivelHabilidad(nivel, habilidad) {
  if (!NIVELES.includes(nivel)) throw new Error(`Nivel no válido: ${nivel ?? '(falta --nivel)'}.`);
  if (!HABILIDADES.includes(habilidad)) {
    throw new Error(
      `Habilidad no válida: ${habilidad ?? '(falta --habilidad)'}; usa write o speak.`,
    );
  }
}

/** Lee el archivo de una calibración (o null si no existe). */
export function leerCalibracion(ruta) {
  if (!fs.existsSync(ruta)) return null;
  let datos;
  try {
    datos = JSON.parse(fs.readFileSync(ruta, 'utf8'));
  } catch (error) {
    throw new Error(`No se pudo leer ${ruta}: ${error instanceof Error ? error.message : error}`);
  }
  if (!datos || !Array.isArray(datos.respuestas)) {
    throw new Error(
      `${ruta} no es un archivo de calibración ({ nivel, habilidad, respuestas: [...] }).`,
    );
  }
  return datos;
}

/** Guarda el archivo de una calibración (solo para quien lo creó). */
export function guardarCalibracion(ruta, datos) {
  fs.mkdirSync(path.dirname(ruta), { recursive: true, mode: 0o700 });
  fs.writeFileSync(ruta, `${JSON.stringify(datos, null, 2)}\n`, { mode: 0o600 });
}

/**
 * Pide a la función las 10 respuestas de referencia, una por petición, y las guarda en `ruta` al recibir cada una.
 * Si el archivo ya tiene algunas, pide solo las que faltan (retoma).
 */
export async function proponer({ api, nivel, habilidad, ruta, log = () => {} }) {
  validarNivelHabilidad(nivel, habilidad);
  const previo = leerCalibracion(ruta);
  if (previo && (previo.nivel !== nivel || previo.habilidad !== habilidad)) {
    throw new Error(
      `${ruta} es de ${previo.nivel} ${previo.habilidad}, no de ${nivel} ${habilidad}.`,
    );
  }
  const datos = previo ?? { nivel, habilidad, respuestas: [] };
  for (let indice = 1; indice <= TOTAL; indice++) {
    if (datos.respuestas.some((r) => r.indice === indice && typeof r.texto === 'string')) continue;
    const r = await api.invoke('examen', {
      op: 'calibrar',
      paso: 'proponer',
      nivel,
      habilidad,
      indice,
    });
    datos.respuestas = datos.respuestas.filter((x) => x.indice !== indice);
    datos.respuestas.push({
      indice,
      tarea_id: r.tarea_id,
      tarea: r.tarea,
      pedido: r.pedido,
      texto: r.texto,
      marcas: null,
    });
    datos.respuestas.sort((a, b) => a.indice - b.indice);
    guardarCalibracion(ruta, datos);
    log(`  ${indice}/${TOTAL}`);
  }
  return datos;
}

const escapar = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** El formulario de la lista de chequeo: una tarjeta por respuesta con sus 5 preguntas. */
export function formularioHtml(datos, token) {
  const tarjetas = datos.respuestas
    .map((r) => {
      const actual = marcasValidas(r.marcas) ? r.marcas.split(' ') : [];
      const preguntas = PREGUNTAS.map(([letra, texto, opciones], k) => {
        const radios = opciones
          .map(
            ([valor, etiqueta]) =>
              `<label><input type="radio" name="r${r.indice}-${letra}" value="${valor}"${actual[k] === valor ? ' checked' : ''}> ${etiqueta}</label>`,
          )
          .join('');
        return `<div class="q"><b>${letra}. ${texto}</b>${radios}</div>`;
      }).join('');
      return `<div class="c"><b>Respuesta ${r.indice}</b><div class="t">Tarea: ${escapar(r.tarea)}</div><div class="tx">${escapar(r.texto)}</div>${preguntas}</div>`;
    })
    .join('');
  return `<!DOCTYPE html><html lang="es"><meta charset="utf-8"><title>Calibración ${escapar(datos.nivel)}</title>
<style>body{font-family:system-ui;max-width:820px;margin:2rem auto;padding:0 1rem}.c{border:1px solid #ccc;border-radius:10px;padding:1rem;margin:1rem 0}.t{color:#555}.tx{background:#f5f5f5;padding:.6rem;border-radius:6px;margin:.5rem 0;white-space:pre-wrap}.q{margin:.35rem 0}.q b{display:inline-block;width:23rem}label{margin-right:1rem}button{font-size:1.1rem;padding:.6rem 1.4rem}#st{margin-left:1rem}</style>
<h1>Lista de chequeo · ${escapar(datos.nivel)} ${escapar(NOMBRES[datos.habilidad])}</h1>
<p>${datos.habilidad === 'speak' ? 'Cada texto es la transcripción de lo que dijo una persona: no mires la ortografía ni la puntuación. ' : ''}Para cada respuesta marca las 5 preguntas. No hace falta saber gramática. Al final pulsa <b>Guardar</b>.</p>
<form id="f">${tarjetas}</form>
<p><button id="g" type="button">Guardar</button><span id="st"></span></p>
<script>
const indices = ${JSON.stringify(datos.respuestas.map((r) => r.indice))};
const letras = ${JSON.stringify(PREGUNTAS.map(([l]) => l))};
document.getElementById('g').onclick = async () => {
  const f = document.getElementById('f'), out = {}, falta = [];
  for (const i of indices) {
    out[i] = letras.map((l) => { const r = f.querySelector('input[name="r' + i + '-' + l + '"]:checked'); if (!r) falta.push(i + ' ' + l); return r ? r.value : ''; }).join(' ');
  }
  const st = document.getElementById('st');
  if (falta.length) { st.textContent = 'Falta: ' + falta.slice(0, 6).join(', ') + (falta.length > 6 ? '…' : ''); return; }
  const r = await fetch('/marcas/${token}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(out) });
  st.textContent = r.ok ? 'Guardado. Ya puedes cerrar esta pestaña.' : 'No se pudo guardar.';
};
</script>`;
}

/** Aplica las marcas recibidas (`{ "1": "s t n s s", … }`) si son las 10 y válidas; devuelve los datos nuevos. */
export function aplicarMarcas(datos, marcas) {
  if (!marcas || typeof marcas !== 'object') throw new Error('marcas inválidas');
  const respuestas = datos.respuestas.map((r) => {
    const m = marcas[String(r.indice)];
    if (!marcasValidas(m)) throw new Error(`faltan las marcas de la respuesta ${r.indice}`);
    return { ...r, marcas: m };
  });
  return { ...datos, respuestas };
}

/**
 * Sirve el formulario en 127.0.0.1 (puerto libre) hasta que se guarden las marcas. Solo acepta el guardado con
 * el token de la dirección. Devuelve { url, guardado: Promise<datos>, cerrar }.
 */
export async function servirFormulario({ ruta, puerto = 0 }) {
  const token = crypto.randomBytes(16).toString('hex');
  let listo;
  const guardado = new Promise((resolve) => {
    listo = resolve;
  });
  const servidor = http.createServer((req, res) => {
    const datos = leerCalibracion(ruta);
    if (req.method === 'GET' && req.url === `/${token}`) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(formularioHtml(datos, token));
      return;
    }
    if (req.method === 'POST' && req.url === `/marcas/${token}`) {
      let cuerpo = '';
      req.on('data', (c) => {
        cuerpo += c;
        if (cuerpo.length > 100_000) req.destroy();
      });
      req.on('end', () => {
        try {
          const nuevos = aplicarMarcas(datos, JSON.parse(cuerpo));
          guardarCalibracion(ruta, nuevos);
          res.writeHead(204).end();
          listo(nuevos);
        } catch (error) {
          res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
          res.end(error instanceof Error ? error.message : 'error');
        }
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => servidor.listen(puerto, '127.0.0.1', resolve));
  const { port } = servidor.address();
  return {
    url: `http://127.0.0.1:${port}/${token}`,
    guardado,
    cerrar: () => new Promise((resolve) => servidor.close(resolve)),
  };
}

/**
 * Envía las 10 respuestas con sus marcas a la función, una por petición (guarda el progreso en el archivo: si se
 * corta, retoma la misma corrida), y cierra la corrida. Una corrida ya cerrada empieza otra nueva. Devuelve lo que
 * responde `cerrar`: { aciertos, total, calibrado, vigente, modelo, version }.
 */
export async function calificar({
  api,
  ruta,
  log = () => {},
  nuevaCorrida = () => crypto.randomUUID(),
}) {
  const datos = leerCalibracion(ruta);
  if (!datos)
    throw new Error(`No existe ${ruta}: corre primero \`pnpm examen:calibrar proponer\`.`);
  validarNivelHabilidad(datos.nivel, datos.habilidad);
  const faltan = [];
  for (let indice = 1; indice <= TOTAL; indice++) {
    const r = datos.respuestas.find((x) => x.indice === indice);
    if (!r || typeof r.texto !== 'string' || !marcasValidas(r.marcas)) faltan.push(indice);
  }
  if (faltan.length > 0) {
    throw new Error(
      `Faltan respuestas o marcas: ${faltan.join(', ')}. Corre \`pnpm examen:calibrar proponer\`.`,
    );
  }
  if (!datos.corrida || datos.cerrada) {
    datos.corrida = nuevaCorrida();
    datos.cerrada = false;
    for (const r of datos.respuestas) delete r.resultado;
    guardarCalibracion(ruta, datos);
  }
  for (const r of datos.respuestas) {
    if (r.resultado) continue;
    const res = await api.invoke('examen', {
      op: 'calibrar',
      paso: 'calificar',
      corrida: datos.corrida,
      nivel: datos.nivel,
      habilidad: datos.habilidad,
      indice: r.indice,
      tarea_id: r.tarea_id,
      texto: r.texto,
      marcas: r.marcas,
    });
    r.resultado = { referencia: res.referencia, nota_ia: res.nota_ia, en_banda: res.en_banda };
    guardarCalibracion(ruta, datos);
    log(
      `  ${r.indice}/${TOTAL}: lista ${res.referencia} · IA ${res.nota_ia} · ${res.en_banda ? 'en banda' : 'FUERA'}`,
    );
  }
  const cierre = await api.invoke('examen', {
    op: 'calibrar',
    paso: 'cerrar',
    corrida: datos.corrida,
    habilidad: datos.habilidad,
  });
  datos.cerrada = true;
  datos.cierre = cierre;
  guardarCalibracion(ruta, datos);
  return cierre;
}
