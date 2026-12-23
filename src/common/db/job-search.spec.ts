import { describe, expect, it } from 'bun:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import {
  SEARCH_SYNONYMS,
  buildJobSearchCondition,
  buildJobSearchTerms,
} from './job-search';
import { normalizeSearchText } from '../utils/text';

describe('job-search', () => {
  it('exige todos los términos y expande sinónimos académicos', () => {
    const { terms, tsQuery } = buildJobSearchTerms('Profesor Biología');
    expect(terms).toEqual(['profesor', 'biologia']);
    expect(tsQuery).toContain('profesor:*');
    expect(tsQuery).toContain('docente:*');
    expect(tsQuery).toContain('biologia:*');
    expect(tsQuery).toContain(' & ');

    const partial = buildJobSearchTerms('informát');
    expect(partial.tsQuery).toBe('(informat:*)');

    const withSynonym = buildJobSearchTerms('informática');
    expect(withSynonym.tsQuery).toContain('computacion:*');
  });

  it('no repite sinónimos que el stemmer ya cubre por raíz común', () => {
    // Las flexionaciones y el género se cubren con el prefijo ":*".
    // El término de partida sí se amplía con sus sinónimos.
    expect(buildJobSearchTerms('profesor').tsQuery).toBe(
      '(profesor:* | docente:* | academico:* | docencia:*)',
    );
    // Una palabra que ya es una palabra lexeme completa (con la "-a" femenina)
    // no se amplía: el stemmer la transforma en el mismo grupo que "profesor".
    expect(buildJobSearchTerms('profesora').tsQuery).toBe('(profesora:*)');
    expect(buildJobSearchTerms('matematicas').tsQuery).toBe('(matematicas:*)');
    expect(buildJobSearchTerms('fisica').tsQuery).toBe('(fisica:*)');
    expect(buildJobSearchTerms('quimico').tsQuery).toBe('(quimico:*)');

    // Las singularidades sin raíz común sí se amplían.
    expect(buildJobSearchTerms('biologia').tsQuery).toBe('(biologia:*)');
    expect(buildJobSearchTerms('educacion').tsQuery).toContain('pedagogia:*');
    expect(buildJobSearchTerms('derecho').tsQuery).toContain('abogado:*');
    expect(buildJobSearchTerms('administracion').tsQuery).toContain('gestion:*');
    expect(buildJobSearchTerms('ingenieria').tsQuery).toContain('ingenier:*');
  });

  it('no usa sinónimos que repiten el mismo término ni su raíz stemmeada', () => {
    expect(buildJobSearchTerms('fisico').tsQuery).not.toContain('fisica:*');
    expect(buildJobSearchTerms('matematico').tsQuery).toBe('(matematico:*)');

    // "investigación"/"investigador" -> "investig" y
    // "comunicación"/"comunicador" -> "comun" en el stemmer español.
    expect(buildJobSearchTerms('investigacion').tsQuery).toBe(
      '(investigacion:*)',
    );
    expect(buildJobSearchTerms('investigador').tsQuery).toBe(
      '(investigador:*)',
    );
    expect(buildJobSearchTerms('comunicacion').tsQuery).toBe(
      '(comunicacion:* | periodismo:*)',
    );
    // "tecnologico:*" -> "tecnolog:*" ya cubre "tecnologia" ("tecnologi").
    expect(buildJobSearchTerms('tecnologico').tsQuery).toBe(
      '(tecnologico:*)',
    );
    expect(buildJobSearchTerms('tecnologia').tsQuery).toBe(
      '(tecnologia:* | tecnologico:*)',
    );
  });

  it('mantiene SEARCH_SYNONYMS normalizado, sin duplicados ni autorreferencias', () => {
    for (const [key, synonyms] of Object.entries(SEARCH_SYNONYMS)) {
      expect(key).toBe(normalizeSearchText(key));
      expect(new Set(synonyms).size).toBe(synonyms.length);
      for (const synonym of synonyms) {
        expect(synonym).toBe(normalizeSearchText(synonym));
        expect(synonym).not.toBe(key);
      }
    }
  });

  it('sinónimos en mayúsculas o con acentos se normalizan antes de buscar', () => {
    expect(buildJobSearchTerms('INFORMÁTICA').tsQuery).toBe(
      buildJobSearchTerms('informatica').tsQuery,
    );
  });

  it('protege términos cuya raíz del stemmer es ambigua', () => {
    // "parto" lleva a "part", que casa con "partida" y "partido".
    expect(buildJobSearchTerms('parto').tsQuery).toBe('(parto)');
    expect(buildJobSearchTerms('partida').tsQuery).toBe('(partida:*)');
  });

  it('no genera condición ni ranking si no hay términos válidos', () => {
    expect(buildJobSearchCondition('   ...   ')).toEqual({
      condition: null,
      rank: null,
    });
  });

  it('arma condición por término y ranking ponderado', () => {
    const { condition, rank } = buildJobSearchCondition('docente química');
    expect(condition).not.toBeNull();
    expect(rank).not.toBeNull();
    expect(condition!.queryChunks.length).toBeGreaterThan(1);
    expect(rank!.queryChunks.length).toBeGreaterThan(1);
  });

  it('aplica los sinónimos en la condición FTS, no solo en el ranking', () => {
    const { condition } = buildJobSearchCondition('computacion biologia');
    const params = new PgDialect().sqlToQuery(condition!).params;
    expect(params).toContain('(computacion:* | informatica:* | sistemas:*)');
    expect(params).toContain('(biologia:*)');
  });

  it('sólo añade el fallback de subcadena con 3 letras o más', () => {
    const sqlOf = (condition: SQL | null) =>
      condition ? new PgDialect().sqlToQuery(condition).sql : '';

    // Con una sola palabra el trigram no se duplica: hay un solo ANY().
    const single = sqlOf(buildJobSearchCondition('biologia').condition);
    expect((single.match(/ANY\(/g) ?? []).length).toBe(1);
    expect(single).toContain('to_tsquery');

    // Con dos palabras cada una mantiene su propio trigram.
    const multi = sqlOf(buildJobSearchCondition('biologia quimica').condition);
    expect((multi.match(/ANY\(/g) ?? []).length).toBe(2);
  });
});