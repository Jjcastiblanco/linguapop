// Medición del resumen de un clip con el modelo real, puerta de entrada a staging: 8 resúmenes correctos (ninguna marca)
// y 12 con un error plantado (al menos 10 detectados).
//
//   pnpm resumen:medir [--salida <ruta.md>]
//
// Usa las mismas instrucciones, lectura y modelo que la función `resumen`, pero llama al proveedor directo, sin contar en
// `ai_usage`: gasta unas 1.800 neuronas del cupo del día. Necesita CF_ACCOUNT_ID y CF_API_TOKEN; NOVA_MODEL es opcional.
// El resultado queda fuera del repositorio (~/linguapop-banco/medicion-resumenes.md).
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { neuronsFor, providerFromEnv } from '../supabase/functions/_shared/ia.ts';
import { SUMMARY_CONSENT_VERSION, handleSummary } from '../supabase/functions/resumen/core.ts';
import { leerOpcion } from './lib/publicar.mjs';

export const MIN_DETECTADOS = 10;

/** `error` es el trozo plantado, tal como está escrito; sin él, el resumen es correcto. */
export const RESUMENES = [
  {
    level: 'A1',
    text: 'Mark is the new neighbor. He says good morning to Anna. They are happy to meet.',
  },
  {
    level: 'A1',
    text: 'Tom has two sisters and one brother. His mother is a nurse and she works in a hospital.',
  },
  {
    level: 'A2',
    text: 'yesterday Lucy went to the market, she bought some apples and then she cooked dinner for her friends',
  },
  {
    level: 'A2',
    text: "Sam doesn't like coffee, so he orders tea. The waiter brings it quickly and Sam says thank you.",
  },
  {
    level: 'B1',
    text: "Julia has lived in London for three years. She misses her family, but she's going to visit them next summer.",
  },
  {
    level: 'B1',
    text: 'The man lost his passport at the airport. A police officer helped him, and they found it under a seat.',
  },
  {
    level: 'B2',
    text: 'If they had left earlier, they would have caught the train. In the end, they decided to share a taxi, which was more fun.',
  },
  {
    level: 'C1',
    text: 'What strikes me is how calmly she handles the interview, even though the questions become increasingly personal.',
  },
  {
    level: 'A1',
    error: 'She have',
    text: 'Anna is a teacher. She have two cats and a small house near the school.',
  },
  {
    level: 'A1',
    error: 'has 20 years',
    text: 'The boy is Peter. He has 20 years and he lives in London with his friend.',
  },
  {
    level: 'A1',
    error: 'contry',
    text: 'Mark is from a small contry. He is the new neighbor and he likes music.',
  },
  {
    level: 'A2',
    error: 'go',
    text: 'Last weekend they go to the beach and it was very cold, so they came home early.',
  },
  {
    level: 'A2',
    error: 'more big',
    text: 'Lucy wants a new house because she needs one that is more big than her apartment.',
  },
  {
    level: 'A2',
    error: 'buyed',
    text: 'Sam was hungry, so he buyed a sandwich and he ate it in the park.',
  },
  {
    level: 'B1',
    error: 'since five years',
    text: 'Julia works in this company since five years and now she wants to change her job.',
  },
  {
    level: 'B1',
    error: 'depends of',
    text: 'They want to travel in June, but it depends of the money that they can save.',
  },
  {
    level: 'B1',
    error: 'assisted to',
    text: 'The student assisted to a class about history and he met a girl from Canada there.',
  },
  {
    level: 'B2',
    error: 'would have known',
    text: 'If she would have known the truth, she would not have signed the contract with that company.',
  },
  {
    level: 'B2',
    error: 'suggested me to take',
    text: 'The doctor suggested me to take a break, so the main character of the story finally went on holiday.',
  },
  {
    level: 'C1',
    error: 'made a research',
    text: 'The journalist made a research about the river, and her findings eventually forced the company to close.',
  },
];

