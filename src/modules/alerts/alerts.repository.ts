import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNull,
  notExists,
  or,
  sql,
  SQL,
} from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DRIZZLE_PROVIDER } from '../database/database.module';
import * as schema from '../../db/schema';
import { buildJobKeywordCondition } from '../../common/db/job-keyword-condition';
import {
  escapeLikePattern,
  normalizeSearchText,
  splitSearchKeywords,
} from '../../common/utils/text';

export interface AlertCriteria {
  name?: string;
  keywords?: string[];
  regions?: string[];
  jobTypes?: string[];
  categories?: string[];
  isActive?: boolean;
}

/** Criterios que definen qué ofertas calzan con una alerta. */
export interface AlertMatchCriteria {
  keywords: string[];
  regions: string[];
  jobTypes: string[];
  categories: string[];
}

/** Cantidad máxima de filas por INSERT al guardar matches. */
const MATCH_INSERT_BATCH_SIZE = 500;

function likePattern(value: string): string {
  return `%${escapeLikePattern(value)}%`;
}

/**
 * Condiciones SQL equivalentes al matching de alertas (mismas reglas que la
 * búsqueda libre): keywords como OR de términos sin acentos ni mayúsculas,
 * región y jornada por subcadena, categoría exacta. El filtrado ocurre en
 * Postgres para no cargar todas las ofertas activas en memoria.
 */
export function buildAlertMatchConditions(
  alert: AlertMatchCriteria,
): SQL[] {
  const conditions: SQL[] = [];

  if (alert.keywords.length > 0) {
    // Cada keyword aporta sus palabras como alternativas (OR).
    const terms = [...new Set(alert.keywords.flatMap(splitSearchKeywords))];
    const keywordCondition = buildJobKeywordCondition(terms);
    conditions.push(keywordCondition ?? sql`false`);
  }

  if (alert.regions.length > 0) {
    conditions.push(
      or(
        ...alert.regions.map((region) => {
          const pattern = likePattern(normalizeSearchText(region));
          return sql`unaccent(coalesce(${schema.jobs.region}, '')) ilike ${pattern}`;
        }),
      )!,
    );
  }

  if (alert.jobTypes.length > 0) {
    conditions.push(
      or(
        ...alert.jobTypes.map((jobType) => {
          const pattern = likePattern(normalizeSearchText(jobType));
          return sql`unaccent(coalesce(${schema.jobs.jobType}, '')) ilike ${pattern}`;
        }),
      )!,
    );
  }

  if (alert.categories.length > 0) {
    conditions.push(inArray(schema.sources.category, alert.categories));
  }

  return conditions;
}

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
}

@Injectable()
export class AlertsRepository {
  constructor(
    @Inject(DRIZZLE_PROVIDER)
    private readonly db: PostgresJsDatabase<typeof schema>,
  ) {}

  async create(
    candidateId: number,
    data: Omit<AlertCriteria, 'isActive'>,
  ) {
    const [alert] = await this.db
      .insert(schema.alerts)
      .values({
        candidateId,
        name: data.name!,
        keywords: data.keywords ?? [],
        regions: data.regions ?? [],
        jobTypes: data.jobTypes ?? [],
        categories: data.categories ?? [],
      })
      .returning();
    return alert;
  }

  async findByCandidate(candidateId: number) {
    const alerts = await this.db.query.alerts.findMany({
      where: eq(schema.alerts.candidateId, candidateId),
      orderBy: (a, { desc }) => [desc(a.createdAt)],
    });

    if (alerts.length === 0) return [];

    const counts = await this.db
      .select({
        alertId: schema.alertMatches.alertId,
        matchCount: count(),
      })
      .from(schema.alertMatches)
      .where(inArray(schema.alertMatches.alertId, alerts.map((a) => a.id)))
      .groupBy(schema.alertMatches.alertId);

    const countByAlert = new Map(
      counts.map((c) => [c.alertId, Number(c.matchCount)]),
    );

    return alerts.map((alert) => ({
      ...alert,
      matchCount: countByAlert.get(alert.id) ?? 0,
    }));
  }

  async findForCandidate(alertId: number, candidateId: number) {
    const alert = await this.db.query.alerts.findFirst({
      where: and(
        eq(schema.alerts.id, alertId),
        eq(schema.alerts.candidateId, candidateId),
      ),
    });
    if (!alert) {
      throw new NotFoundException('Alerta no encontrada');
    }

    const [countRow] = await this.db
      .select({ matchCount: count() })
      .from(schema.alertMatches)
      .where(eq(schema.alertMatches.alertId, alertId));

    return {
      ...alert,
      matchCount: Number(countRow?.matchCount ?? 0),
    };
  }

