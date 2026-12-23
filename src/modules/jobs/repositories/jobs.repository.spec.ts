import { describe, expect, it } from 'bun:test';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as schema from '../../../db/schema';
import { JobsRepository } from './jobs.repository';

interface UpsertCall {
  table: unknown;
  values: Record<string, unknown> | undefined;
  conflict: {
    target: unknown;
    set: Record<string, unknown>;
  } | null;
  returning: Record<string, unknown> | undefined;
}

function buildRepo(row: Record<string, unknown>) {
  const call: UpsertCall = {
    table: undefined,
    values: undefined,
    conflict: null,
    returning: undefined,
  };

  const db = {
    insert: (table: unknown) => {
      call.table = table;
      return {
        values: (values: Record<string, unknown>) => {
          call.values = values;
          return {
            onConflictDoUpdate: (config: {
              target: unknown;
              set: Record<string, unknown>;
            }) => {
              call.conflict = config;
              return {
                returning: (fields: Record<string, unknown>) => {
                  call.returning = fields;
                  return Promise.resolve([row]);
                },
              };
            },
          };
        },
      };
    },
  } as unknown as PostgresJsDatabase<typeof schema>;

  return { repo: new JobsRepository(db), call };
}

describe('JobsRepository.upsert', () => {
  it('inserta o actualiza con una sola consulta (onConflictDoUpdate)', async () => {
    const row = { id: 1, title: 'Profesor', isNew: true };
    const { repo, call } = buildRepo(row);

    const result = await repo.upsert(3, 'EXT-1', {
      title: 'Profesor',
      applyUrl: 'https://example.cl/oferta/1',
      region: 'Metropolitana',
    });

    expect(result).toMatchObject({ id: 1, title: 'Profesor', isNew: true });
    expect(call.table).toBe(schema.jobs);
    expect(call.values).toMatchObject({
      sourceId: 3,
      externalId: 'EXT-1',
      title: 'Profesor',
      region: 'Metropolitana',
    });
    expect(call.conflict?.target).toEqual([
      schema.jobs.sourceId,
      schema.jobs.externalId,
    ]);
    // El insert y el update comparten el mismo timestamp de JS para evitar
    // desfases de reloj entre app y DB.
    expect(call.conflict?.set.title).toBe('Profesor');
    expect(call.conflict?.set.scrapedAt).toBeInstanceOf(Date);
    expect(call.conflict?.set.updatedAt).toBe(call.conflict?.set.scrapedAt);
    expect(call.values?.scrapedAt).toBe(call.conflict?.set.scrapedAt);
    expect(call.values?.updatedAt).toBe(call.conflict?.set.scrapedAt);
    // `isNew` se calcula en SQL (xmax = 0), no en una consulta previa.
    expect(call.returning && 'isNew' in call.returning).toBe(true);
  });

  it('normaliza el texto y deduce la región desde la ubicación', async () => {
    const { repo, call } = buildRepo({ id: 1, isNew: true });

    await repo.upsert(3, 'EXT-2', {
      title: 'Profesor\u00a0de\u00a0Biología   Celular',
      location: 'La Serena, Coquimbo',
      description: 'Línea 1\n\n\n\nLínea 2\u00a0de\u00a0prueba',
      applyUrl: 'https://example.cl/oferta/2',
    });

    expect(call.values?.title).toBe('Profesor de Biología Celular');
    expect(call.values?.region).toBe('Coquimbo');
    expect(call.conflict?.set.region).toBe('Coquimbo');
    expect(call.values?.description).toBe('Línea 1\n\nLínea 2 de prueba');
  });

  it('la región explícita manda sobre la ubicación', async () => {
    const { repo, call } = buildRepo({ id: 1, isNew: false });

    const result = await repo.upsert(3, 'EXT-3', {
      title: 'Docente',
      location: 'La Serena',
      region: 'Región Metropolitana de Santiago',
      applyUrl: 'https://example.cl/oferta/3',
    });

    expect(call.values?.region).toBe('Metropolitana');
    expect(call.conflict?.set.region).toBe('Metropolitana');
    expect(result.isNew).toBe(false);
  });

  it('no pisa la región existente si el adapter no la informa ni hay ubicación reconocible', async () => {
    const { repo, call } = buildRepo({ id: 1, isNew: false });

    await repo.upsert(3, 'EXT-4', {
      title: 'Docente',
      location: 'A distancia',
      applyUrl: 'https://example.cl/oferta/4',
    });

    expect('region' in (call.values ?? {})).toBe(true);
    expect(call.values?.region).toBeUndefined();
    expect(call.conflict?.set.region).toBeUndefined();
  });
});

