import { describe, expect, it } from 'bun:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { AlertMatchingService } from './alert-matching.service';
import {
  buildAlertMatchConditions,
  type AlertMatchCriteria,
  type AlertsRepository,
} from './alerts.repository';

const dialect = new PgDialect();

function makeCriteria(
  overrides: Partial<AlertMatchCriteria> = {},
): AlertMatchCriteria {
  return {
    keywords: [],
    regions: [],
    jobTypes: [],
    categories: [],
    ...overrides,
  };
}

function render(alert: AlertMatchCriteria) {
  return buildAlertMatchConditions(alert).map((condition) =>
    dialect.sqlToQuery(condition),
  );
}

describe('buildAlertMatchConditions', () => {
  it('no agrega condiciones si la alerta no tiene criterios', () => {
    expect(render(makeCriteria())).toEqual([]);
  });

  it('busca cada término de keyword en las seis columnas y sin acentos ni mayúsculas', () => {
    const queries = render(makeCriteria({ keywords: ['MATEMÁTICAS'] }));

    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('immutable_unaccent');
    expect(queries[0].sql).not.toContain(' unaccent(');
    expect(queries[0].sql).toContain('ilike');
    // 5 columnas de la oferta + subconsulta por nombre de institución.
    expect(queries[0].sql).toContain('ANY(');
    expect(queries[0].sql).toContain('ARRAY(SELECT');
    expect(queries[0].sql).toContain('INNER JOIN "sources"');
    expect(queries[0].params).toEqual(Array(6).fill('%matematicas%'));
  });

  it('trata una frase como OR de sus palabras y deduplica términos repetidos', () => {
    const queries = render(
      makeCriteria({ keywords: ['Informática programación', 'INFORMATICA'] }),
    );

    const params = queries[0].params as string[];
    expect(new Set(params)).toEqual(
      new Set(['%informatica%', '%programacion%']),
    );
    expect(params).toHaveLength(12);
    expect(queries[0].sql).toContain(' or ');
  });

  it('una keyword vacía no calza con ninguna oferta', () => {
    const [query] = render(makeCriteria({ keywords: ['   '] }));
    expect(query.sql).toBe('false');
  });

  it('escapa comodines de LIKE para que la búsqueda sea literal', () => {
    const [query] = render(makeCriteria({ keywords: ['100%_docente'] }));
    expect(query.params).toContain('%100\\%\\_docente%');
  });

  it('filtra región y jornada por subcadena normalizada', () => {
    const queries = render(
      makeCriteria({ regions: ['Biobío'], jobTypes: ['Jornada Completa'] }),
    );

    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('region');
    expect(queries[0].params).toEqual(['%biobio%']);
    expect(queries[1].sql).toContain('job_type');
    expect(queries[1].params).toEqual(['%jornada completa%']);
  });

  it('filtra categoría de institución por igualdad', () => {
    const [query] = render(
      makeCriteria({ categories: ['universidad_publica'] }),
    );
    expect(query.sql).toContain(' in ');
    expect(query.params).toEqual(['universidad_publica']);
  });
});

function makeService(repository: Record<string, unknown>) {
  return new AlertMatchingService(repository as unknown as AlertsRepository);
}

describe('AlertMatchingService.matchAlert', () => {
  it('pide los IDs que calzan en SQL e inserta los matches', async () => {
    const requested: Array<{ alert: unknown; options: unknown }> = [];
    const inserted: Array<[number, number[]]> = [];
    const alert = { id: 10, ...makeCriteria({ keywords: ['informática'] }) };

    const service = makeService({
      findMatchingJobIds: async (a: unknown, options: unknown) => {
        requested.push({ alert: a, options });
        return [5, 6];
      },
      insertMatches: async (alertId: number, jobIds: number[]) => {
        inserted.push([alertId, jobIds]);
        return jobIds.length;
      },
    });

    expect(await service.matchAlert(alert)).toBe(2);
    expect(requested).toEqual([{ alert, options: undefined }]);
    expect(inserted).toEqual([[10, [5, 6]]]);
  });

  it('no inserta nada cuando no hay coincidencias', async () => {
    let insertCalls = 0;
    const service = makeService({
      findMatchingJobIds: async () => [],
      insertMatches: async () => {
        insertCalls++;
        return 0;
      },
    });

    expect(
      await service.matchAlert({ id: 10, ...makeCriteria() }),
    ).toBe(0);
    expect(insertCalls).toBe(0);
  });
});

describe('AlertMatchingService.replaceAlertMatches', () => {
  it('reemplaza los matches por los IDs vigentes que devuelve SQL', async () => {
    const replaced: Array<[number, number[]]> = [];
    const service = makeService({
      findMatchingJobIds: async () => [5],
      replaceMatches: async (alertId: number, jobIds: number[]) => {
        replaced.push([alertId, jobIds]);
        return jobIds.length;
      },
    });

    const count = await service.replaceAlertMatches({
      id: 10,
      ...makeCriteria({ keywords: ['informática'] }),
    });

    expect(replaced).toEqual([[10, [5]]]);
    expect(count).toBe(1);
  });
});

describe('AlertMatchingService.matchNewJobs', () => {
  it('evalúa cada alerta activa solo contra las ofertas creadas desde `since`', async () => {
    const since = new Date('2026-12-23T06:00:00Z');
    const calls: Array<{ alertId: number; options: unknown }> = [];
    const inserts: Array<[number, number[]]> = [];
    const alerts = [
      { id: 1, ...makeCriteria({ keywords: ['informática'] }) },
      { id: 2, ...makeCriteria({ categories: ['universidad_publica'] }) },
    ];

    const service = makeService({
      findActiveAlerts: async () => alerts,
      findMatchingJobIds: async (alert: { id: number }, options: unknown) => {
        calls.push({ alertId: alert.id, options });
        return alert.id === 1 ? [3, 4] : [];
      },
      insertMatches: async (alertId: number, jobIds: number[]) => {
        inserts.push([alertId, jobIds]);
        return jobIds.length;
      },
    });

    expect(await service.matchNewJobs(since)).toBe(2);
    expect(calls).toEqual([
      { alertId: 1, options: { since } },
      { alertId: 2, options: { since } },
    ]);
    expect(inserts).toEqual([[1, [3, 4]]]);
  });

  it('no consulta ofertas si no hay alertas activas', async () => {
    let queried = false;
    const service = makeService({
      findActiveAlerts: async () => [],
      findMatchingJobIds: async () => {
        queried = true;
        return [];
      },
    });

    expect(await service.matchNewJobs(new Date())).toBe(0);
    expect(queried).toBe(false);
  });
});
