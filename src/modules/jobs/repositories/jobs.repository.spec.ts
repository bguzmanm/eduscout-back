import { describe, expect, it } from 'bun:test';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as schema from '../../../db/schema';
import { JobsRepository } from './jobs.repository';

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
  it('usa immutable_unaccent (calza con los índices trigram) y OR por término', async () => {
    const { repo, captured } = buildListRepo();
    await repo.findAll({ q: 'Astrofísica Cuántica' });
    const query = dialect.sqlToQuery(captured[0]);

    expect(query.sql).toContain('immutable_unaccent');
    expect(query.sql).not.toContain(' unaccent(');
    expect(query.sql).toContain('ANY(');
    expect(query.sql).toContain('ARRAY(SELECT');
    expect(query.sql).toContain('INNER JOIN "sources"');
    const patterns = query.params.filter((p) => typeof p === 'string');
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
