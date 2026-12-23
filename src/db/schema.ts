import {
  pgTable,
  serial,
  text,
  timestamp,
  varchar,
  integer,
  boolean,
  jsonb,
  customType,
  unique,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType() {
    return 'bytea';
  },
});

export interface ScrapingRunSource {
  slug: string;
  name: string;
  status: 'ok' | 'error';
  newCount: number;
  updatedCount: number;
  errorCount: number;
  errors: string[];
  durationMs: number;
}

export const scrapingRuns = pgTable('scraping_runs', {
  id: serial('id').primaryKey(),
  startedAt: timestamp('started_at').notNull(),
  finishedAt: timestamp('finished_at'),
  status: varchar('status', { length: 20 }).notNull().default('running'),
  totalNew: integer('total_new').default(0).notNull(),
  totalUpdated: integer('total_updated').default(0).notNull(),
  totalErrors: integer('total_errors').default(0).notNull(),
  durationMs: integer('duration_ms'),
  perSource: jsonb('per_source').$type<ScrapingRunSource[]>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const sources = pgTable('sources', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  slug: varchar('slug', { length: 100 }).notNull().unique(),
  baseUrl: text('base_url').notNull(),
  scraperType: varchar('scraper_type', { length: 50 }).notNull(),
  category: varchar('category', { length: 100 }).notNull().default(''),
  logoUrl: varchar('logo_url', { length: 500 }),
  isActive: boolean('is_active').default(true).notNull(),
  lastScraped: timestamp('last_scraped'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const sourcesRelations = relations(sources, ({ many }) => ({
  jobs: many(jobs),
}));

export const jobs = pgTable(
  'jobs',
  {
    id: serial('id').primaryKey(),
    sourceId: integer('source_id')
      .references(() => sources.id)
      .notNull(),
    externalId: varchar('external_id', { length: 255 }).notNull(),
    title: text('title').notNull(),
    company: varchar('company', { length: 255 }),
    department: varchar('department', { length: 255 }),
    location: text('location'),
    // Dirección exacta cuando la fuente la publica (JSON-LD JobPosting).
    streetAddress: varchar('street_address', { length: 255 }),
    region: varchar('region', { length: 100 }),
    jobType: varchar('job_type', { length: 100 }),
    description: text('description'),
    requirements: text('requirements'),
    salaryRange: varchar('salary_range', { length: 100 }),
    // Código postal de la comuna donde se ubica el cargo (JSON-LD JobPosting).
    postalCode: varchar('postal_code', { length: 20 }),
    publishedAt: timestamp('published_at'),
    deadline: timestamp('deadline'),
    applyUrl: text('apply_url').notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    scrapedAt: timestamp('scraped_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [unique('jobs_source_external_id_unique').on(t.sourceId, t.externalId)],
);

export const jobsRelations = relations(jobs, ({ one, many }) => ({
  source: one(sources, {
    fields: [jobs.sourceId],
    references: [sources.id],
  }),
  alertMatches: many(alertMatches),
  savedBy: many(savedJobs),
}));

export const candidates = pgTable('candidates', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  // Se incrementa al cambiar/resetear la contraseña: invalida tokens previos.
  tokenVersion: integer('token_version').default(0).notNull(),
  phone: varchar('phone', { length: 50 }),
  cvFileName: varchar('cv_file_name', { length: 255 }),
  cvMimeType: varchar('cv_mime_type', { length: 100 }),
  cvSizeBytes: integer('cv_size_bytes'),
  cvData: bytea('cv_data'),
  cvStatus: varchar('cv_status', { length: 20 }).notNull().default('pending'),
  cvUploadedAt: timestamp('cv_uploaded_at'),
  resetTokenHash: varchar('reset_token_hash', { length: 64 }),
  resetTokenExpiresAt: timestamp('reset_token_expires_at'),
  notifyByEmail: boolean('notify_by_email').notNull().default(true),
  notifyByTelegram: boolean('notify_by_telegram').notNull().default(false),
  telegramChatId: varchar('telegram_chat_id', { length: 32 }),
  telegramLinkToken: varchar('telegram_link_token', { length: 64 }),
  telegramLinkTokenExpiresAt: timestamp('telegram_link_token_expires_at'),
  // Atribución del registro: canal por el que llegó el postulante (utm_* o
  // dominio de referencia). Se captura en el primer registro, es inmutable.
  acquisitionSource: varchar('acquisition_source', { length: 100 }),
  acquisitionMedium: varchar('acquisition_medium', { length: 100 }),
  acquisitionCampaign: varchar('acquisition_campaign', { length: 150 }),
  acquisitionReferrer: varchar('acquisition_referrer', { length: 255 }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const candidatesRelations = relations(candidates, ({ many }) => ({
  alerts: many(alerts),
  savedJobs: many(savedJobs),
}));

export const alerts = pgTable('alerts', {
  id: serial('id').primaryKey(),
  candidateId: integer('candidate_id')
    .references(() => candidates.id, { onDelete: 'cascade' })
    .notNull(),
  name: varchar('name', { length: 100 }).notNull(),
  keywords: jsonb('keywords').$type<string[]>().notNull().default([]),
  regions: jsonb('regions').$type<string[]>().notNull().default([]),
  jobTypes: jsonb('job_types').$type<string[]>().notNull().default([]),
  categories: jsonb('categories').$type<string[]>().notNull().default([]),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const alertsRelations = relations(alerts, ({ one, many }) => ({
  candidate: one(candidates, {
    fields: [alerts.candidateId],
    references: [candidates.id],
  }),
  matches: many(alertMatches),
}));

export const alertMatches = pgTable(
  'alert_matches',
  {
    id: serial('id').primaryKey(),
    alertId: integer('alert_id')
      .references(() => alerts.id, { onDelete: 'cascade' })
      .notNull(),
    jobId: integer('job_id')
      .references(() => jobs.id, { onDelete: 'cascade' })
      .notNull(),
    matchedAt: timestamp('matched_at').defaultNow().notNull(),
    notifiedAt: timestamp('notified_at'),
  },
  (t) => [unique('alert_matches_alert_job_unique').on(t.alertId, t.jobId)],
);

export const alertMatchesRelations = relations(alertMatches, ({ one }) => ({
  alert: one(alerts, {
    fields: [alertMatches.alertId],
    references: [alerts.id],
  }),
  job: one(jobs, {
    fields: [alertMatches.jobId],
    references: [jobs.id],
  }),
}));

export const savedJobs = pgTable(
  'saved_jobs',
  {
    id: serial('id').primaryKey(),
    candidateId: integer('candidate_id')
      .references(() => candidates.id, { onDelete: 'cascade' })
      .notNull(),
    jobId: integer('job_id')
      .references(() => jobs.id, { onDelete: 'cascade' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [unique('saved_jobs_candidate_job_unique').on(t.candidateId, t.jobId)],
);

export const savedJobsRelations = relations(savedJobs, ({ one }) => ({
  candidate: one(candidates, {
    fields: [savedJobs.candidateId],
    references: [candidates.id],
  }),
  job: one(jobs, {
    fields: [savedJobs.jobId],
    references: [jobs.id],
  }),
}));
