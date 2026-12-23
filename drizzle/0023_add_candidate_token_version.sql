-- Versión del token de sesión del postulante: se incrementa al cambiar o
-- restablecer la contraseña para invalidar las sesiones anteriores.
ALTER TABLE "candidates" ADD COLUMN "token_version" integer DEFAULT 0 NOT NULL;
