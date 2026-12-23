import { Inject, Injectable } from '@nestjs/common';
import { DRIZZLE_PROVIDER } from '../../database/database.module';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as schema from '../../../db/schema';
import {
  and,
  eq,
  ilike,
  inArray,
  gte,
  lt,
  count,
  isNotNull,
  isNull,
  sql,
  SQL,
  desc,
  getTableColumns,
} from 'drizzle-orm';
import { buildJobSearchCondition } from '../../../common/db/job-search';
import {
  buildApplyUrlKey,
  buildJobDedupeKey,
  resolveCanonicalJobIds,
} from '../../../common/utils/job-dedupe';
import { REGIONS, normalizeRegion } from '../../../common/utils/regions';
import {
  escapeLikePattern,
  normalizeRichText,
  normalizeText,
} from '../../../common/utils/text';

/** Columnas de texto de una línea que los adapters scrapean con espacios raros. */
const SINGLE_LINE_FIELDS = [
  'title',
  'company',
  'department',
  'location',
  'streetAddress',
  'jobType',
  'salaryRange',
  'postalCode',
] as const;

/** Columnas con HTML y saltos de línea que hay que preservar. */
const RICH_TEXT_FIELDS = ['description', 'requirements'] as const;

type JobInput = Partial<typeof schema.jobs.$inferInsert>;

function sanitizeJobText(data: JobInput): JobInput {
  const sanitized: Record<string, unknown> = { ...data };

  for (const field of SINGLE_LINE_FIELDS) {
    if (data[field] === undefined) continue;
    // Si el adapter mandó solo espacios se conserva tal cual: `title` es NOT
    // NULL y no corresponde inventar un valor desde la capa de saneo.
    const value = normalizeText(data[field]);
    sanitized[field] = value ?? data[field];
  }

  for (const field of RICH_TEXT_FIELDS) {
    if (data[field] === undefined) continue;
    sanitized[field] = normalizeRichText(data[field]) ?? null;
  }

  return sanitized as JobInput;
}

type JobWithSource = typeof schema.jobs.$inferSelect & {
  source: typeof schema.sources.$inferSelect | null;
};

export interface JobsFilters {
  q?: string;
  sourceSlug?: string;
  region?: string;
  jobType?: string;
  fromDate?: string;
  category?: string;
}

@Injectable()
export class JobsRepository {
  constructor(
    @Inject(DRIZZLE_PROVIDER)
    private readonly db: PostgresJsDatabase<typeof schema>,
  ) {}

  async findAll(
    filters: JobsFilters,
    page = 1,
    limit = 20,
  ): Promise<{ items: JobWithSource[]; meta: { page: number; limit: number; total: number; totalPages: number } }> {
    const offset = (page - 1) * limit;
    const { conditions, rank } = this.buildFilterConditions(filters);
    const visible = and(
      eq(schema.jobs.isActive, true),
      isNull(schema.jobs.canonicalJobId),
    );

    if (conditions.length === 0) {
      const items = await this.db.query.jobs.findMany({
        limit,
        offset,
        where: visible,
        orderBy: (j, { desc }) => [desc(j.scrapedAt), desc(j.publishedAt)],
        with: { source: true },
      });
      const [{ count: total }] = await this.db
        .select({ count: count() })
        .from(schema.jobs)
        .where(visible);
      return {
        items,
        meta: {
          page,
          limit,
          total: Number(total),
          totalPages: Math.ceil(Number(total) / limit),
        },
      };
    }

    const where = and(visible, ...conditions);
    const [results, [{ count: total }]] = await Promise.all([
      this.db
        .select()
        .from(schema.jobs)
        .leftJoin(
          schema.sources,
          eq(schema.jobs.sourceId, schema.sources.id),
        )
        .where(where)
        .orderBy(
          ...(rank
            ? [desc(rank), desc(schema.jobs.scrapedAt), desc(schema.jobs.publishedAt)]
            : [desc(schema.jobs.scrapedAt), desc(schema.jobs.publishedAt)]),
        )
        .limit(limit)
        .offset(offset),
      this.db
        .select({ count: count() })
        .from(schema.jobs)
        .leftJoin(
          schema.sources,
          eq(schema.jobs.sourceId, schema.sources.id),
        )
        .where(where),
    ]);

    return {
      items: results.map((r) => ({ ...r.jobs, source: r.sources })),
      meta: {
        page,
        limit,
        total: Number(total),
        totalPages: Math.ceil(Number(total) / limit),
      },
    };
  }