export async function medirUno({ level, text }, provider) {
  let neuronas = 0;
  const { status, body } = await handleSummary(
    { text, language: 'es' },
    {
      getUser: async () => ({ id: 'medicion' }),
      getConsent: async () => SUMMARY_CONSENT_VERSION,
      getLevel: async () => level,
      hold: async () => ({ ok: true, holdId: 'medicion' }),
      settle: async (_usuario, _aparte, uso) => void (neuronas = neuronsFor(uso)),
      provider,
    },
  );
  return { status, marcas: body.mistakes ?? [], danger: body.danger === true, neuronas };
}

/** ¿Alguna marca toca el error plantado? */
export const detectado = ({ text, error }, marcas) => {
  const inicio = text.indexOf(error);
  return marcas.some((m) => m.start < inicio + error.length && inicio < m.start + m.wrong.length);
};

export function evaluar(resultados) {
  const correctos = resultados.filter((r) => !r.resumen.error);
  const conError = resultados.filter((r) => r.resumen.error);
  const marcados = correctos.filter((r) => r.marcas.length > 0).length;
  const detectados = conError.filter((r) => detectado(r.resumen, r.marcas)).length;
  const fallas = resultados.filter((r) => r.status !== 200 || r.danger).length;
  const neuronas = resultados.reduce((n, r) => n + r.neuronas, 0);
  const pasa = fallas === 0 && marcados === 0 && detectados >= MIN_DETECTADOS;
  return { marcados, detectados, fallas, neuronas, pasa };
}

export function informe(resultados) {
  const e = evaluar(resultados);
  return [
    `Resultado: ${e.pasa ? 'PASA' : 'NO PASA'}. Correctos marcados: ${e.marcados} de 8. Errores detectados: ${e.detectados} de 12. Fallas: ${e.fallas}. Neuronas: ${e.neuronas}.`,
    ...resultados.map(({ resumen, status, marcas, danger }, i) =>
      [
        `## ${i + 1}. ${resumen.level} · ${resumen.error ? `error: «${resumen.error}»` : 'correcto'}`,
        resumen.text,
        ...(status !== 200 ? [`- Falla ${status}`] : []),
        ...(danger ? ['- Marcado como peligro'] : []),
        ...marcas.map((m) => `- «${m.wrong}» por «${m.correct}». Pista: ${m.hint ?? '(general)'}`),
      ].join('\n'),
    ),
  ].join('\n\n');
}

async function main() {
  const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const salida = path.resolve(
    leerOpcion(process.argv.slice(2), 'salida') ??
      path.join(homedir(), 'linguapop-banco', 'medicion-resumenes.md'),
  );
  if (!path.relative(raiz, salida).startsWith('..')) {
    throw new Error('El resultado debe quedar fuera del repositorio.');
  }
  const provider = providerFromEnv((n) => process.env[n], 'NOVA_MODEL');
  if (!provider) throw new Error('Faltan CF_ACCOUNT_ID y CF_API_TOKEN.');
  await mkdir(path.dirname(salida), { recursive: true, mode: 0o700 });
  const resultados = [];
  // De a cinco, para no chocar con el límite de peticiones; si una tanda entera falla, no sigue gastando.
  for (let i = 0; i < RESUMENES.length; i += 5) {
    const tanda = await Promise.all(
      RESUMENES.slice(i, i + 5).map(async (resumen) => ({
        resumen,
        ...(await medirUno(resumen, provider)),
      })),
    );
    resultados.push(...tanda);
    if (tanda.every((r) => r.status !== 200)) throw new Error('La IA no responde: ¿hay cupo hoy?');
  }
  await writeFile(salida, `# Medición del resumen\n\n${informe(resultados)}\n`);
  const e = evaluar(resultados);
  console.log(informe(resultados).split('\n')[0]);
  console.log(`Guardado en ${salida}`);
  if (!e.pasa) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
