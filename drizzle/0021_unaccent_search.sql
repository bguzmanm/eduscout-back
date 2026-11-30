-- Quitar los acentos de búsqueda: `unaccent()` permite que "informatica"
-- encuentre títulos con "Informática", y que ILIKE siga ignorando mayúsculas.
-- Es una extensión "trusted", así que la puede crear el usuario de la API.
CREATE EXTENSION IF NOT EXISTS unaccent;
