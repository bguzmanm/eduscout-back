import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '../../../db/schema';
import { JobsRepository } from './jobs.repository';

/**
 * Filtro de región contra Postgres real; se omite si no hay TEST_DATABASE_URL
 * (en CI apunta al Postgres efímero ya migrado).
 */
const testUrl = process.env.TEST_DATABASE_URL;
const describeDb = testUrl ? describe : describe.skip;

describeDb('JobsRepository.findAll (Postgres)', () => {
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: JobsRepository;
  let sourceId = 0;
  let jobMet = 0;
  let jobBio = 0;

  beforeAll(async () => {
    client = postgres(testUrl!);
    db = drizzle(client, { schema });
    repo = new JobsRepository(db as never);

    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const [source] = await db
      .insert(schema.sources)
      .values({
        name: `Universidad Región ${suffix}`,
        slug: `it-region-${suffix}`,
        baseUrl: 'https://example.cl',
        scraperType: 'html',
        category: 'universidad_publica',
      })
      .returning();
    sourceId = source.id;

    const insertJob = async (values: Partial<typeof schema.jobs.$inferInsert> & { externalId: string }) => {
      const [row] = await db
        .insert(schema.jobs)
        .values({ ...values, sourceId, applyUrl: 'https://example.cl/oferta' } as typeof schema.jobs.$inferInsert)
        .returning({ id: schema.jobs.id });
      return row.id;
    };

    jobMet = await insertJob({
      externalId: 'met',
      title: 'Oferta Metropolitana',
      region: 'Metropolitana',
    });
    jobBio = await insertJob({
      externalId: 'bio',
      title: 'Oferta Biobío',
      region: 'Biobío',
    });
    await insertJob({
      externalId: 'val',
      title: 'Oferta Valparaíso',
      region: 'Valparaíso',
    });
    await insertJob({
      externalId: 'met-inactiva',
      title: 'Oferta Metropolitana inactiva',
      region: 'Metropolitana',
      isActive: false,
    });
  });

  afterAll(async () => {
    await db.delete(schema.jobs).where(eq(schema.jobs.sourceId, sourceId));
    await db.delete(schema.sources).where(eq(schema.sources.id, sourceId));
    await client.end();
  });

  async function idsFor(region: string): Promise<number[]> {
    const result = await repo.findAll({ region }, 1, 50);
    return result.items.map((item) => item.id).sort((a, b) => a - b);
  }

  it('acepta la región canónica, alias, nombre oficial y ciudad', async () => {
    for (const variant of [
      'Metropolitana',
      'metropolitana',
      'RM',
      'Región Metropolitana de Santiago',
      'Santiago',
    ]) {
      expect(await idsFor(variant)).toEqual([jobMet]);
    }
    expect(await idsFor('Biobío')).toEqual([jobBio]);
    expect(await idsFor('Biobio')).toEqual([jobBio]);
    expect(await idsFor('Región del Biobío')).toEqual([jobBio]);
  });

  it('mantiene el filtro parcial histórico para texto no canónico', async () => {
    expect(await idsFor('Metro')).toEqual([jobMet]);
  });

  it('trata los comodines como texto literal', async () => {
    expect(await idsFor('Metro%')).toEqual([]);
  });

  it('la búsqueda libre encuentra sin distinguir acentos', async () => {
    const result = await repo.findAll({ q: 'biobio' }, 1, 50);
    expect(result.items.map((item) => item.id)).toEqual([jobBio]);
  });

  it('la migración crea los índices trigram y el planner puede usarlos', async () => {
    const indexes = await db.execute(sql`
      select indexname, indexdef from pg_indexes
      where schemaname = 'public' and indexname like '%\\_trgm\\_idx'
      order by indexname
    `);

    expect(indexes.map((row) => String(row.indexname))).toEqual([
      'jobs_company_trgm_idx',
      'jobs_department_trgm_idx',
      'jobs_description_trgm_idx',
      'jobs_requirements_trgm_idx',
      'jobs_title_trgm_idx',
    ]);
    for (const row of indexes) {
      const def = String(row.indexdef);
      expect(def).toContain('USING gin');
      expect(def).toContain('immutable_unaccent');
      expect(def).toContain('gin_trgm_ops');
    }

    const planRows = await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      return tx.execute(sql`
        explain (format text)
        select id from jobs
        where immutable_unaccent(title) ilike '%oferta%'
      `);
    });
    const plan = planRows
      .map((row) => String(row['QUERY PLAN']))
      .join('\n');
    expect(plan).toContain('jobs_title_trgm_idx');
  });
});
