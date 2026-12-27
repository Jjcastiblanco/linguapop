import { describe, expect, it } from 'vitest';
import type { Account, Auth, PendingEvent, ProgressEvent, ProgressRemote } from '@linguapop/domain';
import { createComposition } from '../composition';
import { createServices } from '../composition/context';
import { memoria, nuevoId, relojFalso } from '../test/helpers';
import { deleteAccount, eraseProgress, pendingXp, signOut, syncProgress } from './progress-sync';

const leccion = (n = 10): PendingEvent => ({
  type: 'session_completed@1',
  payload: {
    mode: 'lesson',
    unitId: 'u-saludos',
    lessonId: 'u-saludos-l1',
    correct: n,
    wrong: 0,
    answered: n,
    durationSec: 60,
    outOfHearts: false,
  },
});

/** El servidor: guarda los eventos de cada cuenta, ignora ids repetidos y puede rechazar o caerse. */
function servidorFalso() {
  const porCuenta = new Map<string, Map<string, ProgressEvent>>();
  const estado = {
    enLinea: true,
    rechazar: new Set<string>(),
    /** Ids que el servidor guardó como rechazados (fuera de tope). */
    rechazadosEnServidor: new Set<string>(),
    envios: 0,
    /** Los cursores con que se pidió cada pasada, en orden. */
    pedidos: [] as Array<string | null>,
    /** Contador de recepción del servidor: hace de `received_at`. */
    recibidos: 0,
    /** Hora del servidor al borrar el progreso de una cuenta (la de los relojes de prueba al empezar). */
    horaServidor: Date.UTC(2026, 9, 27, 12, 0, 0),
    /** Momento en que cada cuenta borró su progreso: lo ocurrido hasta entonces se rechaza (PT409). */
    reinicio: new Map<string, number>(),
    /** Si no es nulo, `erase` falla así sin borrar nada. */
    fallarBorrado: null as null | 'error',
    /** Cuántas veces se borró el progreso de una cuenta en el servidor. */
    borrados: 0,
    /** Si es verdadero, `erase` borra en el servidor pero la respuesta se pierde (falla por la red). */
    perderRespuesta: false,
    /** Se llama en `pull` con la respuesta ya armada y antes de entregarla (una pasada en vuelo). */
    antesDeResponder: null as null | (() => Promise<void>),
    /** Se llama en `pull` entre la lectura de los eventos y la de la marca del reinicio. */
    entreLecturas: null as null | (() => Promise<void>),
  };
  const recepcion = new Map<string, number>();
  const eventos = (id: string) => porCuenta.get(id) ?? porCuenta.set(id, new Map()).get(id)!;
  const remoto = (cuenta: () => Account | null): ProgressRemote => ({
    available: () => true,
    async push(lote) {
      if (!estado.enLinea) throw new Error('sin red');
      estado.envios += lote.length;
      const out = { accepted: [] as string[], rejected: [] as string[] };
      for (const e of lote) {
        const mios = eventos(cuenta()!.id);
        const reinicio = estado.reinicio.get(cuenta()!.id);
        if (estado.rechazar.has(e.id)) out.rejected.push(e.id);
        else if (!mios.has(e.id) && reinicio !== undefined && Date.parse(e.occurredAt) <= reinicio)
          out.rejected.push(e.id);
        else {
          if (!mios.has(e.id)) {
            mios.set(e.id, e);
            recepcion.set(e.id, ++estado.recibidos);
          }
          out.accepted.push(e.id);
        }
      }
      return out;
    },
    async pull(since) {
      if (!estado.enLinea) throw new Error('sin red');
      estado.pedidos.push(since);
      const desde = since === null ? 0 : Number(since);
      const nuevos = [...eventos(cuenta()!.id).values()].filter(
        (e) => recepcion.get(e.id)! > desde,
      );
      // Como el adaptador: la marca se lee después de los eventos.
      const entreLecturas = estado.entreLecturas;
      estado.entreLecturas = null;
      if (entreLecturas) await entreLecturas();
      const reinicio = estado.reinicio.get(cuenta()!.id);
      const respuesta = {
        events: nuevos,
        rejected: [...estado.rechazadosEnServidor],
        cursor: String(Math.max(desde, ...nuevos.map((e) => recepcion.get(e.id)!))),
        resetAt: reinicio === undefined ? null : new Date(reinicio).toISOString(),
      };
      const gancho = estado.antesDeResponder;
      estado.antesDeResponder = null;
      if (gancho) await gancho();
      return respuesta;
    },
    async erase() {
      if (!estado.enLinea) return { kind: 'failed', reason: 'network' };
      if (estado.fallarBorrado) return { kind: 'failed', reason: estado.fallarBorrado };
      estado.borrados++;
      eventos(cuenta()!.id).clear();
      estado.reinicio.set(cuenta()!.id, estado.horaServidor);
      if (estado.perderRespuesta) return { kind: 'failed', reason: 'network' };
      return { kind: 'ok' };
    },
  });
  return { estado, eventos, remoto, recepcion };
}

