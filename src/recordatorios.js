// Correos al cliente para asegurar que llegue a su clase (Resend) + archivo de calendario .ics.
//
//   confirmación  → al reservar (con el .ics adjunto, enlace para confirmar/cambiar y qué llevar)
//   r24           → 24 h antes (solo si la reserva se hizo con más de 3 h de margen)
//   r2            → 2 h antes, con cómo llegar
//   despues       → ~2 h después de la clase: gracias o reagenda (sin acusar: puede que sí haya venido)
//   GET /api/ics?f=FOLIO&t=TOKEN → descarga el .ics de esa reserva (lo usa el correo y /confirmar/)
//
// Secretos del Worker (los mismos del aviso a administración): RESEND_API_KEY y AVISO_DE (remitente de un dominio
// verificado en Resend). Opcional: CORREO_RESPUESTA (reply-to). Sin ellos no manda nada y la reserva se guarda igual.
// Cada correo se manda una sola vez por folio (tabla `correos`). El cron corre cada 15 min (wrangler.jsonc).

const FOLIO = /^SAD-[A-Z0-9]{2,8}-\d{4}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,40}$/;
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const SITIO = 'https://sadhanaholistics.com';
const WA = '528115458500';
const DIRECCION = 'Sadhana Holistics, P.º del Acueducto 430, Local 18, Satélite Acueducto, Sexto Sector, 64979 Monterrey, N.L.';
const MAPA = 'https://maps.app.goo.gl/vaXKCNu2pZtEAvrr9';
const HORA = 3600e3;

// Texto editable (confirmar con Diego/Isa): qué llevar y cómo llegar.
const QUE_LLEVAR = ['Ropa cómoda en la que te puedas mover', 'Una botella de agua', 'Llega 10 minutos antes para acomodarte con calma'];
const LLEGAR = 'Estamos en el Local 18, dentro de la plaza del P.º del Acueducto 430 (Satélite Acueducto, Sexto Sector). Si te pierdes, escríbenos por WhatsApp y te guiamos.';
const POLITICA = 'Si necesitas cambiar tu clase, avísanos con 24 horas o más y la cambiamos sin perder tu sesión. Con menos tiempo, la sesión se considera tomada.';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const base = t => String(t || '').split(' + ')[0].trim();
const cuando = iso => new Date(iso).toLocaleString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'America/Monterrey' });

export const configurado = env => !!(env.RESEND_API_KEY && env.AVISO_DE);

// ---------- Tablas y tokens ----------
let lista = false;
async function tablaCorreos(env) {
  if (lista) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS correos (folio TEXT NOT NULL, tipo TEXT NOT NULL, enviado TEXT NOT NULL, PRIMARY KEY (folio, tipo))').run();
  lista = true;
}