  async findById(id: number) {
    return this.db.query.jobs.findFirst({
      where: eq(schema.jobs.id, id),
      with: { source: true },
    });
  }

  async upsert(
    sourceId: number,
    externalId: string,
    data: JobInput,
    options: { sourceName?: string } = {},
  ): Promise<typeof schema.jobs.$inferSelect & { isNew: boolean }> {
    const clean = sanitizeJobText(data);

    // Los adapters scrapean la región como texto libre: se canoniza aquí, que
    // es el único punto por donde entran ofertas. Si el adapter no la informa
    // (undefined) no se toca la que ya tuviera la oferta. Cuando falta o no es
    // reconocible, se intenta deducir de la ubicación (p. ej. "La Serena");
    // la región explícita siempre manda porque una sede puede llamarse como
    // otra ciudad (p. ej. "Sede San Carlos" de Duoc está en Las Condes).
    let region =
      clean.region === undefined ? undefined : normalizeRegion(clean.region);
    if (!region && clean.location !== undefined) {
      region = normalizeRegion(clean.location) ?? region;
    }

    const payload = { ...clean, region };
    const dedupeKey = buildJobDedupeKey({
      title: String(payload.title ?? ''),
      company: payload.company,
      location: payload.location,
      region: payload.region,
      sourceName: options.sourceName,
    });
    const applyUrlKey = buildApplyUrlKey(payload.applyUrl);
    const payloadWithKeys = { ...payload, dedupeKey, applyUrlKey };
    const now = new Date();

    // Una sola consulta por oferta: inserta o actualiza según la unique
    // (source_id, external_id). `xmax = 0` es true solo cuando la fila se
    // insertó; en un ON CONFLICT DO UPDATE trae el xid de la transacción.
    // Se usa el mismo `now` de JS en INSERT y UPDATE para evitar desfases de
    // reloj entre `eduscout-app` y `eduscout-db` al evaluar `deactivateMissingForSource`.
    const [saved] = await this.db
      .insert(schema.jobs)
      .values({
        sourceId,
        externalId,
        ...payloadWithKeys,
        scrapedAt: now,
        updatedAt: now,
      } as typeof schema.jobs.$inferInsert)
      .onConflictDoUpdate({
        target: [schema.jobs.sourceId, schema.jobs.externalId],
        set: { ...payloadWithKeys, scrapedAt: now, updatedAt: now },
      })
      .returning({
        ...getTableColumns(schema.jobs),
        isNew: sql<boolean>`(xmax = 0)`,
      });

    return saved;
  }

  /**
   * Desactiva las ofertas cuya fecha límite ya pasó. Google penaliza los
   * JobPosting vencidos, por eso se ejecuta al terminar cada scraping.
   */
  async deactivateExpired(now: Date = new Date()): Promise<number> {
    const deactivated = await this.db
      .update(schema.jobs)
      .set({ isActive: false, updatedAt: now })
      .where(
        and(eq(schema.jobs.isActive, true), lt(schema.jobs.deadline, now)),
      )
      .returning({ id: schema.jobs.id });

    return deactivated.length;
  }

  /**
   * Desactiva ofertas de una fuente que ya no aparecieron en una corrida
   * exitosa (sin fecha límite, antes quedaban activas para siempre).
   */
  async deactivateMissingForSource(
    sourceId: number,
    seenBefore: Date,
    now: Date = new Date(),
  ): Promise<number> {
    const deactivated = await this.db
      .update(schema.jobs)
      .set({ isActive: false, updatedAt: now })
      .where(
        and(
          eq(schema.jobs.sourceId, sourceId),
          eq(schema.jobs.isActive, true),
          lt(schema.jobs.scrapedAt, seenBefore),
        ),
      )
      .returning({ id: schema.jobs.id });

    return deactivated.length;
  }

