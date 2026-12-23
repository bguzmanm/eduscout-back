import { describe, expect, it } from 'bun:test';
import {
  buildApplyUrlKey,
  buildJobDedupeKey,
  normalizeApplyUrl,
  resolveCanonicalJobIds,
} from './job-dedupe';

describe('job-dedupe', () => {
  it('normaliza título, institución y ciudad para detectar la misma vacante', () => {
    const a = buildJobDedupeKey({
      title: 'Profesor de Biología',
      company: 'Universidad Andrés Bello',
      location: 'Santiago, Metropolitana',
      sourceName: 'UNAB',
    });
    const b = buildJobDedupeKey({
      title: '  PROFESOR de Biologia  ',
      company: 'Universidad Andres Bello',
      location: 'Santiago',
      sourceName: 'Trabajando',
    });
    expect(a).toBeTruthy();
    expect(a).toBe(b);
  });

  it('separa ofertas con ciudad distinta o sin ubicación/región', () => {
    const santiago = buildJobDedupeKey({
      title: 'Profesor de Matemática',
      sourceName: 'UAI',
      location: 'Santiago',
      region: 'Metropolitana',
    });
    const conce = buildJobDedupeKey({
      title: 'Profesor de Matemática',
      sourceName: 'UAI',
      location: 'Concepción',
      region: 'Biobío',
    });
    const sinUbicacion = buildJobDedupeKey({
      title: 'Profesor de Matemática',
      sourceName: 'UAI',
    });
    expect(santiago).not.toBe(conce);
    expect(sinUbicacion).toBeNull();
  });

  it('descarta títulos genéricos sin especialidad para evitar falsos positivos', () => {
    for (const title of [
      'Profesor',
      'Docente Part Time',
      'Profesor de Cátedra',
      'Académico Jornada Completa',
      'Docente Honorarios Vespertino',
      'Asistente Administrativo',
    ]) {
      expect(
        buildJobDedupeKey({
          title,
          company: 'Duoc UC',
          location: 'Santiago',
        }),
      ).toBeNull();
    }
  });

  it('normaliza la URL, quita seguimiento y descarta portales genéricos', () => {
    expect(
      normalizeApplyUrl(
        'HTTPS://Example.CL/Jobs/123/?utm_source=x&b=2&fbclid=abc&a=1#arriba',
      ),
    ).toBe('https://example.cl/Jobs/123?a=1&b=2');
    expect(
      buildApplyUrlKey('https://example.cl/123?utm_medium=mail'),
    ).toBe(buildApplyUrlKey('https://example.cl/123/'));

    for (const url of [
      'https://universidad.cl/',
      'https://universidad.cl/trabaja-con-nosotros/',
      'https://universidad.cl/ofertas?utm_source=x',
      'https://universidad.cl/empleos/index.html',
      'https://universidad.cl/postulaciones',
      'mailto:rrhh@universidad.cl',
    ]) {
      expect(buildApplyUrlKey(url)).toBeNull();
    }

    // Con parámetro propio de la oferta sí identifica una publicación concreta.
    expect(
      buildApplyUrlKey('https://universidad.cl/ofertas?id=456'),
    ).toBeTruthy();
  });

  it('agrupa por huella y URL entre fuentes distintas y elige el menor ID como canónico', () => {
    const rows = [
      { id: 10, sourceId: 1, dedupeKey: 'k1', applyUrlKey: null },
      { id: 4, sourceId: 2, dedupeKey: null, applyUrlKey: 'u1' },
      { id: 7, sourceId: 3, dedupeKey: 'k2', applyUrlKey: 'u1' },
      { id: 2, sourceId: 4, dedupeKey: 'k1', applyUrlKey: 'u2' },
      { id: 99, sourceId: 5, dedupeKey: null, applyUrlKey: null },
    ];
    const canonical = resolveCanonicalJobIds(rows);
    expect(canonical.get(10)).toBe(2);
    expect(canonical.get(2)).toBe(2);
    expect(canonical.get(4)).toBe(4);
    expect(canonical.get(7)).toBe(4);
    expect(canonical.get(99)).toBe(99);
  });

  it('no colapsa ofertas de la misma fuente ni propaga claves ambiguas', () => {
    // Misma clave y misma URL repetida dentro de la fuente 1 → clave ambigua,
    // no colapsa ni dentro de la fuente 1 ni con la fuente 2.
    const canonical = resolveCanonicalJobIds([
      { id: 1, sourceId: 1, dedupeKey: 'k-gen', applyUrlKey: 'u-portal' },
      { id: 2, sourceId: 1, dedupeKey: 'k-gen', applyUrlKey: 'u-portal' },
      { id: 3, sourceId: 2, dedupeKey: 'k-gen', applyUrlKey: 'u-portal' },
    ]);
    expect(canonical.get(1)).toBe(1);
    expect(canonical.get(2)).toBe(2);
    expect(canonical.get(3)).toBe(3);

    // Transitividad que juntaría dos ofertas de la misma fuente 1 → bloqueada.
    const transitive = resolveCanonicalJobIds([
      { id: 1, sourceId: 1, dedupeKey: 'k1', applyUrlKey: null },
      { id: 2, sourceId: 2, dedupeKey: 'k1', applyUrlKey: 'u1' },
      { id: 3, sourceId: 1, dedupeKey: null, applyUrlKey: 'u1' },
    ]);
    expect(transitive.get(1)).toBe(1);
    expect(transitive.get(2)).toBe(1);
    expect(transitive.get(3)).toBe(3);
  });

  it('une cadenas de duplicados entre fuentes distintas', () => {
    const canonical = resolveCanonicalJobIds([
      { id: 5, sourceId: 1, dedupeKey: 'k', applyUrlKey: null },
      { id: 3, sourceId: 2, dedupeKey: 'k', applyUrlKey: 'u' },
      { id: 8, sourceId: 3, dedupeKey: 'z', applyUrlKey: 'u' },
    ]);
    expect(canonical.get(5)).toBe(3);
    expect(canonical.get(3)).toBe(3);
    expect(canonical.get(8)).toBe(3);
  });
});
