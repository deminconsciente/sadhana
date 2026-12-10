// Cupo real de las clases, lista de espera y aviso a administración cuando entra una reserva.
//
//   GET  /api/ocupacion        {"Titulo|2026-12-01T01:00:00.000Z": personas} de las clases próximas (sin datos personales)
//   POST /api/espera           {clase, titulo, ini, nombre, tel} → anota a alguien en la lista de espera de un horario lleno
//   GET  /api/crm/espera       (administración) lista de espera de los próximos horarios (ver src/crm.js)
//
// Un lugar cuenta mientras la reserva no esté cancelada. Una reserva con pago pendiente libera su lugar a las 24 h.
// El cupo sale del directorio (/equipo → Clases → horario → cupo); sin directorio guardado, 12.

const CUPO_BASE = 12;
const base = t => String(t || '').split(' + ')[0].trim();
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

export const claveOcupacion = (titulo, ini) => {
  const d = new Date(ini);
  return base(titulo) + '|' + (isNaN(d) ? String(ini) : d.toISOString());
};

// Personas por horario (clases y eventos), desde hace 3 h en adelante.
export async function ocupacion(env, desde) {
  const d0 = desde || new Date(Date.now() - 3 * 3600e3).toISOString();
  const libera = new Date(Date.now() - 864e5).toISOString();
  const { results } = await env.DB.prepare(
    `SELECT titulo, ini FROM reservas
     WHERE ini >= ? AND estado != 'cancelado' AND tipo IN ('Clase','Evento')
       AND NOT (estado = 'pendiente' AND monto > 0 AND creado < ?)`
  ).bind(d0, libera).all();
  const out = {};
  for (const r of results) { const k = claveOcupacion(r.titulo, r.ini); out[k] = (out[k] || 0) + 1; }
  return out;
}

// Cupo de una clase por su nombre. null = sin límite conocido (terapias, eventos, talleres).
export async function cupoDe(env, titulo) {
  let rows = [];
  try { ({ results: rows } = await env.DB.prepare("SELECT id, data FROM proyeccion_docs WHERE col = 'catalogo'").all()); } catch (e) { return CUPO_BASE; }
  const t = norm(base(titulo));
  for (const r of rows) {
    if (r.id.startsWith('_')) continue;
    let d; try { d = JSON.parse(r.data); } catch (e) { continue; }
    if (norm(d.titulo) !== t) continue;
    const c = Math.max(0, ...((d.horarios || []).map(h => Number(h.cupo) || 0)));
    return c > 0 ? c : CUPO_BASE;
  }
  return CUPO_BASE;
}

// ¿Ya se llenó este horario? (para negar la reserva número 13 aunque dos personas lleguen al mismo tiempo)
export async function estaLleno(env, tipo, titulo, ini) {
  if (tipo !== 'Clase' || !ini) return false;
  const cupo = await cupoDe(env, titulo);
  if (!cupo) return false;
  const ocu = await ocupacion(env, new Date(Date.parse(ini) - 1000).toISOString());
  return (ocu[claveOcupacion(titulo, ini)] || 0) >= cupo;
}

// ---------- Prioridad de miembros ----------
// Quien tiene una membresía ilimitada activa (alumno con membresía sin tope de clases, vigente hoy).
export async function esMiembroIlimitada(env, tel) {
  try {
    const hoy = new Date(Date.now() - 6 * 36e5).toISOString().slice(0, 10);
    const r = await env.DB.prepare(
      `SELECT m.id FROM membresias m JOIN alumnos a ON a.id = m.alumno_id
       WHERE substr(a.tel, -10) = ? AND m.clases IS NULL AND m.estado = 'activa' AND ? BETWEEN m.inicio AND m.fin LIMIT 1`
    ).bind(String(tel || '').replace(/\D/g, '').slice(-10), hoy).first();
    return !!r;
  } catch (e) { return false; } // aún no hay tablas del CRM
}

// Lugares que se guardan para miembros en cada clase (20 % del cupo, mínimo 1) hasta 24 h antes de empezar.
export const LUGARES_MIEMBROS = cupo => Math.max(1, Math.round(cupo * 0.2));
// ¿Esta reserva del público tomaría un lugar guardado para miembros?
export async function chocaConMiembros(env, { tipo, titulo, ini, tel, metodo }) {
  if (tipo !== 'Clase' || !ini) return false;
  if (metodo === 'credito' || metodo === 'membresia' || metodo === 'invitado') return false;
  const t0 = Date.parse(ini);
  if (isNaN(t0) || t0 - Date.now() <= 24 * 3600e3) return false; // dentro de las últimas 24 h se abre para todos
  const cupo = await cupoDe(env, titulo);
  if (!cupo || cupo < 3) return false;
  const ocu = await ocupacion(env, new Date(t0 - 1000).toISOString());
  const libres = cupo - (ocu[claveOcupacion(titulo, ini)] || 0);
  if (libres > LUGARES_MIEMBROS(cupo)) return false;
  return !(await esMiembroIlimitada(env, tel));
}