function nuevoToken() {
  const a = crypto.getRandomValues(new Uint8Array(18));
  let s = ''; for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function asegurarToken(env, folio) {
  const r = await env.DB.prepare('SELECT token FROM reserva_crm WHERE folio = ?').bind(folio).first();
  if (r && r.token) return r.token;
  const token = nuevoToken();
  await env.DB.prepare(
    `INSERT INTO reserva_crm (folio, token) VALUES (?,?)
     ON CONFLICT(folio) DO UPDATE SET token = COALESCE(reserva_crm.token, excluded.token)`
  ).bind(folio, token).run();
  return (await env.DB.prepare('SELECT token FROM reserva_crm WHERE folio = ?').bind(folio).first()).token;
}

// ---------- Calendario .ics ----------
const duracion = r => (/evento|formaci|inscrip/i.test(r.tipo || '') ? 120 : 60);
const fmtUTC = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const ics = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

export function icsDe(r, enlaces) {
  const ini = new Date(r.ini), fin = new Date(+ini + duracion(r) * 60e3);
  const nota = `Folio ${r.folio}. Llega 10 minutos antes.${enlaces ? `\nConfirma o cambia tu clase: ${enlaces.confirmar}` : ''}\nCómo llegar: ${MAPA}`;
  const L = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Sadhana//Reserva//ES', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT', `UID:${r.folio}@sadhanaholistics.com`, `DTSTAMP:${fmtUTC(new Date())}`,
    `DTSTART:${fmtUTC(ini)}`, `DTEND:${fmtUTC(fin)}`, `SUMMARY:${ics(base(r.titulo) + ' · Sadhana')}`,
    `LOCATION:${ics(DIRECCION)}`, `DESCRIPTION:${ics(nota)}`, `URL:${MAPA}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Mañana tienes clase en Sadhana', 'TRIGGER:-P1D', 'END:VALARM',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Tu clase en Sadhana empieza en 2 horas', 'TRIGGER:-PT2H', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ];
  return L.join('\r\n');
}

export function gcalDe(r) {
  const ini = new Date(r.ini), fin = new Date(+ini + duracion(r) * 60e3);
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent(base(r.titulo) + ' · Sadhana') +
    '&dates=' + fmtUTC(ini) + '/' + fmtUTC(fin) + '&details=' + encodeURIComponent(`Folio ${r.folio}. Llega 10 minutos antes. Cómo llegar: ${MAPA}`) +
    '&location=' + encodeURIComponent(DIRECCION);
}

export async function descargarIcs(url, env) {
  const f = url.searchParams.get('f') || '', t = url.searchParams.get('t') || '';
  if (!FOLIO.test(f) || !TOKEN.test(t)) return new Response('Enlace no válido', { status: 404 });
  const r = await env.DB.prepare('SELECT r.*, c.token FROM reservas r JOIN reserva_crm c ON c.folio = r.folio WHERE r.folio = ?').bind(f).first();
  if (!r || !r.ini || r.token !== t) return new Response('Enlace no válido', { status: 404 });
  return new Response(icsDe(r, { confirmar: `${SITIO}/confirmar/?f=${f}&t=${t}` }), {
    headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': `attachment; filename="sadhana-${f}.ics"`, 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
  });
}

// ---------- Correo ----------
function plantilla({ titulo, saludo, cuerpo, botones, bloques }) {
  const btn = (b, p) => `<a href="${esc(b.url)}" style="display:block;text-align:center;text-decoration:none;font-weight:700;border-radius:999px;padding:14px 18px;margin:8px 0;${p ? 'background:#a45a2a;color:#fff' : 'border:1px solid #d9c9b8;color:#2a1424'}">${esc(b.t)}</a>`;
  return `<!doctype html><html lang="es"><body style="margin:0;background:#f7f1ea;font-family:Helvetica,Arial,sans-serif;color:#2a1424">
<div style="max-width:520px;margin:0 auto;padding:24px 16px">
<div style="background:#fffdf9;border:1px solid #e6d9cc;border-radius:22px;padding:26px 22px">
<p style="margin:0 0 4px;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#8a3a55">Sadhana Holistics</p>
<h1 style="margin:0 0 12px;font-size:22px;line-height:1.25">${esc(titulo)}</h1>
<p style="margin:0 0 14px;font-size:16px;line-height:1.5">${esc(saludo)}</p>
${cuerpo ? `<p style="margin:0 0 14px;font-size:16px;line-height:1.5">${cuerpo}</p>` : ''}
${(bloques || []).join('')}
${(botones || []).map((b, i) => btn(b, i === 0)).join('')}
<p style="margin:18px 0 0;font-size:13px;line-height:1.5;color:#6b5560">${esc(DIRECCION)}<br><a href="${MAPA}" style="color:#a45a2a">Cómo llegar</a> · <a href="https://wa.me/${WA}" style="color:#a45a2a">WhatsApp 81 1545 8500</a></p>
</div>
<p style="font-size:12px;color:#8b7782;text-align:center;margin:14px 0 0">Recibes este correo porque reservaste en sadhanaholistics.com · <a href="${SITIO}/privacidad/" style="color:#8b7782">Aviso de privacidad</a></p>
</div></body></html>`;
}

const bloque = (t, items) => `<div style="background:#f7f1ea;border-radius:14px;padding:14px 16px;margin:0 0 14px"><p style="margin:0 0 6px;font-weight:700;font-size:14px">${esc(t)}</p>${items.map(i => `<p style="margin:0 0 4px;font-size:14px;line-height:1.45">${i}</p>`).join('')}</div>`;

function armar(tipo, r, enlaces) {
  const nombre = String(r.nombre || '').split(' ')[0] || 'hola';
  const clase = base(r.titulo), fecha = cuando(r.ini);
  const pendiente = r.estado === 'pendiente' && Number(r.monto) > 0;
  const datos = bloque('Tu reserva', [`<b>${esc(clase)}</b>`, esc(fecha), `Folio ${esc(r.folio)}`]);
  const cal = { t: 'Agregar a Google Calendar', url: gcalDe(r) };
  const icsBtn = { t: 'Descargar para Apple / Outlook (.ics)', url: enlaces.ics };
  const confirmar = { t: 'Confirmar que voy', url: enlaces.confirmar };
  const cambiar = { t: 'Cambiar o cancelar mi clase', url: enlaces.confirmar };
  const llevar = bloque('Qué llevar', QUE_LLEVAR.map(esc));
  const llegar = bloque('Cómo llegar', [esc(LLEGAR)]);
  const pago = pendiente ? bloque('Tu pago sigue por verificar', ['Envíanos tu comprobante por WhatsApp para que tu lugar quede confirmado.']) : '';

  if (tipo === 'confirmacion') return {
    asunto: pendiente ? `Tu lugar está apartado: ${clase}` : `Confirmado: ${clase} · ${fecha}`,
    html: plantilla({ titulo: pendiente ? 'Tu lugar está apartado' : 'Tu lugar está confirmado', saludo: `Hola ${nombre}, te esperamos en Sadhana.`, bloques: [datos, pago, llevar, llegar, bloque('Cambios', [esc(POLITICA)])], botones: [cal, icsBtn, confirmar] }),
    text: `Hola ${nombre}, ${pendiente ? 'tu lugar está apartado' : 'tu lugar está confirmado'}: ${clase}, ${fecha}. Folio ${r.folio}.\n${pendiente ? 'Envía tu comprobante por WhatsApp.\n' : ''}Qué llevar: ${QUE_LLEVAR.join('; ')}.\n${LLEGAR}\n${POLITICA}\nConfirmar o cambiar: ${enlaces.confirmar}\nGoogle Calendar: ${gcalDe(r)}\n${DIRECCION}\n${MAPA}`,
  };
  if (tipo === 'r24') return {
    asunto: `Mañana: ${clase} en Sadhana`,
    html: plantilla({ titulo: 'Mañana te esperamos', saludo: `Hola ${nombre}, un recordatorio de tu clase.`, bloques: [datos, pago, llevar, bloque('Si no puedes venir', [esc(POLITICA), 'Un toque y liberamos tu lugar para alguien de la lista de espera.'])], botones: [confirmar, { t: 'No podré ir', url: enlaces.confirmar }] }),
    text: `Hola ${nombre}, mañana te esperamos: ${clase}, ${fecha}. Confirma con un toque: ${enlaces.confirmar}\n${DIRECCION}\n${MAPA}`,
  };
  if (tipo === 'r2') return {
    asunto: `En 2 horas: ${clase}`,
    html: plantilla({ titulo: 'Tu clase empieza en 2 horas', saludo: `Hola ${nombre}, ya casi.`, bloques: [datos, llegar, bloque('Recuerda', ['Llega 10 minutos antes para acomodarte con calma.'])], botones: [{ t: 'Cómo llegar', url: MAPA }, { t: 'No llego, avisar', url: enlaces.confirmar }] }),
    text: `Hola ${nombre}, tu clase ${clase} empieza a las ${new Date(r.ini).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Monterrey' })}. Llega 10 minutos antes. ${MAPA}`,
  };
  return { // despues
    asunto: `Gracias por practicar con nosotros · ${clase}`,
    html: plantilla({ titulo: 'Gracias por venir', saludo: `Hola ${nombre}, esperamos que tu práctica te haya sentado bien.`, cuerpo: 'Si hoy no pudiste venir, no pasa nada: elige otro horario y lo reagendamos.', botones: [{ t: 'Elegir otro horario', url: `${SITIO}/#agenda` }, { t: 'Escribirnos por WhatsApp', url: `https://wa.me/${WA}?text=${encodeURIComponent(`Hola Sadhana, soy ${r.nombre}. Quiero reagendar mi reserva ${r.folio}.`)}` }] }),
    text: `Hola ${nombre}, gracias por practicar con nosotros. Si no pudiste venir, reagenda aquí: ${SITIO}/#agenda o por WhatsApp https://wa.me/${WA}`,
  };
}

async function mandar(env, to, { asunto, html, text }, adjuntos) {
  const cuerpo = { from: env.AVISO_DE, to: Array.isArray(to) ? to : [to], subject: asunto, html, text };
  if (env.CORREO_RESPUESTA) cuerpo.reply_to = env.CORREO_RESPUESTA;
  if (adjuntos) cuerpo.attachments = adjuntos;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify(cuerpo),
  });
  if (!res.ok) console.error('correo cliente', res.status, (await res.text()).slice(0, 200));
  return res.ok;
}

