import { sql, type SQL } from 'drizzle-orm';
import * as schema from '../../db/schema';
import { normalizeSearchText } from '../utils/text';
import { buildJobKeywordCondition } from './job-keyword-condition';

/**
 * Sinónimos académicos cuyo lexema del stemmer español no queda cubierto por el
 * prefijo `:*` del término. Cada término de la búsqueda se amplía con sus
 * sinónimos (OR dentro del grupo) y los grupos de términos distintos se combinan
 * con AND, para que "profesor biología" no devuelva cualquier oferta que solo
 * dice "profesor".
 *
 * Las flexionaciones y las variantes de género (profesor/profesora,
 * biología/biologico) y los derivados con el mismo lexema (investigación/
 * investigador, comunicación/comunicador) las cubre el prefijo `:*` junto con
 * el analizador español, así que no se repiten aquí.
 */
export const SEARCH_SYNONYMS: Record<string, string[]> = {
  profesor: ['docente', 'academico', 'docencia'],
  docente: ['profesor'],
  academico: ['profesor'],
  docencia: ['docente', 'profesor'],
  informatica: ['computacion', 'sistemas'],
  computacion: ['informatica', 'sistemas'],
  sistemas: ['informatica', 'computacion'],
  educacion: ['pedagogia'],
  pedagogia: ['educacion'],
  administracion: ['gestion'],
  gestion: ['administracion'],
  ingenieria: ['ingenier'],
  derecho: ['juridico', 'abogado'],
  juridico: ['derecho'],
  psicologia: ['psicologo'],
  enfermeria: ['enfermero'],
  contabilidad: ['contador', 'contable'],
  arquitectura: ['arquitecto'],
  comunicacion: ['periodismo'],
  periodismo: ['comunicacion'],
  tecnologia: ['tecnologico'],
};

/**
 * Términos cuyo stemmer español deja una raíz que también casa con otras
 * palabras: "parto" lleva a "part", que aparece en "partida", "partido",
 * "partenaire" y en procesos escaneados con ese error. Esos se buscan por
 * texto normalizado en vez de por prefijo.
 */
const AMBIGUOUS_TERMS = new Set(['parto', 'partas', 'partia', 'partie']);

/** Vector de búsqueda de una oferta; debe coincidir con el índice GIN. */
export function buildJobSearchVector(): SQL {
  return sql`(
    setweight(to_tsvector('spanish', immutable_unaccent(coalesce(${schema.jobs.title}, ''))), 'A') ||
    setweight(to_tsvector('spanish', immutable_unaccent(coalesce(${schema.jobs.department}, ''))), 'A') ||
    setweight(to_tsvector('spanish', immutable_unaccent(coalesce(${schema.jobs.company}, ''))), 'B') ||
    setweight(to_tsvector('spanish', immutable_unaccent(coalesce(${schema.jobs.description}, ''))), 'C') ||
    setweight(to_tsvector('spanish', immutable_unaccent(coalesce(${schema.jobs.requirements}, ''))), 'C')
  )`;
}

/** Deja solo letras/números ASCII para construir una tsquery segura. */
function cleanTerm(term: string): string {
  return normalizeSearchText(term).replace(/[^a-z0-9]/g, '');
}

/** Versión de la tsquery para un término suelto, sin prefijo `:*`. */
function toTsQuery(term: string): string {
  return AMBIGUOUS_TERMS.has(term) ? term : `${term}:*`;
}

export interface JobSearchTerms {
  /** Términos limpios, en el orden original. */
  terms: string[];
  /** OR de variantes y sinónimos por término, en el mismo orden que `terms`. */
  termQueries: string[];
  /** Consulta completa con AND entre términos y OR entre sinónimos. */
  tsQuery: string;
}

export function buildJobSearchTerms(q: string): JobSearchTerms {
  const terms = [
    ...new Set(
      normalizeSearchText(q)
        .split(/[\s,;]+/)
        .map(cleanTerm)
        .filter(Boolean),
    ),
  ];

  const termQueries = terms.map((term) => {
    const variants = [
      term,
      ...(SEARCH_SYNONYMS[term] ?? []).map(cleanTerm).filter(Boolean),
    ];
    return `(${[...new Set(variants)].map((v) => toTsQuery(v)).join(' | ')})`;
  });

  return { terms, termQueries, tsQuery: termQueries.join(' & ') };
}

/** Consulta parcial (prefijo) y de sinónimos para un solo término. */
export function buildTermTsQuery(term: string): string {
  return buildJobSearchTerms(term).tsQuery;
}

/**
 * Condición y ranking de la búsqueda libre:
 * - cada término debe aparecer (AND);
 * - un término calza por texto completo en español (con sinónimos y prefijo)
 *   o, si tiene 3 letras o más, por subcadena normalizada sin acentos
 *   (trigram, útil para palabras parciales que no empiezan el lexema);
 * - el ranking pondera título/departamento sobre descripción/requisitos.
 */
export function buildJobSearchCondition(q: string): {
  condition: SQL | null;
  rank: SQL | null;
} {
  const { terms, termQueries, tsQuery } = buildJobSearchTerms(q);
  if (terms.length === 0) return { condition: null, rank: null };

  const vector = buildJobSearchVector();

  const perTerm = terms.map((term, index) => {
    const fts = sql`(${vector} @@ to_tsquery('spanish', ${termQueries[index]}))`;
    const substring = term.length < 3 ? null : buildJobKeywordCondition([term]);
    return substring ? sql`(${fts} OR ${substring})` : fts;
  });

  const condition =
    perTerm.length === 1
      ? perTerm[0]
      : sql`(${sql.join(perTerm, sql` AND `)})`;
  const rank = sql<number>`ts_rank_cd(${vector}, to_tsquery('spanish', ${tsQuery}))`;

  return { condition, rank };
}