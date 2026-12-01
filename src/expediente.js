// Expediente de contratación de cada maestro (solo administración; nunca lo ve el propio maestro ni se sirve en rutas públicas).
//
//   GET  /api/crm/expediente/:id                          datos, lista de archivos (sin contenido), pagos y resumen de clases por mes
//   POST /api/crm/expediente/:id                          {datos:{...}} guarda los datos personales y de contratación
//   POST /api/crm/expediente/:id/archivos                 {tipo, nombre, mime, datos: base64} sube un archivo (máx. 1.2 MB)
//   GET  /api/crm/expediente/:id/archivos/:aid            descarga (attachment, sin caché, solo con sesión de administración)
//   POST /api/crm/expediente/:id/archivos/:aid/borrar
//   POST /api/crm/expediente/:id/pagos                    {fecha, concepto, monto}   ·   POST .../pagos/:pid/borrar
//
// Los archivos viven en la base D1 privada (base64), no en almacenamiento público. Cloudflare cifra D1 en reposo.
import { esMiaReserva } from './alcance.js';

const MAX_ARCHIVO = 1.2 * 1024 * 1024; // bytes del archivo; D1 admite filas de hasta 2 MB
const TIPOS = { contrato: 'Contrato', ine: 'INE', curp: 'CURP', domicilio: 'Comprobante de domicilio', fiscal: 'Constancia fiscal', otro: 'Otro' };
const MIMES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const CAMPOS = {
  nombre_legal: 120, curp: 18, rfc: 13, nss: 11, fecha_nacimiento: 10, telefono: 20, correo: 160, domicilio: 300,
  contacto_emergencia: 200, banco: 60, clabe: 18, tipo_contrato: 60, inicio: 10, esquema_pago: 200, notas: 1000,
};
// Escalera de pago aprobada (la misma de /proyeccion, headPay): pesos por persona presente con piso por clase.
//   pago de una clase = máx(piso, por × personas hasta (desde−1) + extra × personas desde el «desde»), y 0 si nadie llegó.
// Cada maestro puede traer su propia escalera en el contrato; si no, esta.
export const ESCALERA = { pago_piso: 150, pago_por: 40, pago_desde: 9, pago_extra: 50 };
const escaleraDe = d => Object.fromEntries(Object.entries(ESCALERA).map(([k, v]) => [k, Number(d && d[k]) > 0 ? Number(d[k]) : v]));
export function pagoClase(esc, a) {
  a = Math.round(a);
  if (a <= 0) return 0;
  const f = Math.max(2, Math.round(esc.pago_desde));
  return Math.max(esc.pago_piso, esc.pago_por * Math.min(a, f - 1) + esc.pago_extra * Math.max(0, a - (f - 1)));
}

const cab = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff' };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...cab } });
const txt = (v, max) => (v == null ? '' : String(v).trim().slice(0, max));
const ahora = () => new Date().toISOString();

let lista = false;
async function tablas(env) {
  if (lista) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS expediente (equipo_id INTEGER PRIMARY KEY, datos TEXT NOT NULL DEFAULT \'{}\', actualizado TEXT NOT NULL, actualizado_por TEXT)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS expediente_archivos (id INTEGER PRIMARY KEY AUTOINCREMENT, equipo_id INTEGER NOT NULL, tipo TEXT NOT NULL, nombre TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, contenido TEXT NOT NULL, creado TEXT NOT NULL, subido_por TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_exp_arch ON expediente_archivos (equipo_id)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS expediente_pagos (id INTEGER PRIMARY KEY AUTOINCREMENT, equipo_id INTEGER NOT NULL, fecha TEXT NOT NULL, concepto TEXT NOT NULL, monto INTEGER NOT NULL, creado TEXT NOT NULL, registrado_por TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_exp_pagos ON expediente_pagos (equipo_id)'),
  ]);
  lista = true;
}

async function leer(request, max) {
  const raw = await request.text();
  if (raw.length > max) throw Object.assign(new Error('Archivo demasiado grande (máximo 1.2 MB)'), { status: 413 });
  try { return JSON.parse(raw || '{}'); } catch (e) { throw Object.assign(new Error('JSON inválido'), { status: 400 }); }
}

