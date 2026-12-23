import { createHash } from 'node:crypto';
import { normalizeSearchText, normalizeText } from './text';

export interface JobDedupeInput {
  title: string;
  company?: string | null;
  location?: string | null;
  region?: string | null;
  applyUrl?: string | null;
  sourceName?: string | null;
}

function hashParts(parts: string[]): string {
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

function normalizeToken(value: string | null | undefined): string {
  if (!value) return '';
  return normalizeSearchText(value).replace(/[^a-z0-9]+/g, '');
}

/**
 * Ciudad/comuna principal de la ubicación: "Santiago, Metropolitana" y
 * "Santiago" comparten ciudad; "Sede Puerto Montt" conserva la sede porque
 * puede distinguir dos vacantes con el mismo título en campus distintos.
 */
function normalizeCity(value: string | null | undefined): string {
  if (!value) return '';
  const first = value.split(/[,/|-]/)[0] ?? '';
  return normalizeToken(first);
}

/**
 * URL canónica para detectar la misma publicación: minúsculas, sin fragmento,
 * sin parámetros de seguimiento (utm_*, fbclid, gclid) y sin barra final.
 */
export function normalizeApplyUrl(url: string | null | undefined): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const tracking = new Set([
      'fbclid',
      'gclid',
      'mc_cid',
      'mc_eid',
      'ref',
      'source',
    ]);
    const params = [...parsed.searchParams.entries()]
      .filter(
        ([key]) =>
          !key.toLowerCase().startsWith('utm_') &&
          !tracking.has(key.toLowerCase()),
      )
      .sort(([a], [b]) => a.localeCompare(b));
    parsed.search = '';
    for (const [key, value] of params) parsed.searchParams.append(key, value);
    parsed.hash = '';
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${path}${
      parsed.search ? `?${parsed.searchParams.toString()}` : ''
    }`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

/** Segmentos de ruta genéricos (portales/listados) que no identifican una oferta. */
const GENERIC_URL_SEGMENTS = new Set([
  'inicio',
  'home',
  'index',
  'es',
  'cl',
  'rrhh',
  'trabajaconnosotros',
  'trabaja-con-nosotros',
  'ofertas',
  'empleos',
  'concursos',
  'vacantes',
  'carreras',
  'postular',
  'postulaciones',
  'portal',
  'jobs',
  'careers',
  'convocatorias',
  'llamados',
]);

/** Palabras de rol/jornada/modalidad sin especialidad ni tema distintivo. */
const GENERIC_TITLE_WORDS = new Set([
  // Conectores / preposiciones
  'de',
  'del',
  'la',
  'las',
  'el',
  'los',
  'en',
  'y',
  'e',
  'o',
  'a',
  'para',
  'por',
  'con',
  'sin',
  'un',
  'una',
  // Cargos y descriptores genéricos
  'profesor',
  'profesora',
  'docente',
  'academico',
  'academica',
  'investigador',
  'investigadora',
  'ayudante',
  'instructor',
  'instructora',
  'tutor',
  'tutora',
  'relator',
  'relatora',
  'asistente',
  'auxiliar',
  'coordinador',
  'coordinadora',
  'jefe',
  'jefa',
  'director',
  'directora',
  'analista',
  'profesional',
  'tecnico',
  'tecnica',
  'administrativo',
  'administrativa',
  'practica',
  'practicante',
  'concurso',
  'vacante',
  'cargo',
  'empleo',
  'trabajo',
  'oferta',
  // Jornada / modalidad / contexto genérico
  'catedra',
  'honorarios',
  'part',
  'time',
  'full',
  'jornada',
  'completa',
  'media',
  'hora',
  'horas',
  'plazo',
  'fijo',
  'indefinido',
  'reemplazo',
  'sede',
  'campus',
  'escuela',
  'facultad',
  'carrera',
  'departamento',
  'pregrado',
  'postgrado',
  'posgrado',
  'vespertino',
  'vespertina',
  'diurno',
  'diurna',
  'online',
  'remoto',
  'presencial',
  'hibrido',
  'hibrida',
]);

function hasSpecificApplyTarget(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const hasQuery = parsed.search.length > 1;
    if (hasQuery) return true;
    const segments = parsed.pathname
      .toLowerCase()
      .split('/')
      .filter(Boolean)
      .map((seg) => seg.replace(/\.(html?|php|aspx?)$/, ''));
    return segments.some((seg) => !GENERIC_URL_SEGMENTS.has(seg));
  } catch {
    return false;
  }
}

function hasDistinctiveTitle(title: string): boolean {
  const words = normalizeSearchText(title)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some((word) => word.length >= 2 && !GENERIC_TITLE_WORDS.has(word));
}

/** Huella por título + institución + ciudad (solo títulos con tema distintivo). */
export function buildJobDedupeKey(input: JobDedupeInput): string | null {
  if (!hasDistinctiveTitle(input.title)) return null;
  const title = normalizeToken(input.title);
  const institution = normalizeToken(input.company) || normalizeToken(input.sourceName);
  const city = normalizeCity(input.location) || normalizeToken(input.region);
  if (!title || !institution) return null;
  // Sin ciudad, la huella puede cruzar sedes distintas; se exige al menos
  // región o ubicación para reducir falsos positivos.
  if (!city) return null;
  return hashParts(['job', title, institution, city]);
}

export function buildApplyUrlKey(url: string | null | undefined): string | null {
  const normalized = normalizeApplyUrl(url);
  if (!normalized || !hasSpecificApplyTarget(normalized)) return null;
  return hashParts(['url', normalized]);
}

export interface JobDedupeRow {
  id: number;
  sourceId: number;
  dedupeKey: string | null;
  applyUrlKey: string | null;
}

/**
 * Agrupa ofertas activas de fuentes *distintas* por huella y URL normalizada
 * (union-find) y devuelve el ID canónico (menor ID) de cada grupo.
 *
 * Protecciones contra falsos positivos:
 * - Nunca colapsa dos ofertas de la misma fuente (`sourceId`), ni siquiera de
 *   forma transitiva.
 * - Si una huella o URL aparece más de una vez dentro de la misma fuente, se
 *   considera ambigua (p. ej. portal genérico o título repetido no previsto) y
 *   se ignora para todas las fuentes.
 */
export function resolveCanonicalJobIds(
  rows: JobDedupeRow[],
): Map<number, number> {
  const countsBySource = new Map<string, Set<number>>();
  const ambiguousKeys = new Set<string>();

  for (const row of rows) {
    for (const key of [
      row.dedupeKey ? `d:${row.dedupeKey}` : null,
      row.applyUrlKey ? `u:${row.applyUrlKey}` : null,
    ]) {
      if (!key) continue;
      let sources = countsBySource.get(key);
      if (!sources) {
        sources = new Set<number>();
        countsBySource.set(key, sources);
      }
      if (sources.has(row.sourceId)) {
        ambiguousKeys.add(key);
      } else {
        sources.add(row.sourceId);
      }
    }
  }

  const ordered = [...rows].sort((a, b) => a.id - b.id);
  const parent = new Map<number, number>();
  const groupSources = new Map<number, Set<number>>();

  const find = (id: number): number => {
    let root = id;
    while (parent.get(root) !== undefined && parent.get(root) !== root) {
      root = parent.get(root)!;
    }
    let current = id;
    while (current !== root) {
      const next = parent.get(current)!;
      parent.set(current, root);
      current = next;
    }
    return root;
  };

  const hasOverlap = (a: Set<number>, b: Set<number>): boolean => {
    for (const sourceId of a) {
      if (b.has(sourceId)) return true;
    }
    return false;
  };

  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    const sourcesA = groupSources.get(ra)!;
    const sourcesB = groupSources.get(rb)!;
    if (hasOverlap(sourcesA, sourcesB)) return;

    const [keep, drop, keepSources, dropSources] =
      ra < rb ? [ra, rb, sourcesA, sourcesB] : [rb, ra, sourcesB, sourcesA];
    parent.set(drop, keep);
    for (const sourceId of dropSources) keepSources.add(sourceId);
    groupSources.delete(drop);
  };

  for (const row of ordered) {
    parent.set(row.id, row.id);
    groupSources.set(row.id, new Set([row.sourceId]));
  }

  const byKey = new Map<string, number>();
  for (const row of ordered) {
    for (const key of [
      row.dedupeKey ? `d:${row.dedupeKey}` : null,
      row.applyUrlKey ? `u:${row.applyUrlKey}` : null,
    ]) {
      if (!key || ambiguousKeys.has(key)) continue;
      const existing = byKey.get(key);
      if (existing !== undefined) union(existing, row.id);
      else byKey.set(key, row.id);
    }
  }

  const result = new Map<number, number>();
  for (const row of ordered) {
    result.set(row.id, find(row.id));
  }
  return result;
}

/** Limpia texto para pruebas o utilidades que necesiten la misma regla. */
export function normalizeDedupeText(value: string | null | undefined): string {
  const normalized = normalizeText(value);
  return normalized ? normalizeSearchText(normalized) : '';
}