  async update(
    alertId: number,
    candidateId: number,
    data: AlertCriteria,
  ) {
    const [updated] = await this.db
      .update(schema.alerts)
      .set({
        name: data.name,
        keywords: data.keywords,
        regions: data.regions,
        jobTypes: data.jobTypes,
        categories: data.categories,
        isActive: data.isActive,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(schema.alerts.id, alertId),
          eq(schema.alerts.candidateId, candidateId),
        ),
      )
      .returning();

    if (!updated) {
      throw new NotFoundException('Alerta no encontrada');
    }
    return updated;
  }

  async delete(alertId: number, candidateId: number): Promise<boolean> {
    const [deleted] = await this.db
      .delete(schema.alerts)
      .where(
        and(
          eq(schema.alerts.id, alertId),
          eq(schema.alerts.candidateId, candidateId),
        ),
      )
      .returning();
    return Boolean(deleted);
  }

  async findMatches(alertId: number, candidateId: number) {
    await this.findForCandidate(alertId, candidateId);

    return this.db.query.alertMatches.findMany({
      where: eq(schema.alertMatches.alertId, alertId),
      orderBy: (m, { desc }) => [desc(m.matchedAt)],
      with: { job: { with: { source: true } } },
    });
  }

  async findActiveAlerts() {
    return this.db.query.alerts.findMany({
      where: eq(schema.alerts.isActive, true),
    });
  }

  /**
   * IDs de ofertas activas y canónicas que calzan con la alerta, resueltos en SQL.
   * Si se indica `excludeAlertId`, descarta las ofertas que ya tienen un match
   * para esa alerta (evita repetir avisos y evita INSERT con conflicto).
   */
  async findMatchingJobIds(
    alert: AlertMatchCriteria,
    options: { excludeAlertId?: number } = {},
  ): Promise<number[]> {
    const conditions = [
      eq(schema.jobs.isActive, true),
      // Solo la oferta canónica del grupo de duplicados genera matches.
      isNull(schema.jobs.canonicalJobId),
      ...(options.excludeAlertId !== undefined
        ? [
            notExists(
              this.db
                .select({ one: sql`1` })
                .from(schema.alertMatches)
                .where(
                  and(
                    eq(schema.alertMatches.alertId, options.excludeAlertId),
                    eq(schema.alertMatches.jobId, schema.jobs.id),
                  ),
                ),
            ),
          ]
        : []),
      ...buildAlertMatchConditions(alert),
    ];

    const rows = await this.db
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .leftJoin(schema.sources, eq(schema.jobs.sourceId, schema.sources.id))
      .where(and(...conditions))
      .orderBy(asc(schema.jobs.id));

    return rows.map((row) => row.id);
  }

  async replaceMatches(
    alertId: number,
    jobIds: number[],
  ): Promise<number> {
    return this.db.transaction(async (tx) => {
      await tx
        .delete(schema.alertMatches)
        .where(eq(schema.alertMatches.alertId, alertId));

      return this.insertMatchBatches(tx, alertId, jobIds, new Date());
    });
  }

  async insertMatches(
    alertId: number,
    jobIds: number[],
  ): Promise<number> {
    return this.insertMatchBatches(this.db, alertId, jobIds);
  }

  private async insertMatchBatches(
    executor: Pick<PostgresJsDatabase<typeof schema>, 'insert'>,
    alertId: number,
    jobIds: number[],
    notifiedAt?: Date,
  ): Promise<number> {
    let inserted = 0;
    for (const batch of chunk(jobIds, MATCH_INSERT_BATCH_SIZE)) {
      const rows = await executor
        .insert(schema.alertMatches)
        .values(
          batch.map((jobId) => ({
            alertId,
            jobId,
            ...(notifiedAt ? { notifiedAt } : {}),
          })),
        )
        .onConflictDoNothing()
        .returning({ id: schema.alertMatches.id });
      inserted += rows.length;
    }
    return inserted;
  }

  async markNotifiedByAlert(alertId: number): Promise<void> {
    await this.db
      .update(schema.alertMatches)
      .set({ notifiedAt: new Date() })
      .where(eq(schema.alertMatches.alertId, alertId));
  }

  async findUnnotifiedMatches() {
    const matches = await this.db.query.alertMatches.findMany({
      where: isNull(schema.alertMatches.notifiedAt),
      with: {
        // `cvData` se excluye: el notificador solo usa nombre, correo y canales.
        alert: { with: { candidate: { columns: { cvData: false } } } },
        job: { with: { source: true } },
      },
      orderBy: (m, { asc }) => [asc(m.matchedAt)],
    });

    return matches.filter(
      (m) =>
        m.alert.isActive &&
        m.job.isActive &&
        !m.job.canonicalJobId,
    );
  }

  async markNotified(matchIds: number[]): Promise<void> {
    if (matchIds.length === 0) return;
    await this.db
      .update(schema.alertMatches)
      .set({ notifiedAt: new Date() })
      .where(inArray(schema.alertMatches.id, matchIds));
  }
}