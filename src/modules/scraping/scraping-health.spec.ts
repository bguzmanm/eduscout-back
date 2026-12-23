import { describe, expect, it } from 'bun:test';
import { evaluateScrapingHealth } from './scraping-health';
import type { ScrapingRunSource } from '../../db/schema';

function source(overrides: Partial<ScrapingRunSource> = {}): ScrapingRunSource {
  return {
    slug: 'uchile',
    name: 'Universidad de Chile',
    status: 'ok',
    newCount: 1,
    updatedCount: 9,
    errorCount: 0,
    errors: [],
    durationMs: 1000,
    ...overrides,
  };
}

describe('evaluateScrapingHealth', () => {
  it('no reporta problemas cuando la corrida está sana y estable', () => {
    const previous = [{ perSource: [source()] }, { perSource: [source()] }];
    expect(evaluateScrapingHealth([source()], previous)).toEqual([]);
  });

  it('reporta una fuente con error con el primer detalle', () => {
    const issues = evaluateScrapingHealth(
      [
        source({
          status: 'error',
          errorCount: 1,
          errors: ['timeout de conexión'],
        }),
      ],
      [],
    );
    expect(issues).toEqual([
      'Universidad de Chile (uchile) falló: timeout de conexión',
    ]);
  });

  it('reporta una fuente que devuelve 0 ofertas', () => {
    const issues = evaluateScrapingHealth(
      [source({ newCount: 0, updatedCount: 0 })],
      [],
    );
    expect(issues).toEqual([
      'Universidad de Chile (uchile) devolvió 0 ofertas',
    ]);
  });

  it('reporta una caída fuerte contra el promedio de corridas previas', () => {
    const previous = [
      { perSource: [source({ newCount: 2, updatedCount: 18 })] },
      { perSource: [source({ newCount: 4, updatedCount: 16 })] },
      { perSource: [source({ newCount: 3, updatedCount: 17 })] },
    ];
    const issues = evaluateScrapingHealth(
      [source({ newCount: 1, updatedCount: 4 })],
      previous,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('bajó 75%');
    expect(issues[0]).toContain('5 vs 20 ofertas');
  });

  it('ignora caídas leves y fuentes con promedio muy bajo', () => {
    expect(
      evaluateScrapingHealth(
        [source({ newCount: 1, updatedCount: 17 })],
        [{ perSource: [source({ newCount: 1, updatedCount: 19 })] }],
      ),
    ).toEqual([]);
    expect(
      evaluateScrapingHealth(
        [source({ newCount: 1, updatedCount: 1 })],
        [{ perSource: [source({ newCount: 1, updatedCount: 2 })] }],
      ),
    ).toEqual([]);
  });
});
