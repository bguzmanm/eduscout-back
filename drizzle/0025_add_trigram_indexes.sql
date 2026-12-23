-- Búsqueda tolerante a acentos con índice trigram: `unaccent()` es STABLE y no
-- puede usarse en un índice de expresión, así que se envuelve en una función
-- IMMUTABLE. Las consultas de búsqueda libre y de alertas deben llamar a
-- `immutable_unaccent()` para que el planner pueda usar estos índices.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.immutable_unaccent(value text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;--> statement-breakpoint
CREATE INDEX "jobs_title_trgm_idx" ON "jobs" USING gin (immutable_unaccent("title") gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "jobs_company_trgm_idx" ON "jobs" USING gin (immutable_unaccent("company") gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "jobs_department_trgm_idx" ON "jobs" USING gin (immutable_unaccent("department") gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "jobs_description_trgm_idx" ON "jobs" USING gin (immutable_unaccent("description") gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "jobs_requirements_trgm_idx" ON "jobs" USING gin (immutable_unaccent("requirements") gin_trgm_ops);
