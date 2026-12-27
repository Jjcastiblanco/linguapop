import achievements from '../seed/achievements.json';
import clips from '../seed/clips.json';
import tAeropuertoYMigracion from '../seed/dialogues/t-aeropuerto-y-migracion.json';
import tComoNativo from '../seed/dialogues/t-como-nativo.json';
import tConocerAAlguien from '../seed/dialogues/t-conocer-a-alguien.json';
import tDireccionesYTransporte from '../seed/dialogues/t-direcciones-y-transporte.json';
import tEmergenciasYSalud from '../seed/dialogues/t-emergencias-y-salud.json';
import tPedirComida from '../seed/dialogues/t-pedir-comida.json';
import tHablarDeLaFamilia from '../seed/dialogues/t-hablar-de-la-familia.json';
import tHablarDelTrabajo from '../seed/dialogues/t-hablar-del-trabajo.json';
import tHotelYAlojamiento from '../seed/dialogues/t-hotel-y-alojamiento.json';
import tPlanearUnViaje from '../seed/dialogues/t-planear-un-viaje.json';
import tPresentarse from '../seed/dialogues/t-presentarse.json';
import tRutinaDiaria from '../seed/dialogues/t-rutina-diaria.json';
import pairs from '../seed/pairs.json';
import readings from '../seed/readings.json';
import comida from '../seed/units/comida.json';
import familia from '../seed/units/familia.json';
import saludos from '../seed/units/saludos.json';
import videos from '../seed/videos.json';
import trabajo from '../seed/units/trabajo.json';
import viajes from '../seed/units/viajes.json';
import { ClipSchema, type Clip } from './clip';
import { VideoSchema, type Video } from './video';
import { ReadingTextsSchema, type ReadingText } from './reading';
import {
  AchievementSchema,
  CourseSchema,
  DialogueTopicSchema,
  MinimalPairsSchema,
  UnitSchema,
  type Achievement,
  type Course,
  type DialogueTopic,
  type MinimalPair,
  type Unit,
} from './schema';

/**
 * Contenido semilla: se valida al cargarse, así un JSON inválido falla de inmediato.
 * El orden es el del camino de aprendizaje.
 */
export const seedUnits: Unit[] = [saludos, comida, familia, viajes, trabajo].map((u) =>
  UnitSchema.parse(u),
);

export const seedDialogues: DialogueTopic[] = [
  tPresentarse,
  tPedirComida,
  tHablarDeLaFamilia,
  tPlanearUnViaje,
  tAeropuertoYMigracion,
  tHotelYAlojamiento,
  tDireccionesYTransporte,
  tEmergenciasYSalud,
  tConocerAAlguien,
  tHablarDelTrabajo,
  tRutinaDiaria,
  tComoNativo,
].map((d) => DialogueTopicSchema.parse(d));

export const seedAchievements: Achievement[] = achievements.map((a) => AchievementSchema.parse(a));

/** Pares mínimos de «Entrena tu oído»: contenido aparte del curso, validado al cargarse. */
export const seedPairs: MinimalPair[] = MinimalPairsSchema.parse(pairs);

/** Textos de «Lectura corta»: contenido aparte del curso, validado al cargarse. */
export const seedReadings: ReadingText[] = ReadingTextsSchema.parse(readings);

/** Clips de prueba por unidad: solo van en los paquetes de prueba, nunca en el curso v1. */
export const seedClips: Readonly<Record<string, Clip[]>> = Object.fromEntries(
  Object.entries(clips).map(([unitId, list]) => [unitId, list.map((c) => ClipSchema.parse(c))]),
);

/** Videos de prueba por unidad, con el mismo destino que los clips. Cada uno lo aprueba antes una persona. */
export const seedVideos: Readonly<Record<string, Video[]>> = Object.fromEntries(
  Object.entries(videos as Record<string, unknown[]>).map(([unitId, list]) => [
    unitId,
    list.map((v) => VideoSchema.parse(v)),
  ]),
);

/** El curso completo (español a inglés, A1–A2) validado, con todas sus referencias cruzadas. */
export const seedCourse: Course = CourseSchema.parse({
  schemaVersion: 1,
  from: 'es',
  to: 'en',
  level: 'A1-A2',
  units: seedUnits,
  dialogues: seedDialogues,
  achievements: seedAchievements,
});
