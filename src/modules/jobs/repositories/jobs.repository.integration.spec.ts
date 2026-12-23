import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '../../../db/schema';
import { JobsRepository } from './jobs.repository';

/**
 * Filtros y búsqueda contra Postgres real; se omite si no hay TEST_DATABASE_URL
 * (en CI apunta al Postgres efímero ya migrado).
 */
const testUrl = process.env.TEST_DATABASE_URL;
const describeDb = testUrl ? describe : describe.skip;

describeDb('JobsRepository (Postgres)', () => {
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

  it('la migración crea el índice de texto completo y el planner puede usarlo', async () => {
    const indexes = await db.execute(sql`
      select indexname from pg_indexes
      where schemaname = 'public' and indexname = 'jobs_search_vector_idx'
    `);
    expect(indexes).toHaveLength(1);

    const planRows = await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      return tx.execute(sql`
        explain (format text)
        select id from jobs
        where (
          setweight(to_tsvector('spanish', immutable_unaccent(coalesce("title", ''))), 'A') ||
          setweight(to_tsvector('spanish', immutable_unaccent(coalesce("department", ''))), 'A') ||
          setweight(to_tsvector('spanish', immutable_unaccent(coalesce("company", ''))), 'B') ||
          setweight(to_tsvector('spanish', immutable_unaccent(coalesce("description", ''))), 'C') ||
          setweight(to_tsvector('spanish', immutable_unaccent(coalesce("requirements", ''))), 'C')
        ) @@ to_tsquery('spanish', 'profesor:*')
      `);
    });
    const plan = planRows.map((row) => String(row['QUERY PLAN'])).join('\n');
    expect(plan).toContain('jobs_search_vector_idx');
  });
});