function authFalso(inicial: Account | null = null) {
  let actual = inicial;
  const oyentes = new Set<() => void>();
  const auth: Auth = {
    available: () => true,
    account: () => actual,
    subscribe: (l) => (oyentes.add(l), () => void oyentes.delete(l)),
    signUp: async () => ({ kind: 'failed', reason: 'error' }),
    signIn: async () => ({ kind: 'failed', reason: 'error' }),
    signOut: async () => void (actual = null),
    googleAvailable: () => false,
    signInWithGoogle: async () => ({ kind: 'failed', reason: 'error' }),
    deleteAccount: async () => {
      actual = null;
      return { kind: 'ok' };
    },
  };
  return { auth, entrar: (a: Account | null) => (actual = a) };
}

const ana: Account = { id: 'ana', email: 'ana@prueba.test' };
const beto: Account = { id: 'beto', email: 'beto@prueba.test' };

/** Un dispositivo: su propio almacenamiento local y su sesión, hablando con el mismo servidor. */
async function dispositivo(
  servidor: ReturnType<typeof servidorFalso>,
  cuenta: Account | null = ana,
  m = memoria(),
) {
  const sesion = authFalso(cuenta);
  const reloj = relojFalso();
  const services = createServices(
    createComposition({
      storage: m.storage,
      timeZone: 'UTC',
      newId: nuevoId,
      clock: reloj,
      auth: sesion.auth,
      progressRemote: servidor.remoto(sesion.auth.account),
    }),
  );
  await services.progress.getState().load();
  const sync = () => syncProgress(services.composition, services.progress);
  return { ...services, ...sesion, sync, m, reloj };
}

/** Un evento válido de cada clase, con el `xp` que se le diga (puede ser inválido a propósito). */
const conXp = (
  xp: unknown,
  clase: 'session' | 'call' | 'chest' | 'purchase' = 'session',
): PendingEvent =>
  ({
    session: { type: 'session_completed@1', payload: { ...leccion().payload, xp } },
    call: {
      type: 'call_completed@1',
      payload: {
        topicId: 'saludos',
        durationSec: 30,
        completed: true,
        firstTry: 1,
        later: 0,
        gaveUp: 0,
        weakWords: [],
        aiExchanges: 0,
        xp,
      },
    },
    chest: { type: 'chest_opened@1', payload: { unitId: 'u-saludos', gems: 5, xp } },
    purchase: { type: 'purchase@1', payload: { item: 'hearts', costGems: 10, xp } },
  })[clase] as PendingEvent;

const heredado = JSON.stringify({
  name: 'Lucía',
  xp: 340,
  gems: 120,
  done: { 0: 3, 1: 1 },
  streak: 4,
  best: 4,
  lastDay: '2026-10-27',
  stats: { lessons: 5, correct: 40, total: 50 },
});

