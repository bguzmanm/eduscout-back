import { describe, expect, it } from 'bun:test';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as schema from '../../db/schema';
import { AlertsRepository } from './alerts.repository';

describe('AlertsRepository.insertMatches — por lotes', () => {
  it('divide los IDs en lotes de 500 y suma lo insertado', async () => {
    const batches: number[][] = [];

    const db = {
      insert: () => ({
        values: (rows: Array<{ jobId: number }>) => {
          batches.push(rows.map((row) => row.jobId));
          return {
            onConflictDoNothing: () => ({
              returning: () =>
                Promise.resolve(rows.map((row) => ({ id: row.jobId }))),
            }),
          };
        },
      }),
    } as unknown as PostgresJsDatabase<typeof schema>;

    const repo = new AlertsRepository(db);
    const jobIds = Array.from({ length: 1201 }, (_, i) => i + 1);
    const inserted = await repo.insertMatches(9, jobIds);

    expect(batches.map((batch) => batch.length)).toEqual([500, 500, 201]);
    expect(batches[0][0]).toBe(1);
    expect(batches[2][200]).toBe(1201);
    expect(inserted).toBe(1201);
  });

  it('no ejecuta inserts si no hay IDs', async () => {
    let insertCalls = 0;
    const db = {
      insert: () => {
        insertCalls++;
        return {};
      },
    } as unknown as PostgresJsDatabase<typeof schema>;

    const repo = new AlertsRepository(db);
    expect(await repo.insertMatches(9, [])).toBe(0);
    expect(insertCalls).toBe(0);
  });
});
