import type { LocalStore } from '@linguapop/domain';

/** Borradores de los resúmenes por clip, solo en este dispositivo. */
export const SUMMARY_DRAFTS_KEY = 'linguapop:resumenes:v1';

async function readAll(store: LocalStore): Promise<Record<string, string>> {
  try {
    const value: unknown = JSON.parse((await store.get(SUMMARY_DRAFTS_KEY)) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  } catch {
    return {}; // algo ilegible es como no tener borradores
  }
}

/** Los cambios van en fila: dos teclas seguidas no se pisan. */
let queue: Promise<unknown> = Promise.resolve();

export const readSummaryDraft = async (store: LocalStore, clipId: string): Promise<string> => {
  await queue;
  return (await readAll(store))[clipId] ?? '';
};

/** Guarda el borrador de un clip; vacío, lo quita. */
export function saveSummaryDraft(store: LocalStore, clipId: string, text: string): Promise<void> {
  const next = queue.then(async () => {
    const { [clipId]: _anterior, ...rest } = await readAll(store);
    const drafts = text ? { ...rest, [clipId]: text } : rest;
    if (Object.keys(drafts).length === 0) await store.remove(SUMMARY_DRAFTS_KEY);
    else await store.set(SUMMARY_DRAFTS_KEY, JSON.stringify(drafts));
  });
  queue = next.catch(() => undefined);
  return next;
}

/** Quita todos: son de la cuenta y no de quien use el dispositivo después. */
export function clearSummaryDrafts(store: LocalStore): Promise<void> {
  const next = queue.then(() => store.remove(SUMMARY_DRAFTS_KEY));
  queue = next.catch(() => undefined);
  return next;
}