describe('sincronizar el progreso', () => {
  it('dos dispositivos con la misma cuenta ven el mismo progreso', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    const b = await dispositivo(s);
    await a.progress.getState().record([leccion()]);
    expect(await a.sync()).toBe('synced');
    expect(await b.sync()).toBe('synced');
    expect(b.progress.getState().progress.xp).toBe(a.progress.getState().progress.xp);
    expect(b.progress.getState().progress.xp).toBeGreaterThan(0);
  });

  it('reenviar el mismo evento no duplica el XP', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    await a.progress.getState().record([leccion()]);
    await a.sync();
    const xp = a.progress.getState().progress.xp;
    // Se pierde la marca de enviados (por ejemplo, datos del navegador a medias) y se reenvía todo.
    a.m.data.delete('linguapop:synced-ids:v1');
    await a.sync();
    await a.sync();
    expect(a.progress.getState().progress.xp).toBe(xp);
    expect(s.eventos('ana').size).toBe(a.progress.getState().events.length);
  });

  describe('cursor del pull', () => {
    const CURSOR = 'linguapop:pull-cursor:v1';

    it('la primera pasada pide todo y las siguientes solo desde el cursor guardado', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      // Sin cursor al empezar; tras enviar, otra lectura corta ya con el cursor de la primera.
      expect(s.estado.pedidos[0]).toBeNull();
      expect(s.estado.pedidos).toHaveLength(2);
      const guardado = a.m.data.get(CURSOR);
      expect(guardado).toBeDefined();
      s.estado.pedidos.length = 0;
      await a.sync();
      expect(s.estado.pedidos).toEqual([guardado!.slice(guardado!.lastIndexOf('|') + 1)]);
    });

    it('un evento que otro dispositivo sube después llega con el cursor puesto', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      const b = await dispositivo(s);
      await a.progress.getState().record([leccion(10)]);
      await a.sync();
      await b.sync();
      expect(b.m.data.get(CURSOR)).toBeDefined();
      // B hace una lección más tarde en su reloj, pero el servidor la recibe después del cursor de A.
      await b.progress.getState().record([leccion(7)]);
      await b.sync();
      await a.sync();
      expect(a.progress.getState().progress.xp).toBe(b.progress.getState().progress.xp);
    });

    it('un dispositivo nuevo, sin cursor, reconstruye el mismo progreso', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion(10)]);
      await a.sync();
      await a.progress.getState().record([leccion(8)]);
      await a.sync();
      const nuevo = await dispositivo(s);
      await nuevo.sync();
      expect(nuevo.progress.getState().progress.xp).toBe(a.progress.getState().progress.xp);
    });

    it('sin progreso local el cursor no se usa: se pide todo', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      await a.composition.progressSink.clear();
      s.estado.pedidos.length = 0;
      await a.sync();
      expect(s.estado.pedidos[0]).toBeNull();
    });

    it('un cursor guardado con otros tipos de evento no se usa: se pide todo', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      a.m.data.set(CURSOR, 'tipos-viejos|5');
      s.estado.pedidos.length = 0;
      await a.sync();
      expect(s.estado.pedidos[0]).toBeNull();
    });

    it('si guardar lo traído falla a medias el cursor no avanza y la próxima pasada lo recupera', async () => {
      const s = servidorFalso();
      const b = await dispositivo(s);
      await b.progress.getState().record([leccion(10), leccion(8)]);
      await b.sync();
      const a = await dispositivo(s);
      const sink = a.composition.progressSink;
      const original = sink.append.bind(sink);
      let llamadas = 0;
      sink.append = async (e) => {
        if (++llamadas === 2) throw new Error('almacenamiento lleno');
        return original(e);
      };
      expect(await a.sync()).toBe('offline');
      expect(a.m.data.has(CURSOR)).toBe(false);
      sink.append = original;
      expect(await a.sync()).toBe('synced');
      expect(a.progress.getState().progress.xp).toBe(b.progress.getState().progress.xp);
    });

    it('si la pasada falla el cursor no avanza', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      const antes = a.m.data.get(CURSOR);
      s.estado.enLinea = false;
      expect(await a.sync()).toBe('offline');
      expect(a.m.data.get(CURSOR)).toBe(antes);
    });

    it('otra cuenta en el dispositivo empieza sin cursor', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      a.entrar(beto);
      s.estado.pedidos.length = 0;
      await a.sync();
      expect(s.estado.pedidos[0]).toBeNull();
    });

    it('cerrar sesión y borrar la cuenta borran el cursor', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      expect(await signOut(a.composition, a.progress)).toEqual({ kind: 'ok' });
      expect(a.m.data.has(CURSOR)).toBe(false);
      a.entrar(ana);
      await a.sync();
      expect(a.m.data.has(CURSOR)).toBe(true);
      await deleteAccount(a.composition, a.progress);
      expect(a.m.data.has(CURSOR)).toBe(false);
    });
  });

  it('lo hecho sin red se envía al volver y no se reenvía después', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    s.estado.enLinea = false;
    await a.progress.getState().record([leccion()]);
    expect(await a.sync()).toBe('offline');
    expect(s.eventos('ana').size).toBe(0);
    expect(a.progress.getState().progress.xp).toBeGreaterThan(0);
    s.estado.enLinea = true;
    expect(await a.sync()).toBe('synced');
    const enviados = s.estado.envios;
    await a.sync();
    expect(s.estado.envios).toBe(enviados);
    expect(s.eventos('ana').size).toBe(a.progress.getState().events.length);
  });

  it('un evento rechazado no cuenta, queda guardado y no se reintenta', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    await a.progress.getState().record([leccion()]);
    const malo = a.progress.getState().events.find((e) => e.type === 'session_completed@1')!;
    s.estado.rechazar.add(malo.id);
    await a.sync();
    expect(a.progress.getState().progress.xp).toBe(0);
    expect(a.progress.getState().events.some((e) => e.id === malo.id)).toBe(true);
    const enviados = s.estado.envios;
    await a.sync();
    expect(s.estado.envios).toBe(enviados);
    // Sigue sin contar tras recargar la app.
    const otra = await dispositivo(s, ana, a.m);
    expect(otra.progress.getState().progress.xp).toBe(0);
  });

  it('un evento que el servidor guardó como rechazado (fuera de tope) deja de contar al sincronizar', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    await a.progress.getState().record([leccion()]);
    const fuera = a.progress.getState().events.find((e) => e.type === 'session_completed@1')!;
    expect(a.progress.getState().progress.xp).toBeGreaterThan(0);
    await a.sync();
    expect(a.progress.getState().progress.xp).toBeGreaterThan(0);
    // El servidor lo aceptó al insertar y luego lo dejó `rejected`; la siguiente pasada lo trae.
    s.estado.rechazadosEnServidor.add(fuera.id);
    await a.sync();
    expect(a.progress.getState().progress.xp).toBe(0);
    expect(a.progress.getState().events.some((e) => e.id === fuera.id)).toBe(true);
    const otra = await dispositivo(s, ana, a.m);
    expect(otra.progress.getState().progress.xp).toBe(0);
  });

  it('el evento que el servidor rechaza al recibirlo deja de contar en la misma pasada', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    await a.progress.getState().record([leccion()]);
    const fuera = a.progress.getState().events.find((e) => e.type === 'session_completed@1')!;
    s.estado.rechazadosEnServidor.add(fuera.id);
    await a.sync();
    expect(a.progress.getState().progress.xp).toBe(0);
  });

  it('solo se anotan como rechazados los ids que el dispositivo tiene', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    await a.progress.getState().record([leccion()]);
    s.estado.rechazadosEnServidor.add('00000000-0000-4000-8000-0000000000ff');
    await a.sync();
    expect([...(await a.composition.progressSink.rejectedIds())]).toEqual([]);
  });

  it('el invitado que inicia sesión sube su progreso local a la cuenta', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s, null);
    await a.progress.getState().record([leccion()]);
    expect(await a.sync()).toBe('skipped');
    a.entrar(ana);
    await a.sync();
    const b = await dispositivo(s);
    await b.sync();
    expect(b.progress.getState().progress.xp).toBe(a.progress.getState().progress.xp);
  });

  it('con el paso cerrado (app vieja o sin saber la mínima) no trae ni envía nada', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    await a.progress.getState().record([leccion()]);
    const cerrado = { canSync: () => false, subscribe: () => () => undefined };
    expect(await syncProgress(a.composition, a.progress, cerrado)).toBe('skipped');
    expect(s.estado.envios).toBe(0);
    expect(s.estado.pedidos).toEqual([]);
    // Al cerrar sesión tampoco: avisa de lo pendiente en lugar de enviarlo.
    expect(await signOut(a.composition, a.progress, { gate: cerrado })).toEqual({
      kind: 'unsynced',
      pending: 1,
    });
    expect(s.estado.envios).toBe(0);
    const abierto = { canSync: () => true, subscribe: () => () => undefined };
    expect(await syncProgress(a.composition, a.progress, abierto)).toBe('synced');
    expect(s.estado.envios).toBe(1);
  });

  it('si la mínima sube a mitad de la pasada, no envía', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    await a.progress.getState().record([leccion()]);
    // Abierto al empezar; cerrado desde la segunda mirada (justo antes de enviar).
    let miradas = 0;
    const cambia = { canSync: () => miradas++ === 0, subscribe: () => () => undefined };
    expect(await syncProgress(a.composition, a.progress, cambia)).toBe('skipped');
    expect(miradas).toBe(2);
    expect(s.estado.envios).toBe(0);
  });

  it('sin sesión o sin servidor no hace nada', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s, null);
    expect(await a.sync()).toBe('skipped');
    expect(s.estado.envios).toBe(0);
  });

  it('otra cuenta en el mismo dispositivo no recibe el progreso ya enviado de la anterior', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    await a.progress.getState().record([leccion()]);
    await a.sync();
    a.entrar(beto);
    await a.sync();
    expect(a.progress.getState().progress.xp).toBe(0);
    expect(s.eventos('beto').size).toBe(0);
  });

  describe('otra pestaña cambia de cuenta a mitad de la pasada', () => {
    /** Ana ya subió una lección desde otro dispositivo; en este, dos pestañas suyas con el mismo almacenamiento. */
    async function dosPestañas() {
      const s = servidorFalso();
      const otro = await dispositivo(s);
      await otro.progress.getState().record([leccion()]);
      await otro.sync();
      const a = await dispositivo(s);
      const b = await dispositivo(s, ana, a.m);
      const cambiarABeto = async () => {
        expect(await signOut(b.composition, b.progress)).toEqual({ kind: 'ok' });
        b.entrar(beto);
        await b.sync();
      };
      return { s, a, b, cambiarABeto };
    }

    it('lo traído de la primera no queda en el dispositivo ni llega a la segunda', async () => {
      const { s, a, b, cambiarABeto } = await dosPestañas();
      const guardado = () => [...a.m.data].filter(([k]) => k.startsWith('linguapop:'));
      let antes: ReturnType<typeof guardado> = [];
      s.estado.antesDeResponder = async () => {
        await cambiarABeto();
        antes = guardado();
      };
      expect(await a.sync()).toBe('skipped');
      expect(guardado()).toEqual(antes);
      expect(a.progress.getState().progress.xp).toBe(0);
      a.entrar(beto);
      await a.sync();
      b.composition.progressSink.forget();
      await b.sync();
      expect(b.progress.getState().progress.xp).toBe(0);
      expect(s.eventos('beto').size).toBe(0);
    });

    it('si solo cerró la sesión, tampoco vuelve a escribir lo traído', async () => {
      const { s, a, b } = await dosPestañas();
      s.estado.antesDeResponder = async () => {
        expect(await signOut(b.composition, b.progress)).toEqual({ kind: 'ok' });
      };
      expect(await a.sync()).toBe('skipped');
      expect(a.m.data.has('linguapop:events:v1')).toBe(false);
      expect(a.m.data.has('linguapop:synced-ids:v1')).toBe(false);
    });

    it('si cambia con el envío ya aceptado, lo enviado queda anotado y no pasa a la otra', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      const remoto = a.composition.progressRemote;
      const push = remoto.push;
      remoto.push = async (lote) => {
        const respuesta = await push(lote);
        a.entrar(beto);
        return respuesta;
      };
      expect(await a.sync()).toBe('skipped');
      expect(s.eventos('ana').size).toBe(1);
      await a.sync();
      expect(a.progress.getState().progress.xp).toBe(0);
      expect(s.eventos('beto').size).toBe(0);
    });

    it('si cambia justo antes de enviar, no envía lo de una cuenta a la otra', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      let miradas = 0;
      const gate = {
        canSync: () => {
          if (miradas++ === 1) a.entrar(beto);
          return true;
        },
        subscribe: () => () => undefined,
      };
      expect(await syncProgress(a.composition, a.progress, gate)).toBe('skipped');
      expect(miradas).toBe(2);
      expect(s.estado.envios).toBe(0);
    });
  });

  it('al borrar la cuenta el progreso del dispositivo se reinicia', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    await a.progress.getState().record([leccion()]);
    await a.sync();
    expect(a.progress.getState().progress.xp).toBeGreaterThan(0);
    expect(await deleteAccount(a.composition, a.progress)).toEqual({ kind: 'ok' });
    expect(a.composition.auth.account()).toBeNull();
    expect(a.progress.getState().progress.xp).toBe(0);
    expect(a.m.data.has('linguapop:sync-owner:v1')).toBe(false);
    expect(a.m.data.has('linguapop:synced-ids:v1')).toBe(false);
  });

  it('si el borrado falla no se reinicia nada', async () => {
    const s = servidorFalso();
    const a = await dispositivo(s);
    await a.progress.getState().record([leccion()]);
    await a.sync();
    const xp = a.progress.getState().progress.xp;
    a.composition.auth.deleteAccount = async () => ({ kind: 'failed', reason: 'network' });
    expect(await deleteAccount(a.composition, a.progress)).toEqual({
      kind: 'failed',
      reason: 'network',
    });
    expect(a.progress.getState().progress.xp).toBe(xp);
  });

  describe('borrar todo el progreso', () => {
    const borrar = (d: Awaited<ReturnType<typeof dispositivo>>) =>
      eraseProgress(d.composition, d.progress);

    it('con cuenta borra en el servidor y en el dispositivo, sigue en la cuenta y al recargar sigue en cero', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      expect(s.eventos('ana').size).toBeGreaterThan(0);
      expect(await borrar(a)).toEqual({ kind: 'ok' });
      expect(s.eventos('ana').size).toBe(0);
      expect(a.composition.auth.account()).toEqual(ana);
      expect(a.progress.getState().progress.xp).toBe(0);
      expect(a.progress.getState().progress.stats.lessons).toBe(0);
      expect(a.m.data.has('linguapop:synced-ids:v1')).toBe(false);
      expect(a.m.data.has('linguapop:pull-cursor:v1')).toBe(false);
      await a.sync();
      expect(a.progress.getState().progress.xp).toBe(0);
      const recargada = await dispositivo(s, ana, a.m);
      await recargada.sync();
      expect(recargada.progress.getState().progress.xp).toBe(0);
      // Otro dispositivo de la cuenta también queda en cero.
      const otro = await dispositivo(s);
      await otro.sync();
      expect(otro.progress.getState().progress.xp).toBe(0);
    });

    it('otra pestaña abierta no trae de vuelta lo borrado: el servidor lo rechaza y queda en cero', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      // La otra pestaña comparte el almacenamiento y ya tiene los eventos en su caché.
      const b = await dispositivo(s, ana, a.m);
      expect(b.progress.getState().progress.xp).toBeGreaterThan(0);
      expect(await borrar(a)).toEqual({ kind: 'ok' });
      expect(await b.sync()).toBe('synced');
      expect(s.eventos('ana').size).toBe(0);
      expect(b.progress.getState().progress.xp).toBe(0);
      const recargada = await dispositivo(s, ana, a.m);
      await recargada.sync();
      expect(recargada.progress.getState().progress.xp).toBe(0);
      expect(s.eventos('ana').size).toBe(0);
    });

    it('otro dispositivo con su propio almacenamiento, ya sincronizado, queda en cero en su siguiente sincronización', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      const otro = await dispositivo(s);
      await otro.sync();
      expect(otro.progress.getState().progress.stats.lessons).toBe(1);
      expect(await borrar(a)).toEqual({ kind: 'ok' });
      expect(await otro.sync()).toBe('synced');
      expect(otro.progress.getState().progress.xp).toBe(0);
      expect(otro.progress.getState().progress.stats.lessons).toBe(0);
      expect(await otro.composition.progressSink.readAll()).toEqual([]);
      expect(otro.m.data.get('linguapop:synced-ids:v1')).toBe('[]');
      expect(otro.m.data.has('linguapop:pull-cursor:v1')).toBe(false);
      // Lo nuevo de ese dispositivo se sube y cuenta; la siguiente pasada ya no descarta nada.
      otro.reloj.avanzar(60_000);
      await otro.progress.getState().record([leccion()]);
      await otro.sync();
      await otro.sync();
      expect(s.eventos('ana').size).toBe(1);
      expect(otro.progress.getState().progress.stats.lessons).toBe(1);
      await a.sync();
      expect(a.progress.getState().progress.stats.lessons).toBe(1);
    });

    it('si se pierde la respuesta del borrado, la siguiente sincronización deja el dispositivo en cero', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      s.estado.perderRespuesta = true;
      expect(await borrar(a)).toEqual({ kind: 'failed', reason: 'network' });
      expect(a.progress.getState().progress.stats.lessons).toBe(1);
      expect(await a.sync()).toBe('synced');
      expect(a.progress.getState().progress.stats.lessons).toBe(0);
      expect(a.progress.getState().progress.xp).toBe(0);
      expect(s.eventos('ana').size).toBe(0);
    });

    it('una pasada de sincronización en vuelo durante el borrado no deja el progreso de vuelta', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      // Desde otro dispositivo, para que la pasada pida todo y traiga los eventos viejos.
      const b = await dispositivo(s);
      s.estado.antesDeResponder = async () => {
        expect(await borrar(b)).toEqual({ kind: 'ok' });
      };
      await b.sync();
      // La pasada en vuelo volvió a escribir lo traído; la siguiente lo descarta.
      await b.sync();
      expect(b.progress.getState().progress.stats.lessons).toBe(0);
      expect(await b.composition.progressSink.readAll()).toEqual([]);
      await a.sync();
      expect(a.progress.getState().progress.stats.lessons).toBe(0);
      expect(s.eventos('ana').size).toBe(0);
    });

    it('si el borrado ocurre entre las dos lecturas del pull, lo traído de antes no se agrega', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      const b = await dispositivo(s);
      s.estado.entreLecturas = async () => {
        expect(await borrar(a)).toEqual({ kind: 'ok' });
      };
      await b.sync();
      expect(await b.composition.progressSink.readAll()).toEqual([]);
      expect(b.progress.getState().progress.stats.lessons).toBe(0);
      expect(b.m.data.get('linguapop:synced-ids:v1')).toBe('[]');
    });

    it('lo hecho después del borrado se acepta y cuenta', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      expect(await borrar(a)).toEqual({ kind: 'ok' });
      a.reloj.avanzar(60_000);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      expect(s.eventos('ana').size).toBe(1);
      expect(await a.composition.progressSink.rejectedIds()).toEqual(new Set());
      expect(a.progress.getState().progress.stats.lessons).toBe(1);
    });

    it.each([
      ['sin red', 'network'],
      ['con un error del servidor', 'error'],
    ] as const)('%s avisa y no borra nada', async (_caso, reason) => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      const xp = a.progress.getState().progress.xp;
      const enServidor = s.eventos('ana').size;
      if (reason === 'network') s.estado.enLinea = false;
      else s.estado.fallarBorrado = 'error';
      expect(await borrar(a)).toEqual({ kind: 'failed', reason });
      expect(a.progress.getState().progress.xp).toBe(xp);
      expect(s.eventos('ana').size).toBe(enServidor);
      expect(s.estado.reinicio.size).toBe(0);
      expect(a.m.data.has('linguapop:synced-ids:v1')).toBe(true);
    });

    it('sin cuenta solo borra el dispositivo, como siempre', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s, null);
      await a.progress.getState().record([leccion()]);
      expect(await borrar(a)).toEqual({ kind: 'ok' });
      expect(a.progress.getState().progress.xp).toBe(0);
      expect(s.estado.borrados).toBe(0);
    });

    it('no toca el progreso de otra cuenta', async () => {
      const s = servidorFalso();
      const b = await dispositivo(s, beto);
      await b.progress.getState().record([leccion()]);
      await b.sync();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      expect(await borrar(a)).toEqual({ kind: 'ok' });
      expect(s.eventos('beto').size).toBe(1);
      await b.sync();
      expect(b.progress.getState().progress.stats.lessons).toBe(1);
    });
  });

  describe('cerrar sesión', () => {
    it('con todo subido cierra, reinicia y al volver a entrar recupera el progreso', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      await a.sync();
      const xp = a.progress.getState().progress.xp;
      expect(await signOut(a.composition, a.progress)).toEqual({ kind: 'ok' });
      expect(a.composition.auth.account()).toBeNull();
      expect(a.progress.getState().progress.xp).toBe(0);
      expect(a.m.data.has('linguapop:sync-owner:v1')).toBe(false);
      a.entrar(ana);
      await a.sync();
      expect(a.progress.getState().progress.xp).toBe(xp);
    });

    it('con pendientes y red los sube antes de cerrar', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      expect(await signOut(a.composition, a.progress)).toEqual({ kind: 'ok' });
      expect(a.progress.getState().progress.xp).toBe(0);
      expect(s.eventos('ana').size).toBeGreaterThan(0);
    });

    it('con pendientes sin red avisa y no cambia nada; forzar cierra y reinicia', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      s.estado.enLinea = false;
      const xp = a.progress.getState().progress.xp;
      const aviso = await signOut(a.composition, a.progress);
      expect(aviso).toMatchObject({ kind: 'unsynced' });
      expect(a.composition.auth.account()).toEqual(ana);
      expect(a.progress.getState().progress.xp).toBe(xp);
      expect(await signOut(a.composition, a.progress, { force: true })).toEqual({ kind: 'ok' });
      expect(a.composition.auth.account()).toBeNull();
      expect(a.progress.getState().progress.xp).toBe(0);
    });

    it('los eventos que el servidor rechazó no impiden cerrar', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([leccion()]);
      for (const e of a.progress.getState().events) s.estado.rechazar.add(e.id);
      s.estado.enLinea = true;
      await a.sync();
      s.estado.enLinea = false;
      expect(await signOut(a.composition, a.progress)).toEqual({ kind: 'ok' });
    });

    it('un invitado que crea cuenta sigue subiendo su progreso, y otra cuenta no hereda el de la anterior', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s, null);
      await a.progress.getState().record([leccion()]);
      a.entrar(ana);
      await a.sync();
      expect(s.eventos('ana').size).toBeGreaterThan(0);
      await signOut(a.composition, a.progress);
      a.entrar(beto);
      await a.sync();
      expect(a.progress.getState().progress.xp).toBe(0);
      expect(s.eventos('beto').size).toBeLessThanOrEqual(1);
    });

    it('conserva la marca de importación heredada: otra cuenta no la recibe', async () => {
      const s = servidorFalso();
      const m = memoria();
      m.data.set('linguapop_v1', heredado);
      const a = await dispositivo(s, ana, m);
      await a.sync();
      expect(m.data.get('linguapop:legacy-imported:v1')).toBe('ana');
      await signOut(a.composition, a.progress);
      a.entrar(beto);
      await a.sync();
      expect(
        [...s.eventos('beto').values()].filter((e) => e.type === 'legacy_imported@1'),
      ).toHaveLength(0);
    });
  });

  describe('progreso heredado de linguapop.html', () => {
    const importados = (s: ReturnType<typeof servidorFalso>, cuenta: string) =>
      [...s.eventos(cuenta).values()].filter((e) => e.type === 'legacy_imported@1');

    it('al iniciar sesión se importa una vez y el XP coincide con el heredado', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s, null);
      a.m.data.set('linguapop_v1', heredado);
      a.entrar(ana);
      expect(await a.sync()).toBe('synced');
      expect(a.progress.getState().progress.xp).toBe(340);
      expect(importados(s, 'ana')).toHaveLength(1);
      await a.sync();
      await a.sync();
      expect(a.progress.getState().progress.xp).toBe(340);
      expect(importados(s, 'ana')).toHaveLength(1);
    });

    it('otro dispositivo con el mismo dato no lo repite', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      a.m.data.set('linguapop_v1', heredado);
      await a.sync();
      const b = await dispositivo(s);
      b.m.data.set('linguapop_v1', heredado);
      await b.sync();
      expect(importados(s, 'ana')).toHaveLength(1);
      expect(b.progress.getState().progress.xp).toBe(340);
    });

    it('sin datos heredados o ilegibles no importa nada', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.sync();
      a.m.data.set('linguapop_v1', '{no es json');
      await a.sync();
      expect(importados(s, 'ana')).toHaveLength(0);
    });
  });

  describe('XP pendiente de la liga', () => {
    it('suma el xp de lo que el servidor aún no tiene y deja de contarlo al sincronizar', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      expect(await pendingXp(a.composition)).toBe(0);
      await a.progress.getState().record([conXp(30), conXp(12, 'call'), conXp(8, 'chest')]);
      expect(await pendingXp(a.composition)).toBe(50);
      await a.sync();
      expect(await pendingXp(a.composition)).toBe(0);
    });

    it('sin red sigue pendiente', async () => {
      const s = servidorFalso();
      s.estado.enLinea = false;
      const a = await dispositivo(s);
      await a.progress.getState().record([conXp(25)]);
      await a.sync();
      expect(await pendingXp(a.composition)).toBe(25);
    });

    it('no cuenta lo que el servidor rechazó', async () => {
      const s = servidorFalso();
      const a = await dispositivo(s);
      await a.progress.getState().record([conXp(25)]);
      const [e] = await a.composition.progressSink.readAll();
      s.estado.rechazar.add(e!.id);
      await a.sync();
      expect(await pendingXp(a.composition)).toBe(0);
    });

    it.each([
      ['otro tipo de evento', conXp(50, 'purchase')],
      ['xp en texto', conXp('50')],
      ['xp decimal', conXp(5.5)],
      ['xp negativo', conXp(-5)],
      ['xp cero', conXp(0)],
      ['sin xp', leccion()],
    ])('no cuenta %s', async (_caso, evento) => {
      const a = await dispositivo(servidorFalso());
      await a.progress.getState().record([evento]);
      expect(await pendingXp(a.composition)).toBe(0);
    });
  });
});
