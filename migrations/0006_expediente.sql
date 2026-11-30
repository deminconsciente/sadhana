-- Expediente de contratación de cada maestro (solo administración): datos personales, archivos privados y pagos.
-- El Worker también crea estas tablas solas (CREATE TABLE IF NOT EXISTS en src/expediente.js).
CREATE TABLE IF NOT EXISTS expediente (
  equipo_id INTEGER PRIMARY KEY,
  datos TEXT NOT NULL DEFAULT '{}',
  actualizado TEXT NOT NULL,
  actualizado_por TEXT
);
CREATE TABLE IF NOT EXISTS expediente_archivos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  equipo_id INTEGER NOT NULL,
  tipo TEXT NOT NULL,
  nombre TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  contenido TEXT NOT NULL, -- base64; nunca se sirve desde una URL pública
  creado TEXT NOT NULL,
  subido_por TEXT
);
CREATE INDEX IF NOT EXISTS idx_exp_arch ON expediente_archivos (equipo_id);
CREATE TABLE IF NOT EXISTS expediente_pagos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  equipo_id INTEGER NOT NULL,
  fecha TEXT NOT NULL,
  concepto TEXT NOT NULL,
  monto INTEGER NOT NULL,
  creado TEXT NOT NULL,
  registrado_por TEXT
);
CREATE INDEX IF NOT EXISTS idx_exp_pagos ON expediente_pagos (equipo_id);
