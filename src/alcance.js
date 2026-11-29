// Qué puede ver un maestro: solo las reservas de sus clases (donde él es la guía o quien la da).
// Administración ve todo. Se usa en el servidor (src/crm.js); esconder cosas en pantalla no cuenta como permiso.

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

// Nombres con los que se le puede reconocer: su usuario y cada palabra de su nombre ("Isabela Arciniega" → isabela, arciniega).
function tokensDe(yo) {
  return [...new Set([yo.usuario, ...String(yo.nombre || '').split(/\s+/)].map(norm).filter(t => t.length >= 3))];
}

// ¿Alguno de los textos ("Isa", "Isa y Diego") nombra a esta persona? Acepta apodos: "isa" ↔ "isabela".
export function nombraA(yo, textos) {
  const mios = tokensDe(yo);
  return textos.some(t => norm(t).split(/[\s,&/]+|\sy\s/).filter(g => g.length >= 3)
    .some(g => mios.some(m => m === g || m.startsWith(g) || g.startsWith(m))));
}

// La guía de una reserva viene en el ticket: detalle = [["Guía","Isa"],["Modalidad","Presencial"]] (terapias: ["Con","Isa"]).
export function guiaDe(detalle) {
  try {
    const d = JSON.parse(detalle || '[]');
    const p = d.find(x => ['guia', 'con'].includes(norm(x && x[0])));
    return p ? String(p[1] || '') : '';
  } catch (e) { return ''; }
}

// r necesita: detalle y maestro (reserva_crm.maestro).
export function esMiaReserva(yo, r) {
  return nombraA(yo, [r.maestro || '', guiaDe(r.detalle)]);
}