// Manda un tipo de correo una sola vez por folio. Devuelve true si salió.
async function enviarUna(env, r, tipo) {
  if (!configurado(env) || !EMAIL.test(r.email || '') || !r.ini || isNaN(Date.parse(r.ini))) return false;
  await tablaCorreos(env);
  const marca = await env.DB.prepare('INSERT OR IGNORE INTO correos (folio, tipo, enviado) VALUES (?,?,?)').bind(r.folio, tipo, new Date().toISOString()).run();
  if (!marca.meta.changes) return false; // ya salió
  try {
    const token = await asegurarToken(env, r.folio);
    const enlaces = { confirmar: `${SITIO}/confirmar/?f=${r.folio}&t=${token}`, ics: `${SITIO}/api/ics?f=${r.folio}&t=${token}` };
    const msg = armar(tipo, r, enlaces);
    const adj = tipo === 'confirmacion' ? [{ filename: `sadhana-${r.folio}.ics`, content: btoa(unescape(encodeURIComponent(icsDe(r, enlaces)))), content_type: 'text/calendar; charset=utf-8; method=PUBLISH' }] : null;
    const ok = await mandar(env, r.email, msg, adj);
    if (!ok) await env.DB.prepare('DELETE FROM correos WHERE folio = ? AND tipo = ?').bind(r.folio, tipo).run(); // reintenta en el siguiente ciclo
    else if (tipo !== 'confirmacion') await env.DB.prepare('UPDATE reserva_crm SET recordado = ? WHERE folio = ?').bind(new Date().toISOString(), r.folio).run();
    return ok;
  } catch (e) {
    console.error('correo cliente', tipo, e && e.message);
    await env.DB.prepare('DELETE FROM correos WHERE folio = ? AND tipo = ?').bind(r.folio, tipo).run().catch(() => {});
    return false;
  }
}

