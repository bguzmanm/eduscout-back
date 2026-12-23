import type { ScrapingRunSource } from '../../db/schema';

export interface ScrapingHealthOptions {
  /** Caída mínima respecto del promedio histórico para avisar (0–1). */
  dropThreshold: number;
  /** Promedio mínimo de ofertas para evaluar una caída porcentual. */
  minBaseline: number;
}

export const DEFAULT_HEALTH_OPTIONS: ScrapingHealthOptions = {
  dropThreshold: 0.5,
  minBaseline: 4,
};

function sourceCount(entry: ScrapingRunSource): number {
  return entry.newCount + entry.updatedCount;
}

/**
 * Evalúa la salud de una corrida de scraping contra las corridas anteriores:
 * fuentes con error, fuentes que devolvieron 0 ofertas y caídas fuertes de
 * volumen respecto del promedio de las últimas corridas exitosas.
 */
export function evaluateScrapingHealth(
  current: ScrapingRunSource[],
  previousRuns: Array<{ perSource?: ScrapingRunSource[] | null }>,
  options: ScrapingHealthOptions = DEFAULT_HEALTH_OPTIONS,
): string[] {
  const issues: string[] = [];

  for (const entry of current) {
    const label = `${entry.name} (${entry.slug})`;

    if (entry.status === 'error') {
      const detail = entry.errors[0]
        ? `: ${entry.errors[0].slice(0, 140)}`
        : '';
      issues.push(`${label} falló${detail}`);
      continue;
    }

    const currentCount = sourceCount(entry);
    if (currentCount === 0) {
      issues.push(`${label} devolvió 0 ofertas`);
      continue;
    }

    const historyCounts: number[] = [];
    for (const run of previousRuns) {
      const match = (run.perSource ?? []).find((s) => s.slug === entry.slug);
      if (!match || match.status !== 'ok') continue;
      const count = sourceCount(match);
      if (count > 0) historyCounts.push(count);
      if (historyCounts.length >= 3) break;
    }

    if (historyCounts.length === 0) continue;
    const baseline =
      historyCounts.reduce((sum, count) => sum + count, 0) /
      historyCounts.length;
    if (baseline < options.minBaseline) continue;

    if (currentCount < baseline * (1 - options.dropThreshold)) {
      const dropPct = Math.round((1 - currentCount / baseline) * 100);
      issues.push(
        `${label} bajó ${dropPct}% respecto del promedio reciente (${currentCount} vs ${Math.round(baseline)} ofertas)`,
      );
    }
  }

  return issues;
}

export function formatHealthAlert(issues: string[]): string {
  const escape = (text: string) =>
    text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const lines = [
    '⚠️ <b>EduScout — Alerta de salud del scraping</b>',
    '',
    ...issues.map((issue) => `• ${escape(issue)}`),
  ];
  return lines.join('\n').slice(0, 4096);
}
