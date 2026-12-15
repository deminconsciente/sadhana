// Arranque de clases y mensualidades de Sadhana. ÚNICA fecha del servidor: cámbiala aquí (AAAA-MM-DD, hora de Monterrey).
// /api/catalogo la manda a la página y el servidor rechaza reservas de clases anteriores a ella.
export const INICIO_CLASES = '2027-01-04';

// Monterrey está en UTC-6 todo el año (sin horario de verano).
export const inicioClasesMs = () => Date.parse(INICIO_CLASES + 'T00:00:00-06:00');

// true si ese horario ISO cae antes del arranque. Sin fecha o con fecha ilegible no se bloquea (lo valida el resto del flujo).
export function antesDelInicio(ini) {
  const t = Date.parse(String(ini || ''));
  return Number.isFinite(t) && t < inicioClasesMs();
}
