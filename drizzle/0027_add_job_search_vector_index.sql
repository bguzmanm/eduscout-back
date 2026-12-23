-- Búsqueda de texto completo en español con pesos por campo (título y
-- departamento pesan más que descripción y requisitos). La expresión debe
-- coincidir exactamente con la que arma `buildJobSearchVector()`.
CREATE INDEX IF NOT EXISTS "jobs_search_vector_idx" ON "jobs" USING gin ((
  setweight(to_tsvector('spanish', immutable_unaccent(coalesce("title", ''))), 'A') ||
  setweight(to_tsvector('spanish', immutable_unaccent(coalesce("department", ''))), 'A') ||
  setweight(to_tsvector('spanish', immutable_unaccent(coalesce("company", ''))), 'B') ||
  setweight(to_tsvector('spanish', immutable_unaccent(coalesce("description", ''))), 'C') ||
  setweight(to_tsvector('spanish', immutable_unaccent(coalesce("requirements", ''))), 'C')
));
