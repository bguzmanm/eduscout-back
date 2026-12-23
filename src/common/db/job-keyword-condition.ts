import { or, sql, type SQL } from 'drizzle-orm';
import * as schema from '../../db/schema';
import { escapeLikePattern } from '../utils/text';

/** Columnas de la oferta donde se busca una keyword. */
const JOB_KEYWORD_COLUMNS = [
  schema.jobs.title,
  schema.jobs.company,
  schema.jobs.department,
  schema.jobs.description,
  schema.jobs.requirements,
];

function likePattern(term: string): string {
  return `%${escapeLikePattern(term)}%`;
}

/**
 * Condición SQL para keywords (búsqueda libre y alertas): cada término busca
 * en las 5 columnas de la oferta o en el nombre de la institución.
 *
 * La institución se resuelve con una subconsulta por `source_id` en vez de un
 * OR contra la tabla unida: un OR que mezcla columnas de `jobs` y `sources`
 * impide que el planner use los índices trigram de `jobs`. Con esta forma usa
 * BitmapOr sobre `jobs_*_trgm_idx` y luego busca por clave primaria.
 */
export function buildJobKeywordCondition(terms: string[]): SQL | null {
  if (terms.length === 0) return null;

  const patterns = terms.map(likePattern);
  const jobMatches = patterns.flatMap((pattern) =>
    JOB_KEYWORD_COLUMNS.map(
      (column) => sql`immutable_unaccent(${column}) ilike ${pattern}`,
    ),
  );
  const sourceMatches = patterns.map(
    (pattern) =>
      sql`immutable_unaccent(${schema.sources.name}) ilike ${pattern}`,
  );

  return sql`${schema.jobs.id} = ANY(
    ARRAY(SELECT ${schema.jobs.id} FROM ${schema.jobs} WHERE ${or(...jobMatches)})
    || ARRAY(SELECT ${schema.jobs.id} FROM ${schema.jobs} INNER JOIN ${schema.sources} ON ${schema.jobs.sourceId} = ${schema.sources.id} WHERE ${or(...sourceMatches)})
  )`;
}