// Resumen automático: clases impartidas y asistentes por mes (últimos 6 meses), según las reservas de sus clases.
async function resumenClases(env, m, esc) {
  const desde = new Date(Date.now() - 183 * 864e5).toISOString();
  const { results } = await env.DB.prepare(
    `SELECT r.titulo, r.ini, r.estado, r.detalle, c.maestro, c.asistencia FROM reservas r LEFT JOIN reserva_crm c ON c.folio = r.folio
     WHERE r.ini >= ? AND r.tipo IN ('Clase','Evento') AND r.estado IN ('confirmado','asistio')`
  ).bind(desde).all();
  const meses = {};
  for (const r of results) {
    if (!esMiaReserva(m, r)) continue;
    const mes = new Date(Date.parse(r.ini) - 6 * 36e5).toISOString().slice(0, 7);
    const o = meses[mes] ||= { mes, sesiones: new Map(), asistentes: 0 };
    const k = r.titulo.split(' + ')[0] + '|' + r.ini;
    if (!o.sesiones.has(k)) o.sesiones.set(k, 0);
    if (r.estado === 'asistio' || r.asistencia === 'vino') { o.asistentes++; o.sesiones.set(k, o.sesiones.get(k) + 1); }
  }
  return Object.values(meses).map(o => ({
    mes: o.mes, clases: o.sesiones.size, asistentes: o.asistentes,
    ganado: [...o.sesiones.values()].reduce((t, a) => t + pagoClase(esc, a), 0), // lo que le toca por la escalera, según quién llegó
  })).sort((a, b) => b.mes.localeCompare(a.mes));
}

