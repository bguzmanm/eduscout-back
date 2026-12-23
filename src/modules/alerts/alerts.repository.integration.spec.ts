import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '../../db/schema';
import {
  AlertsRepository,
  type AlertMatchCriteria,
} from './alerts.repository';

/**
 * Pruebas contra Postgres real del matching de alertas. Se omiten si no hay
 * TEST_DATABASE_URL (en CI apunta al Postgres efímero ya migrado).
 */
const testUrl = process.env.TEST_DATABASE_URL;
const describeDb = testUrl ? describe : describe.skip;

function criteria(overrides: Partial<AlertMatchCriteria> = {}): AlertMatchCriteria {
  return { keywords: [], regions: [], jobTypes: [], categories: [], ...overrides };
}

describeDb('AlertsRepository.findMatchingJobIds (Postgres)', () => {
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: AlertsRepository;

  let sourceAId = 0;
  let sourceBId = 0;
  let candidateId = 0;
  let alertId = 0;
  const jobIds: Record<string, number> = {};

  beforeAll(async () => {
    client = postgres(testUrl!);
    db = drizzle(client, { schema });
    repo = new AlertsRepository(db as never);

    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const [sourceA] = await db
      .insert(schema.sources)
      .values({
        name: `Universidad Andina ${suffix}`,
        slug: `it-alerts-a-${suffix}`,
        baseUrl: 'https://example.cl',
        scraperType: 'html',
        category: 'universidad_publica',
      })
      .returning();
    const [sourceB] = await db
      .insert(schema.sources)
      .values({
        name: `Instituto Profesional ${suffix}`,
        slug: `it-alerts-b-${suffix}`,
        baseUrl: 'https://example.cl',
        scraperType: 'html',
        category: 'instituto_profesional',
      })
      .returning();
    sourceAId = sourceA.id;
    sourceBId = sourceB.id;

    const insertJob = async (values: Partial<typeof schema.jobs.$inferInsert> & { externalId: string }) => {
      const [row] = await db
        .insert(schema.jobs)
        .values({ ...values, applyUrl: 'https://example.cl/oferta' } as typeof schema.jobs.$inferInsert)
        .returning({ id: schema.jobs.id });
      return row.id;
    };

    jobIds.info = await insertJob({
      sourceId: sourceAId,
      externalId: 'info',
      title: 'Profesor de Informática',
      description: 'Docencia en pregrado',
      region: 'Metropolitana',
      jobType: 'Jornada Completa',
    });
    // Duplicado de `info`: no debe generar matches de alerta.
    jobIds.dup = await insertJob({
      sourceId: sourceBId,
      externalId: 'dup',
      title: 'Profesor de Informática',
      description: 'Docencia en pregrado',
      region: 'Metropolitana',
      jobType: 'Jornada Completa',
      canonicalJobId: jobIds.info,
    });
    jobIds.desc = await insertJob({
      sourceId: sourceAId,
      externalId: 'desc',
      title: 'Docente de Programación',
      description: 'Se requiere manejo de informática educativa',
      region: 'Biobío',
      jobType: 'Media Jornada',
    });
    jobIds.other = await insertJob({
      sourceId: sourceBId,
      externalId: 'other',
      title: 'Ingeniero de Software',
      description: 'Desarrollo en tecnología',
      region: 'Valparaíso',
      jobType: 'Part Time',
    });
    jobIds.inactive = await insertJob({
      sourceId: sourceAId,
      externalId: 'inactive',
      title: 'Profesor de Informática',
      region: 'Metropolitana',
      jobType: 'Jornada Completa',
      isActive: false,
    });
    jobIds.old = await insertJob({
      sourceId: sourceAId,
      externalId: 'old',
      title: 'Profesor de Física',
      region: 'Metropolitana',
      jobType: 'Por Horas',
      createdAt: new Date('2020-01-01T00:00:00Z'),
    });

    const [candidate] = await db
      .insert(schema.candidates)
      .values({
        name: 'Test Alertas',
        email: `it-alerts-${suffix}@example.cl`,
        passwordHash: 'x',
      })
      .returning({ id: schema.candidates.id });
    candidateId = candidate.id;
    const [alert] = await db
      .insert(schema.alerts)
      .values({ candidateId, name: 'prueba' })
      .returning({ id: schema.alerts.id });
    alertId = alert.id;
  });

  afterAll(async () => {
    await db.delete(schema.candidates).where(eq(schema.candidates.id, candidateId));
    await db
      .delete(schema.jobs)
      .where(inArray(schema.jobs.sourceId, [sourceAId, sourceBId]));
    await db
      .delete(schema.sources)
      .where(inArray(schema.sources.id, [sourceAId, sourceBId]));
    await client.end();
  });

  it('matchea keyword sin acentos ni mayúsculas y excluye ofertas inactivas', async () => {
    const ids = await repo.findMatchingJobIds(criteria({ keywords: ['INFORMATICA'] }));
    expect(ids).toEqual([jobIds.info, jobIds.desc]);
  });

  it('busca keywords en la descripción y en el nombre de la institución', async () => {
    const inDescription = await repo.findMatchingJobIds(
      criteria({ keywords: ['educativa'] }),
    );
    expect(inDescription).toEqual([jobIds.desc]);

    const inSource = await repo.findMatchingJobIds(
      criteria({ keywords: ['Universidad Andina'] }),
    );
    expect(inSource).toEqual([jobIds.info, jobIds.desc, jobIds.old]);
  });

  it('trata una frase como OR de sus palabras', async () => {
    const ids = await repo.findMatchingJobIds(
      criteria({ keywords: ['profesor docente'] }),
    );
    expect(ids).toEqual([jobIds.info, jobIds.desc, jobIds.old]);
  });

  it('no calza con nada si la keyword es solo espacios o no aparece', async () => {
    expect(await repo.findMatchingJobIds(criteria({ keywords: ['   '] }))).toEqual([]);
    expect(
      await repo.findMatchingJobIds(
        criteria({ keywords: ['astronomia biologia marina'] }),
      ),
    ).toEqual([]);
  });

  it('filtra región y jornada por subcadena normalizada', async () => {
    expect(
      await repo.findMatchingJobIds(criteria({ regions: ['Biobío'] })),
    ).toEqual([jobIds.desc]);
    expect(
      await repo.findMatchingJobIds(criteria({ regions: ['Metropolitana'] })),
    ).toEqual([jobIds.info, jobIds.old]);
    expect(
      await repo.findMatchingJobIds(criteria({ regions: ['Metro'] })),
    ).toEqual([jobIds.info, jobIds.old]);
    expect(
      await repo.findMatchingJobIds(criteria({ jobTypes: ['Jornada completa'] })),
    ).toEqual([jobIds.info]);
  });

  it('filtra por categoría de institución y combina criterios con AND', async () => {
    expect(
      await repo.findMatchingJobIds(criteria({ categories: ['instituto_profesional'] })),
    ).toEqual([jobIds.other]);
    expect(
      await repo.findMatchingJobIds(
        criteria({ keywords: ['informática'], regions: ['Biobío'] }),
      ),
    ).toEqual([jobIds.desc]);
  });

  it('con `excludeAlertId` excluye las ofertas que ya tienen match para esa alerta', async () => {
    await repo.insertMatches(alertId, [jobIds.info]);
    expect(
      await repo.findMatchingJobIds(criteria({ keywords: ['INFORMATICA'] }), {
        excludeAlertId: alertId,
      }),
    ).toEqual([jobIds.desc]);
  });

  it('inserta matches sin duplicar y replaceMatches reemplaza los anteriores', async () => {
    expect(await repo.insertMatches(alertId, [jobIds.info, jobIds.desc])).toBe(1);
    expect(await repo.insertMatches(alertId, [jobIds.info, jobIds.desc])).toBe(0);

    const matches = await db
      .select({ jobId: schema.alertMatches.jobId })
      .from(schema.alertMatches)
      .where(eq(schema.alertMatches.alertId, alertId));
    expect(matches.map((m) => m.jobId).sort((a, b) => a - b)).toEqual(
      [jobIds.info, jobIds.desc].sort((a, b) => a - b),
    );

    expect(await repo.replaceMatches(alertId, [jobIds.info])).toBe(1);
    const replaced = await db
      .select({ jobId: schema.alertMatches.jobId })
      .from(schema.alertMatches)
      .where(eq(schema.alertMatches.alertId, alertId));
    expect(replaced.map((m) => m.jobId)).toEqual([jobIds.info]);

    expect(await repo.replaceMatches(alertId, [])).toBe(0);
    const emptied = await db
      .select({ jobId: schema.alertMatches.jobId })
      .from(schema.alertMatches)
      .where(eq(schema.alertMatches.alertId, alertId));
    expect(emptied).toEqual([]);
  });
});
