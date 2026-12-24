import { Inject, Injectable } from '@nestjs/common';
import { eq, getTableColumns, sql } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DRIZZLE_PROVIDER } from '../database/database.module';
import * as schema from '../../db/schema';

type CandidateRow = typeof schema.candidates.$inferSelect;

// Todas las columnas salvo `cvData`: el PDF no debe viajar en cada consulta.
const { cvData, ...CANDIDATE_COLUMNS } = getTableColumns(schema.candidates);
void cvData;

export type CandidateWithoutCv = Omit<CandidateRow, 'cvData'>;

export interface CandidateCvRow {
  cvFileName: string | null;
  cvMimeType: string | null;
  cvSizeBytes: number | null;
  cvData: Uint8Array | null;
}

export interface CvFile {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  data: Buffer;
}

@Injectable()
export class CandidatesRepository {
  constructor(
    @Inject(DRIZZLE_PROVIDER)
    private readonly db: PostgresJsDatabase<typeof schema>,
  ) {}

  private async findOne(
    where: ReturnType<typeof eq>,
  ): Promise<CandidateWithoutCv | undefined> {
    const [candidate] = await this.db
      .select(CANDIDATE_COLUMNS)
      .from(schema.candidates)
      .where(where)
      .limit(1);
    return candidate;
  }

  async findByEmail(email: string): Promise<CandidateWithoutCv | undefined> {
    return this.findOne(eq(schema.candidates.email, email));
  }

  async findById(id: number): Promise<CandidateWithoutCv | undefined> {
    return this.findOne(eq(schema.candidates.id, id));
  }

  async findByResetTokenHash(
    resetTokenHash: string,
  ): Promise<CandidateWithoutCv | undefined> {
    return this.findOne(eq(schema.candidates.resetTokenHash, resetTokenHash));
  }

  async findByEmailVerifyTokenHash(
    hash: string,
  ): Promise<CandidateWithoutCv | undefined> {
    return this.findOne(eq(schema.candidates.emailVerifyTokenHash, hash));
  }

  async findByUnsubscribeToken(
    token: string,
  ): Promise<CandidateWithoutCv | undefined> {
    return this.findOne(eq(schema.candidates.unsubscribeToken, token));
  }

  async findByTelegramLinkToken(
    token: string,
  ): Promise<CandidateWithoutCv | undefined> {
    return this.findOne(eq(schema.candidates.telegramLinkToken, token));
  }

  async findByTelegramChatId(
    chatId: string,
  ): Promise<CandidateWithoutCv | undefined> {
    return this.findOne(eq(schema.candidates.telegramChatId, chatId));
  }

  /** Única consulta que trae el PDF: se usa solo al descargar el CV. */
  async findCvById(id: number): Promise<CandidateCvRow | undefined> {
    const [cv] = await this.db
      .select({
        cvFileName: schema.candidates.cvFileName,
        cvMimeType: schema.candidates.cvMimeType,
        cvSizeBytes: schema.candidates.cvSizeBytes,
        cvData: schema.candidates.cvData,
      })
      .from(schema.candidates)
      .where(eq(schema.candidates.id, id))
      .limit(1);
    return cv;
  }

  async setTelegramLinkToken(
    id: number,
    token: string,
    expiresAt: Date,
  ): Promise<CandidateWithoutCv> {
    return this.update(id, {
      telegramLinkToken: token,
      telegramLinkTokenExpiresAt: expiresAt,
    });
  }

  async linkTelegram(id: number, chatId: string): Promise<CandidateWithoutCv> {
    return this.update(id, {
      telegramChatId: chatId,
      notifyByTelegram: true,
      telegramLinkToken: null,
      telegramLinkTokenExpiresAt: null,
    });
  }

  async unlinkTelegram(id: number): Promise<CandidateWithoutCv> {
    return this.update(id, {
      telegramChatId: null,
      notifyByTelegram: false,
    });
  }

  async create(data: {
    name: string;
    email: string;
    passwordHash: string | null;
    acquisitionSource?: string | null;
    acquisitionMedium?: string | null;
    acquisitionCampaign?: string | null;
    acquisitionReferrer?: string | null;
    emailVerifyTokenHash?: string | null;
    emailVerifyTokenExpiresAt?: Date | null;
    unsubscribeToken?: string | null;
  }): Promise<CandidateWithoutCv> {
    const [candidate] = await this.db
      .insert(schema.candidates)
      .values(data)
      .returning(CANDIDATE_COLUMNS);
    return candidate;
  }

  async update(
    id: number,
    data: Partial<typeof schema.candidates.$inferInsert>,
  ): Promise<CandidateWithoutCv> {
    const [candidate] = await this.db
      .update(schema.candidates)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(schema.candidates.id, id))
      .returning(CANDIDATE_COLUMNS);
    return candidate;
  }

  /**
   * Cambia la contraseña e incrementa `tokenVersion` en una sola operación,
   * para invalidar todas las sesiones emitidas antes del cambio.
   */
  async setPassword(
    id: number,
    passwordHash: string,
    options: { clearResetToken?: boolean } = {},
  ): Promise<CandidateWithoutCv> {
    const [candidate] = await this.db
      .update(schema.candidates)
      .set({
        passwordHash,
        tokenVersion: sql`${schema.candidates.tokenVersion} + 1`,
        updatedAt: new Date(),
        ...(options.clearResetToken
          ? { resetTokenHash: null, resetTokenExpiresAt: null }
          : {}),
      })
      .where(eq(schema.candidates.id, id))
      .returning(CANDIDATE_COLUMNS);
    return candidate;
  }

  async saveCv(id: number, cv: CvFile): Promise<CandidateWithoutCv> {
    const [candidate] = await this.db
      .update(schema.candidates)
      .set({
        cvFileName: cv.fileName,
        cvMimeType: cv.mimeType,
        cvSizeBytes: cv.sizeBytes,
        cvData: cv.data,
        cvStatus: 'pending',
        cvUploadedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(schema.candidates.id, id))
      .returning(CANDIDATE_COLUMNS);
    return candidate;
  }
}