export async function expediente(request, env, yo, partes) {
  // Defensa doble: aunque crm.js ya filtra, esta ruta jamás responde a quien no sea administración.
  if (!yo || yo.rol !== 'admin') return json({ ok: false, error: 'Solo administración' }, 403);
  const M = request.method;
  const id = Number(partes[0]);
  if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: 'Persona inválida' }, 400);
  await tablas(env);
  const m = await env.DB.prepare('SELECT id, usuario, nombre, rol, activo FROM equipo WHERE id = ?').bind(id).first();
  if (!m) return json({ ok: false, error: 'No existe esa persona' }, 404);
  const [sub, sid, accion] = [partes[1], Number(partes[2]), partes[3]];

  try {
    if (!sub && M === 'GET') {
      const [dat, arch, pag] = await Promise.all([
        env.DB.prepare('SELECT datos, actualizado, actualizado_por FROM expediente WHERE equipo_id = ?').bind(id).first(),
        env.DB.prepare('SELECT id, tipo, nombre, mime, bytes, creado, subido_por FROM expediente_archivos WHERE equipo_id = ? ORDER BY creado DESC').bind(id).all(),
        env.DB.prepare('SELECT id, fecha, concepto, monto FROM expediente_pagos WHERE equipo_id = ? ORDER BY fecha DESC, id DESC LIMIT 200').bind(id).all(),
      ]);
      let datos = {}; try { datos = JSON.parse((dat && dat.datos) || '{}'); } catch (e) {}
      const pagos = pag.results;
      const porMes = {};
      for (const p of pagos) { const k = p.fecha.slice(0, 7); porMes[k] = (porMes[k] || 0) + p.monto; }
      const esc = escaleraDe(datos);
      const clases = await resumenClases(env, m, esc);
      const mesesTodos = [...new Set([...clases.map(c => c.mes), ...Object.keys(porMes)])].sort().reverse().slice(0, 12);
      const resumen = mesesTodos.map(k => { const c = clases.find(x => x.mes === k) || {}; return { mes: k, clases: c.clases || 0, asistentes: c.asistentes || 0, ganado: c.ganado || 0, pagado: porMes[k] || 0 }; });
      return json({ ok: true, miembro: { id: m.id, nombre: m.nombre, usuario: m.usuario, rol: m.rol }, datos, actualizado: dat && dat.actualizado, actualizado_por: dat && dat.actualizado_por, escalera: esc, tipos: TIPOS, archivos: arch.results, pagos, resumen });
    }

    if (!sub && M === 'POST') {
      const b = await leer(request, 20 * 1024);
      const d = {};
      for (const [k, max] of Object.entries(CAMPOS)) {
        let v = txt((b.datos || {})[k], 400);
        if (k === 'curp' || k === 'rfc') v = v.toUpperCase().replace(/\s/g, '');
        if (k === 'clabe' || k === 'nss') v = v.replace(/\D/g, '');
        v = v.slice(0, max);
        if (v) d[k] = v;
      }
      for (const k of Object.keys(ESCALERA)) { const v = Math.round(Number((b.datos || {})[k])); if (Number.isFinite(v) && v > 0 && v !== ESCALERA[k]) d[k] = String(v); }
      await env.DB.prepare(
        'INSERT INTO expediente (equipo_id, datos, actualizado, actualizado_por) VALUES (?,?,?,?) ON CONFLICT(equipo_id) DO UPDATE SET datos = excluded.datos, actualizado = excluded.actualizado, actualizado_por = excluded.actualizado_por'
      ).bind(id, JSON.stringify(d), ahora(), yo.usuario).run();
      return json({ ok: true });
    }

    if (sub === 'archivos' && !sid && M === 'POST') {
      const b = await leer(request, Math.ceil(MAX_ARCHIVO * 1.4) + 4096);
      const tipo = TIPOS[b.tipo] ? b.tipo : 'otro';
      const mime = String(b.mime || '');
      if (!MIMES.includes(mime)) return json({ ok: false, error: 'Solo PDF o imagen (JPG, PNG, WebP)' }, 400);
      const contenido = String(b.datos || '').replace(/^data:[^,]*,/, '');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(contenido)) return json({ ok: false, error: 'Archivo inválido' }, 400);
      const bytes = Math.floor(contenido.length * 3 / 4) - (contenido.endsWith('==') ? 2 : contenido.endsWith('=') ? 1 : 0);
      if (bytes > MAX_ARCHIVO) return json({ ok: false, error: 'Archivo demasiado grande (máximo 1.2 MB). Las fotos se reducen solas; para un PDF más pesado, comprímelo.' }, 413);
      const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM expediente_archivos WHERE equipo_id = ?').bind(id).first();
      if (n >= 30) return json({ ok: false, error: 'Ya hay 30 archivos; borra alguno' }, 400);
      const nombre = txt(b.nombre, 120).replace(/[^\w.\- áéíóúñÁÉÍÓÚÑ()]/g, '_') || 'archivo';
      const r = await env.DB.prepare('INSERT INTO expediente_archivos (equipo_id, tipo, nombre, mime, bytes, contenido, creado, subido_por) VALUES (?,?,?,?,?,?,?,?)')
        .bind(id, tipo, nombre, mime, bytes, contenido, ahora(), yo.usuario).run();
      return json({ ok: true, id: r.meta.last_row_id }, 201);
    }

    if (sub === 'archivos' && sid && !accion && M === 'GET') {
      const f = await env.DB.prepare('SELECT nombre, mime, contenido FROM expediente_archivos WHERE id = ? AND equipo_id = ?').bind(sid, id).first();
      if (!f) return json({ ok: false, error: 'No existe ese archivo' }, 404);
      const bin = Uint8Array.from(atob(f.contenido), c => c.charCodeAt(0));
      return new Response(bin, { headers: { 'content-type': f.mime, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.nombre)}`, ...cab } });
    }
    if (sub === 'archivos' && sid && accion === 'borrar' && M === 'POST') {
      await env.DB.prepare('DELETE FROM expediente_archivos WHERE id = ? AND equipo_id = ?').bind(sid, id).run();
      return json({ ok: true });
    }

    if (sub === 'pagos' && !sid && M === 'POST') {
      const b = await leer(request, 4 * 1024);
      const fecha = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '') ? b.fecha : null;
      const monto = Math.round(Number(b.monto));
      const concepto = txt(b.concepto, 120);
      if (!fecha || !concepto || !Number.isFinite(monto) || monto <= 0) return json({ ok: false, error: 'Pon fecha, concepto y monto' }, 400);
      await env.DB.prepare('INSERT INTO expediente_pagos (equipo_id, fecha, concepto, monto, creado, registrado_por) VALUES (?,?,?,?,?,?)').bind(id, fecha, concepto, monto, ahora(), yo.usuario).run();
      return json({ ok: true }, 201);
    }
    if (sub === 'pagos' && sid && accion === 'borrar' && M === 'POST') {
      await env.DB.prepare('DELETE FROM expediente_pagos WHERE id = ? AND equipo_id = ?').bind(sid, id).run();
      return json({ ok: true });
    }
  } catch (e) {
    if (e && e.status) return json({ ok: false, error: e.message }, e.status);
    throw e;
  }
  return json({ ok: false, error: 'No encontrado' }, 404);
}