// ---------- Lista de espera ----------
let esperaLista = false;
export async function tablaEspera(env) {
  if (esperaLista) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS espera (titulo TEXT NOT NULL, ini TEXT NOT NULL, tel TEXT NOT NULL, nombre TEXT NOT NULL, clase TEXT,
     creado TEXT NOT NULL, avisado TEXT, PRIMARY KEY (titulo, ini, tel))`
  ).run();
  esperaLista = true;
}

export async function anotarEspera(env, b) {
  const nombre = String(b.nombre || '').trim().slice(0, 120);
  const tel = String(b.tel || '').replace(/\D/g, '').slice(-13);
  const titulo = base(b.titulo).slice(0, 160);
  const d = new Date(b.ini);
  if (!nombre || tel.length < 10 || !titulo || isNaN(d)) return { status: 400, body: { ok: false, error: 'Faltan datos' } };
  await tablaEspera(env);
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM espera WHERE tel = ? AND creado > ?').bind(tel, new Date(Date.now() - 864e5).toISOString()).first();
  if (n >= 10) return { status: 429, body: { ok: false, error: 'Demasiadas solicitudes' } };
  const ini = d.toISOString();
  await env.DB.prepare('INSERT OR IGNORE INTO espera (titulo, ini, tel, nombre, clase, creado) VALUES (?,?,?,?,?,?)')
    .bind(titulo, ini, tel, nombre, String(b.clase || '').slice(0, 60), new Date().toISOString()).run();
  const { lugar } = await env.DB.prepare('SELECT COUNT(*) AS lugar FROM espera WHERE titulo = ? AND ini = ? AND creado <= (SELECT creado FROM espera WHERE titulo = ? AND ini = ? AND tel = ?)')
    .bind(titulo, ini, titulo, ini, tel).first();
  return { status: 201, body: { ok: true, lugar } };
}

// Lista de espera de los próximos horarios (administración).
export async function listarEspera(env) {
  await tablaEspera(env);
  const desde = new Date(Date.now() - 3 * 3600e3).toISOString();
  const { results } = await env.DB.prepare('SELECT titulo, ini, tel, nombre, creado FROM espera WHERE ini >= ? ORDER BY ini, creado').bind(desde).all();
  return results;
}

// ---------- Aviso a administración (correo con Resend) ----------
// Secretos del Worker: RESEND_API_KEY, AVISO_EMAIL (a quién llega) y AVISO_DE (remitente de un dominio verificado en Resend).
// Si falta alguno no hace nada: la reserva se guarda igual.
export function textoAviso(r, utm) {
  const origen = utm && (utm.utm_source || utm.ref) ? [utm.utm_source || utm.ref, utm.utm_campaign].filter(Boolean).join(' · ') : 'directo';
  const cuando = r.ini ? new Date(r.ini).toLocaleString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'America/Monterrey' }) : '';
  const pago = Number(r.monto) ? `$${Number(r.monto).toLocaleString('es-MX')} · pago pendiente de verificar` : 'sin costo';
  return {
    asunto: `Nueva reserva: ${r.titulo}${cuando ? ' · ' + cuando : ''}`,
    cuerpo: `${r.nombre} (${r.tel}) reservó ${r.titulo}${cuando ? ', ' + cuando : ''}.\n${pago}.\nLlegó por: ${origen}.\nFolio ${r.folio}.\n\nVerifícala en https://sadhanaholistics.com/equipo`,
  };
}

export function avisarReserva(env, ctx, r, utm) {
  if (!env.RESEND_API_KEY || !env.AVISO_EMAIL || !env.AVISO_DE) return;
  const { asunto, cuerpo } = textoAviso(r, utm);
  const envio = fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.AVISO_DE, to: String(env.AVISO_EMAIL).split(',').map(s => s.trim()).filter(Boolean), subject: asunto, text: cuerpo }),
  }).then(res => { if (!res.ok) console.error('aviso reserva', res.status); }).catch(e => console.error('aviso reserva', e && e.message));
  if (ctx && ctx.waitUntil) ctx.waitUntil(envio);
}