  /**
   * Recalcula qué oferta es la canónica de cada grupo de duplicados. Agrupa
   * por huella (título + institución + ciudad) y por URL normalizada, elige el
   * menor ID del grupo y apunta las demás ofertas a él.
   */
  async reconcileDuplicates(now: Date = new Date()): Promise<number> {
    return this.db.transaction(async (tx) => {
      const active = await tx
        .select({
          id: schema.jobs.id,
          sourceId: schema.jobs.sourceId,
          dedupeKey: schema.jobs.dedupeKey,
          applyUrlKey: schema.jobs.applyUrlKey,
          canonicalJobId: schema.jobs.canonicalJobId,
        })
        .from(schema.jobs)
        .where(eq(schema.jobs.isActive, true));

      const canonicalByJob = resolveCanonicalJobIds(active);
      let changed = 0;

      for (const row of active) {
        const canonicalId = canonicalByJob.get(row.id) ?? row.id;
        const desired = canonicalId === row.id ? null : canonicalId;
        if (row.canonicalJobId === desired) continue;
        await tx
          .update(schema.jobs)
          .set({ canonicalJobId: desired, updatedAt: now })
          .where(eq(schema.jobs.id, row.id));
        changed++;
      }

      const cleared = await tx
        .update(schema.jobs)
        .set({ canonicalJobId: null, updatedAt: now })
        .where(
          and(
            eq(schema.jobs.isActive, false),
            isNotNull(schema.jobs.canonicalJobId),
          ),
        )
        .returning({ id: schema.jobs.id });

      return changed + cleared.length;
    });
  }

  async getStats() {
    const visible = and(
      eq(schema.jobs.isActive, true),
      isNull(schema.jobs.canonicalJobId),
    );

    const totalResult = await this.db
      .select({ count: count() })
      .from(schema.jobs)
      .where(visible);

    const activeSourcesResult = await this.db
      .select({ count: count() })
      .from(schema.sources)
      .where(eq(schema.sources.isActive, true));

    const bySource = await this.db
      .select({
        source: schema.sources.slug,
        count: count(),
      })
      .from(schema.jobs)
      .leftJoin(schema.sources, eq(schema.jobs.sourceId, schema.sources.id))
      .where(visible)
      .groupBy(schema.sources.slug);

    const byRegion = await this.db
      .select({
        region: schema.jobs.region,
        count: count(),
      })
      .from(schema.jobs)
      .where(
        and(
          visible,
          isNotNull(schema.jobs.region),
          inArray(schema.jobs.region, [...REGIONS]),
        ),
      )
      .groupBy(schema.jobs.region);

    return {
      totalActive: Number(totalResult[0]?.count ?? 0),
      activeSources: Number(activeSourcesResult[0]?.count ?? 0),
      bySource: bySource.map((r) => ({
        source: r.source ?? 'desconocido',
        count: Number(r.count),
      })),
      byRegion: byRegion.map((r) => ({
        region: r.region ?? 'desconocido',
        count: Number(r.count),
      })),
    };
  }

  private buildFilterConditions(filters: JobsFilters): {
    conditions: SQL[];
    rank: SQL | null;
  } {
    const conditions: SQL[] = [];
    let rank: SQL | null = null;

    if (filters.q) {
      const search = buildJobSearchCondition(filters.q);
      if (search.condition) conditions.push(search.condition);
      rank = search.rank;
    }

    if (filters.sourceSlug) {
      conditions.push(eq(schema.sources.slug, filters.sourceSlug));
    }

    if (filters.category) {
      conditions.push(eq(schema.sources.category, filters.category));
    }

    if (filters.region) {
      // Las regiones canónicas, alias y ciudades se normalizan a una de las 16
      // regiones de `jobs.region` y se filtran por igualdad (usa el índice).
      // Texto no reconocido (p. ej. una región parcial como "Metro") conserva
      // el comportamiento histórico de subcadena.
      const region = normalizeRegion(filters.region);
      conditions.push(
        region
          ? eq(schema.jobs.region, region)
          : ilike(
              schema.jobs.region,
              `%${escapeLikePattern(filters.region)}%`,
            ),
      );
    }

    if (filters.jobType) {
      conditions.push(ilike(schema.jobs.jobType, `%${filters.jobType}%`));
    }

    if (filters.fromDate) {
      conditions.push(gte(schema.jobs.publishedAt, new Date(filters.fromDate)));
    }

    return { conditions, rank };
  }
}
