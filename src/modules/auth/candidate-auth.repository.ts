import { Inject, Injectable } from '@nestjs/common';
import { and, eq, getTableColumns, gt, isNull } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DRIZZLE_PROVIDER } from '../database/database.module';
import * as schema from '../../db/schema';

type CandidateRow = typeof schema.candidates.$inferSelect;
export type CandidateAuthRow = Omit<CandidateRow, 'cvData'>;
export type MagicLinkRow = typeof schema.candidateMagicLinks.$inferSelect;

const { cvData, ...CANDIDATE_COLUMNS } = getTableColumns(schema.candidates);
void cvData;

@Injectable()
export class CandidateAuthRepository {
  constructor(
    @Inject(DRIZZLE_PROVIDER)
    private readonly db: PostgresJsDatabase<typeof schema>,
  ) {}

  async findByEmail(email: string): Promise<CandidateAuthRow | undefined> {
    const [candidate] = await this.db
      .select(CANDIDATE_COLUMNS)
      .from(schema.candidates)
      .where(eq(schema.candidates.email, email))
      .limit(1);
    return candidate;
  }

  async findByGoogleSub(sub: string): Promise<CandidateAuthRow | undefined> {
    const [candidate] = await this.db
      .select(CANDIDATE_COLUMNS)
      .from(schema.candidates)
      .where(eq(schema.candidates.googleSub, sub))
      .limit(1);
    return candidate;
  }

  async create(data: {
    name: string;
    email: string;
    passwordHash: null;
    authProvider: 'google' | 'magic_link';
    googleSub?: string;
    emailVerifiedAt: Date;
    unsubscribeToken: string;
  }): Promise<CandidateAuthRow> {
    const [candidate] = await this.db
      .insert(schema.candidates)
      .values(data)
      .returning(CANDIDATE_COLUMNS);
    return candidate;
  }

  async update(
    id: number,
    data: Partial<typeof schema.candidates.$inferInsert>,
  ): Promise<CandidateAuthRow> {
    const [candidate] = await this.db
      .update(schema.candidates)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(schema.candidates.id, id))
      .returning(CANDIDATE_COLUMNS);
    return candidate;
  }

  async createMagicLink(data: {
    email: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.db.insert(schema.candidateMagicLinks).values(data);
  }

  /**
   * Consume el enlace de forma atómica: solo devuelve la fila si el hash
   * existe, no fue usado y aún no expiró. Evita reutilización concurrente.
   */
  async consumeMagicLink(
    tokenHash: string,
    now: Date,
  ): Promise<MagicLinkRow | undefined> {
    const [link] = await this.db
      .update(schema.candidateMagicLinks)
      .set({ usedAt: now })
      .where(
        and(
          eq(schema.candidateMagicLinks.tokenHash, tokenHash),
          isNull(schema.candidateMagicLinks.usedAt),
          gt(schema.candidateMagicLinks.expiresAt, now),
        ),
      )
      .returning();
    return link;
  }
}