describeDb('JobsRepository — relevancia, duplicados y ofertas desaparecidas (Postgres)', () => {
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: JobsRepository;
  let sourceId = 0;
  let otherSourceId = 0;
  let sourceName = '';
  const ids: Record<string, number> = {};

  beforeAll(async () => {
    client = postgres(testUrl!);
    db = drizzle(client, { schema });
    repo = new JobsRepository(db as never);
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    sourceName = `Universidad Búsqueda ${suffix}`;

    const [source] = await db
      .insert(schema.sources)
      .values({
        name: sourceName,
        slug: `it-search-${suffix}`,
        baseUrl: 'https://example.cl',
        scraperType: 'html',
        category: 'universidad_publica',
      })
      .returning();
    sourceId = source.id;
    const [other] = await db
      .insert(schema.sources)
      .values({
        name: sourceName,
        slug: `it-search-other-${suffix}`,
        baseUrl: 'https://example.cl',
        scraperType: 'html',
        category: 'universidad_publica',
      })
      .returning();
    otherSourceId = other.id;

    const insertJob = async (values: Partial<typeof schema.jobs.$inferInsert> & { externalId: string }) => {
      const { externalId, ...data } = values;
      const saved = await repo.upsert(sourceId, externalId, data, { sourceName });
      return saved.id;
    };

    ids.bio = await insertJob({
      externalId: 'bio',
      title: 'Profesor de Biología',
      company: sourceName,
      department: 'Facultad de Ciencias',
      description: 'Docencia en pregrado y laboratorio',
      location: 'Santiago',
      region: 'Metropolitana',
      applyUrl: 'https://example.cl/bio',
    });
    ids.hist = await insertJob({
      externalId: 'hist',
      title: 'Docente de Historia',
      company: sourceName,
      department: 'Facultad de Educación',
      description: 'Se busca docente con mención en biología',
      location: 'Santiago',
      region: 'Metropolitana',
      applyUrl: 'https://example.cl/hist',
    });
    ids.fis = await insertJob({
      externalId: 'fis',
      title: 'Profesor de Física',
      company: sourceName,
      department: 'Facultad de Ciencias',
      description: 'Física general',
      location: 'Santiago',
      region: 'Metropolitana',
      applyUrl: 'https://example.cl/fis',
    });
    ids.info = await insertJob({
      externalId: 'info',
      title: 'Coordinador de Informática',
      company: sourceName,
      department: 'Tecnología',
      description: 'Gestión de sistemas',
      location: 'Santiago',
      region: 'Metropolitana',
      applyUrl: 'https://example.cl/info',
    });
  });

  afterAll(async () => {
    await db
      .delete(schema.jobs)
      .where(inArray(schema.jobs.sourceId, [sourceId, otherSourceId]));
    await db
      .delete(schema.sources)
      .where(inArray(schema.sources.id, [sourceId, otherSourceId]));
    await client.end();
  });

  it('exige todos los términos y ordena título/departamento sobre descripción', async () => {
    const profes = await repo.findAll({ q: 'profesor biologia' }, 1, 50);
    expect(profes.items.map((item) => item.id)).toEqual([
      ids.bio,
      ids.hist,
    ]);

    const soloUno = await repo.findAll({ q: 'profesor fisica' }, 1, 50);
    expect(soloUno.items.map((item) => item.id)).toEqual([ids.fis]);
  });

  it('encuentra sinónimos y palabras parciales por subcadena', async () => {
    const synonym = await repo.findAll({ q: 'computacion' }, 1, 50);
    expect(synonym.items.map((item) => item.id)).toContain(ids.info);

    const partial = await repo.findAll({ q: 'formát' }, 1, 50);
    expect(partial.items.map((item) => item.id)).toEqual([ids.info]);
  });

  it('detecta duplicados por huella/URL, oculta el duplicado y promueve si cae el canónico', async () => {
    // Misma vacante publicada en otra fuente (mismo título, institución y ciudad).
    await repo.upsert(
      otherSourceId,
      'dup-bio',
      {
        title: 'Profesor de Biología',
        company: sourceName,
        location: 'Santiago, Metropolitana',
        region: 'Metropolitana',
        applyUrl: 'https://otro.cl/apply?utm_source=portal',
      },
      { sourceName },
    );
    await repo.reconcileDuplicates();

    const [dup] = await db
      .select({ id: schema.jobs.id, canonicalJobId: schema.jobs.canonicalJobId })
      .from(schema.jobs)
      .where(eq(schema.jobs.externalId, 'dup-bio'));
    expect(dup.canonicalJobId).toBe(ids.bio);

    const visible = await repo.findAll({ q: 'profesor biologia' }, 1, 50);
    expect(visible.items.map((item) => item.id)).not.toContain(dup.id);
    expect(visible.meta.total).toBe(2);

    // Si el canónico desaparece, el duplicado activo pasa a ser visible.
    await db
      .update(schema.jobs)
      .set({ isActive: false })
      .where(eq(schema.jobs.id, ids.bio));
    await repo.reconcileDuplicates();
    const [promoted] = await db
      .select({ canonicalJobId: schema.jobs.canonicalJobId })
      .from(schema.jobs)
      .where(eq(schema.jobs.id, dup.id));
    expect(promoted.canonicalJobId).toBeNull();
    const after = await repo.findAll({ q: 'profesor biologia' }, 1, 50);
    expect(after.items.map((item) => item.id)).toContain(dup.id);

    // Restaurar para no afectar otras pruebas.
    await db
      .update(schema.jobs)
      .set({ isActive: true })
      .where(eq(schema.jobs.id, ids.bio));
    await repo.reconcileDuplicates();
  });

  it('desactiva ofertas que no aparecieron en la corrida exitosa', async () => {
    const seenBefore = new Date();
    const seenAfter = new Date(seenBefore.getTime() + 60_000);
    // Todas las ofertas actuales de la fuente se marcan como vistas en esta
    // corrida, salvo `fis`, que simula haber desaparecido del origen.
    await db
      .update(schema.jobs)
      .set({ scrapedAt: seenAfter })
      .where(eq(schema.jobs.sourceId, sourceId));
    await db
      .update(schema.jobs)
      .set({ scrapedAt: new Date(seenBefore.getTime() - 60_000) })
      .where(eq(schema.jobs.id, ids.fis));

    const created = await repo.upsert(
      sourceId,
      'nueva',
      {
        title: 'Nueva oferta',
        company: sourceName,
        location: 'Santiago',
        region: 'Metropolitana',
        applyUrl: 'https://example.cl/nueva',
      },
      { sourceName },
    );
    expect(created.scrapedAt.getTime()).toBe(created.updatedAt.getTime());
    expect(created.scrapedAt.getTime()).toBeGreaterThanOrEqual(
      seenBefore.getTime(),
    );

    const deactivated = await repo.deactivateMissingForSource(
      sourceId,
      seenBefore,
      new Date(),
    );
    expect(deactivated).toBe(1);
    const [oldJob] = await db
      .select({ isActive: schema.jobs.isActive })
      .from(schema.jobs)
      .where(eq(schema.jobs.id, ids.fis));
    const [newJob] = await db
      .select({ isActive: schema.jobs.isActive })
      .from(schema.jobs)
      .where(eq(schema.jobs.externalId, 'nueva'));
    expect(oldJob.isActive).toBe(false);
    expect(newJob.isActive).toBe(true);

    await db
      .update(schema.jobs)
      .set({ isActive: true })
      .where(eq(schema.jobs.id, ids.fis));
  });

  it('guardar una oferta calcula las huellas de deduplicación', async () => {
    const saved = await repo.upsert(
      sourceId,
      'keys-check',
      {
        title: 'Profesor de Química',
        company: sourceName,
        location: 'Valparaíso',
        region: 'Valparaíso',
        applyUrl: 'https://Example.cl/quimica/?utm_source=x',
      },
      { sourceName },
    );
    expect(saved.dedupeKey).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.applyUrlKey).toMatch(/^[0-9a-f]{64}$/);
  });
});
