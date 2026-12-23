import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '../../db/schema';
import { AlertsRepository } from './alerts.repository';
import { AlertMatchingService } from './alert-matching.service';

/**
 * Pruebas contra Postgres real del ciclo de alertas entre varias corridas:
 * nuevas ofertas, ofertas existentes que cambian y matches ya notificados.
 * Se omiten si no hay TEST_DATABASE_URL.
 */
const testUrl = process.env.TEST_DATABASE_URL;
const describeDb = testUrl ? describe : describe.skip;

describeDb('AlertMatchingService.matchNewJobs (Postgres)', () => {
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: AlertsRepository;
  let matching: AlertMatchingService;

  let sourceId = 0;
  let candidateId = 0;
  let oldJobId = 0;
  let changedJobId = 0;

  beforeAll(async () => {
    client = postgres(testUrl!);
    db = drizzle(client, { schema });
    repo = new AlertsRepository(db as never);
    matching = new AlertMatchingService(repo);

    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const [source] = await db
      .insert(schema.sources)
      .values({
        name: `Universidad Ciclo ${suffix}`,
        slug: `it-cycle-${suffix}`,
        baseUrl: 'https://example.cl',
        scraperType: 'html',
        category: 'universidad_publica',
      })
      .returning({ id: schema.sources.id });
    sourceId = source.id;

    const [candidate] = await db
      .insert(schema.candidates)
      .values({
        name: 'Test Ciclo Alertas',
        email: `it-cycle-${suffix}@example.cl`,
        passwordHash: 'x',
        emailVerifiedAt: new Date(),
        unsubscribeToken: `cycle-${suffix}`,
      })
      .returning({ id: schema.candidates.id });
    candidateId = candidate.id;

    const oldSeen = new Date('2020-01-01T00:00:00Z');
    const [oldJob] = await db
      .insert(schema.jobs)
      .values({
        sourceId,
        externalId: 'old-matching',
        title: 'Profesor de Informática',
        applyUrl: 'https://example.cl/old-matching',
        createdAt: oldSeen,
        scrapedAt: oldSeen,
      })
      .returning({ id: schema.jobs.id });
    oldJobId = oldJob.id;

    const [changedJob] = await db
      .insert(schema.jobs)
      .values({
        sourceId,
        externalId: 'changed-title',
        title: 'Ingeniero de Software',
        applyUrl: 'https://example.cl/changed-title',
        createdAt: oldSeen,
        scrapedAt: oldSeen,
      })
      .returning({ id: schema.jobs.id });
    changedJobId = changedJob.id;

    const alert = await repo.create(candidateId, {
      name: 'Docencia informática',
      keywords: ['informática'],
    });

    // Al crear la alerta se cargan los matches vigentes y se marcan notificados.
    expect(await matching.matchAlert(alert)).toBe(1);
    await repo.markNotifiedByAlert(alert.id);
  });

  afterAll(async () => {
    await db
      .delete(schema.candidates)
      .where(eq(schema.candidates.id, candidateId));
    await db.delete(schema.jobs).where(eq(schema.jobs.sourceId, sourceId));
    await db.delete(schema.sources).where(eq(schema.sources.id, sourceId));
    await client.end();
  });

  const pendingForCandidate = async () => {
    const all = await repo.findUnnotifiedMatches();
    return all.filter((match) => match.alert.candidate.id === candidateId);
  };

  it('genera matches nuevos en corridas consecutivas sin repetir los ya notificados', async () => {
    const [firstNew] = await db
      .insert(schema.jobs)
      .values({
        sourceId,
        externalId: 'new-run-1',
        title: 'Docente de Informática',
        applyUrl: 'https://example.cl/new-run-1',
      })
      .returning({ id: schema.jobs.id });

    expect(await matching.matchNewJobs()).toBe(1);
    let pending = await pendingForCandidate();
    expect(pending.map((match) => match.job.id)).toEqual([firstNew.id]);
    await repo.markNotified(pending.map((match) => match.id));
    expect(await pendingForCandidate()).toEqual([]);

    // Repetir el matching (o re-scrapear la oferta inicial) no repite matches.
    await db
      .update(schema.jobs)
      .set({ scrapedAt: new Date() })
      .where(eq(schema.jobs.id, oldJobId));
    expect(await matching.matchNewJobs()).toBe(0);

    const [secondNew] = await db
      .insert(schema.jobs)
      .values({
        sourceId,
        externalId: 'new-run-2',
        title: 'Profesor de Informática Educativa',
        applyUrl: 'https://example.cl/new-run-2',
      })
      .returning({ id: schema.jobs.id });

    expect(await matching.matchNewJobs()).toBe(1);
    pending = await pendingForCandidate();
    expect(pending.map((match) => match.job.id)).toEqual([secondNew.id]);
    await repo.markNotified(pending.map((match) => match.id));
  });

  it('evalúa una oferta existente que cambió y ahora calza con la alerta', async () => {
    await db
      .update(schema.jobs)
      .set({ title: 'Profesor de Informática y Programación' })
      .where(eq(schema.jobs.id, changedJobId));

    expect(await matching.matchNewJobs()).toBe(1);
    const pending = await pendingForCandidate();
    expect(pending.map((match) => match.job.id)).toEqual([changedJobId]);
    await repo.markNotified(pending.map((match) => match.id));
  });

  it('genera match si un duplicado pasa a ser canónico aunque no se haya re-scrapeado', async () => {
    const oldSeen = new Date('2020-01-01T00:00:00Z');
    const [promotedJob] = await db
      .insert(schema.jobs)
      .values({
        sourceId,
        externalId: 'promoted-canonical',
        title: 'Docente de Informática Avanzada',
        applyUrl: 'https://example.cl/promoted-canonical',
        canonicalJobId: oldJobId,
        scrapedAt: oldSeen,
      })
      .returning({ id: schema.jobs.id });

    expect(await matching.matchNewJobs()).toBe(0);

    await db
      .update(schema.jobs)
      .set({ canonicalJobId: null })
      .where(eq(schema.jobs.id, promotedJob.id));

    expect(await matching.matchNewJobs()).toBe(1);
    const pending = await pendingForCandidate();
    expect(pending.map((match) => match.job.id)).toEqual([promotedJob.id]);
    await repo.markNotified(pending.map((match) => match.id));
  });
});