// Al guardar una reserva nueva (api.js). `r` trae folio, nombre, email, titulo, tipo, ini, monto, estado.
export function correoConfirmacion(env, ctx, r) {
  if (!configurado(env) || !r.ini) return;
  const p = enviarUna(env, r, 'confirmacion').catch(e => console.error('confirmación', e && e.message));
  if (ctx && ctx.waitUntil) ctx.waitUntil(p);
}

// Cron cada 15 min: recordatorios de 24 h y 2 h, y el «gracias / reagenda» de después.
export async function correosProgramados(env) {
  if (!env.DB || !configurado(env)) return { enviados: 0 };
  const ahora = Date.now();
  const { results } = await env.DB.prepare(
    `SELECT r.*, c.asistencia FROM reservas r LEFT JOIN reserva_crm c ON c.folio = r.folio
     WHERE r.ini >= ? AND r.ini <= ? AND r.estado != 'cancelado' AND r.email != '' AND r.tipo IN ('Clase','Evento','Terapia 1:1','Clase + paquete','Inscripción')
     ORDER BY r.ini LIMIT 200`
  ).bind(new Date(ahora - 30 * HORA).toISOString(), new Date(ahora + 25 * HORA).toISOString()).all();
  let enviados = 0;
  for (const r of results) {
    const falta = Date.parse(r.ini) - ahora;
    if (isNaN(falta) || r.asistencia === 'no_ira') continue;
    // Un apartado sin pagar de más de 24 h ya liberó su lugar.
    if (r.estado === 'pendiente' && Number(r.monto) > 0 && ahora - Date.parse(r.creado) > 24 * HORA) continue;
    let tipo = null;
    if (falta > 0 && falta <= 2 * HORA) tipo = 'r2';
    else if (falta > 3 * HORA && falta <= 24 * HORA) tipo = 'r24';
    else if (falta <= -2 * HORA && falta > -26 * HORA && r.estado !== 'asistio' && r.tipo === 'Clase' && r.asistencia !== 'vino') tipo = 'despues';
    if (!tipo) continue;
    if (await enviarUna(env, r, tipo)) enviados++;
    if (enviados >= 40) break;
  }
  return { enviados };
}

// Alguien avisó que no irá: se libera su lugar y se avisa a administración quién espera (con enlace de WhatsApp).
export async function lugarLiberado(env, folio) {
  if (!configurado(env) || !env.AVISO_EMAIL) return;
  const r = await env.DB.prepare('SELECT titulo, ini, nombre FROM reservas WHERE folio = ?').bind(folio).first();
  if (!r || !r.ini || Date.parse(r.ini) < Date.now()) return;
  let espera = [];
  try { ({ results: espera } = await env.DB.prepare('SELECT nombre, tel FROM espera WHERE titulo = ? AND ini = ? AND avisado IS NULL ORDER BY creado').bind(base(r.titulo), new Date(r.ini).toISOString()).all()); } catch (e) { return; }
  if (!espera.length) return;
  const f = cuando(r.ini);
  const lineas = espera.map(e => `${e.nombre}: https://wa.me/${e.tel.length === 10 ? '52' + e.tel : e.tel}?text=${encodeURIComponent(`Hola ${e.nombre.split(' ')[0]}, se liberó un lugar en ${base(r.titulo)} (${f}). ¿Lo quieres?`)}`);
  await mandar(env, String(env.AVISO_EMAIL).split(',').map(s => s.trim()).filter(Boolean), {
    asunto: `Se liberó un lugar: ${base(r.titulo)} · ${f}`,
    html: `<p>${esc(r.nombre)} avisó que no irá a <b>${esc(base(r.titulo))}</b> (${esc(f)}). En la lista de espera:</p><ul>${espera.map((e, i) => `<li><a href="${esc(lineas[i].split(': ')[1])}">${esc(e.nombre)}</a></li>`).join('')}</ul>`,
    text: `${r.nombre} avisó que no irá a ${base(r.titulo)} (${f}). En espera:\n${lineas.join('\n')}`,
  }).catch(() => {});
}