const dialect = new PgDialect();

/** Arma un repo cuyo `db.select` captura el WHERE de `findAll`. */
function buildListRepo() {
  const captured: SQL[] = [];
  const row = {
    jobs: { id: 1, title: 'Oferta', region: 'Metropolitana' },
    sources: null,
  };
  const db = {
    select: (selection?: unknown) => ({
      from: () => ({
        leftJoin: () => ({
          where: (condition: SQL) => {
            captured.push(condition);
            if (selection !== undefined) {
              return Promise.resolve([{ count: 1 }]);
            }
            return {
              orderBy: () => ({
                limit: () => ({
                  offset: () => Promise.resolve([row]),
                }),
              }),
            };
          },
        }),
      }),
    }),
  } as unknown as PostgresJsDatabase<typeof schema>;

  return { repo: new JobsRepository(db), captured };
}

async function regionCondition(region: string) {
  const { repo, captured } = buildListRepo();
  await repo.findAll({ region });
  return dialect.sqlToQuery(captured[0]);
}

describe('JobsRepository.findAll — búsqueda libre', () => {
  it('usa texto completo en español con AND por término y fallback trigram', async () => {
    const { repo, captured } = buildListRepo();
    await repo.findAll({ q: 'Astrofísica Cuántica' });
    const query = dialect.sqlToQuery(captured[0]);

    expect(query.sql).toContain("to_tsquery('spanish'");
    expect(query.sql).toContain('@@');
    expect(query.sql).toContain('immutable_unaccent');
    expect(query.sql).not.toContain(' unaccent(');
    expect(query.sql).toContain('ANY(');
    expect(query.sql).toContain('ARRAY(SELECT');
    expect(query.sql).toContain('INNER JOIN "sources"');
    expect(query.sql).toContain(') AND (');
    expect(query.params).toContain('(astrofisica:*)');
    expect(query.params).toContain('(cuantica:*)');
    const patterns = query.params.filter(
      (p) => typeof p === 'string' && p.startsWith('%'),
    );
    expect(patterns).toHaveLength(12);
    expect(new Set(patterns)).toEqual(
      new Set(['%astrofisica%', '%cuantica%']),
    );
  });
});

describe('JobsRepository.findAll — filtro de región', () => {
  it.each([
    ['Metropolitana', 'Metropolitana'],
    ['metropolitana', 'Metropolitana'],
    ['RM', 'Metropolitana'],
    ['Región Metropolitana de Santiago', 'Metropolitana'],
    ['Santiago', 'Metropolitana'],
    ['Biobío', 'Biobío'],
    ['Biobio', 'Biobío'],
    ['Región del Biobío', 'Biobío'],
    ['Región de Valparaíso', 'Valparaíso'],
    ['La Serena', 'Coquimbo'],
  ])('filtra por igualdad la variante %p → %p', async (input, canonical) => {
    const query = await regionCondition(input);

    expect(query.sql).toContain('"jobs"."region" =');
    expect(query.sql.toLowerCase()).not.toContain('ilike');
    expect(query.params).toEqual([true, canonical]);
  });

  it('mantiene compatibilidad con una región parcial no canónica usando subcadena', async () => {
    const query = await regionCondition('Metro');

    expect(query.sql.toLowerCase()).toContain('ilike');
    expect(query.params).toEqual([true, '%Metro%']);
  });

  it('escapa comodines en el texto no reconocido', async () => {
    const query = await regionCondition('Metro%_x');

    expect(query.params).toEqual([true, '%Metro\\%\\_x%']);
  });

  it('sin filtro de región no agrega condición de región y mantiene is_active', async () => {
    const { repo, captured } = buildListRepo();
    await repo.findAll({ sourceSlug: 'uchile' });
    const query = dialect.sqlToQuery(captured[0]);

    expect(query.sql).toContain('"jobs"."is_active" =');
    expect(query.sql).not.toContain('"jobs"."region"');
  });
});
