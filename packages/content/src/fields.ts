import { z } from 'zod';

/** Identificador estable en minúsculas con guiones, por ejemplo `u-saludos-e07`. */
export const Slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'id inválido: minúsculas, números y guiones');
export const Texto = z.string().trim().min(1, 'el texto no puede estar vacío');
