// Foto de solo lectura del estado real de Sadhana, para que Claude (u otra herramienta) trabaje con datos actuales.
//
//   GET /api/estado        encabezado  Authorization: Bearer <ESTADO_CLAVE>   (secreto del Worker)
//
// Entrega: clases con horarios y cupos, ocupación de los próximos horarios, paquetes y precio fundador, terapias,
// sala, votos por horario (solo conteos), embudo por origen de los últimos 30 días y el estado de Proyección
// (pendientes, escenarios, meta, presupuesto vs real, KPIs).
// NO entrega: nombres, teléfonos, correos ni folios de alumnos; votantes; expedientes, usuarios o claves del equipo;
// notas libres de las tareas. Sin ESTADO_CLAVE configurada el endpoint no existe (404).
import { tablaVotos } from './api.js';
import { configPublica } from './sala.js';
import { ocupacion } from './cupo.js';
import { resumenOrigen } from './crm.js';

const MTY = -6 * 3600e3;
const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
  });

export const esEstado = pathname => pathname === '/api/estado';

function iguales(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0);
  return d === 0;
}

const parse = s => { try { return JSON.parse(s); } catch (e) { return null; } };
const pick = (o, ks) => Object.fromEntries(ks.filter(k => o && o[k] !== undefined).map(k => [k, o[k]]));

async function seguro(fn, falla, nombre) {
  try { return await fn(); } catch (e) { falla.push(nombre); return null; }
}

export async function estado(request, env) {
  if (!env.ESTADO_CLAVE) return json({ ok: false, error: 'No encontrado' }, 404);
  if (request.method !== 'GET') return json({ ok: false, error: 'Método no permitido' }, 405);
  const h = request.headers.get('authorization') || '';
  const clave = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!clave || !iguales(clave, env.ESTADO_CLAVE)) return json({ ok: false, error: 'No autorizado' }, 401);
  if (!env.DB) return json({ ok: false, error: 'Base de datos no configurada' }, 503);

  const noLeido = []; // secciones que no se pudieron leer (se informa, no se inventa)
  const ahora = new Date();

  // Directorio, paquetes, fundadores, terapias y sala (proyeccion_docs, col 'catalogo').
  const cat = await seguro(async () => (await env.DB.prepare("SELECT id, data, actualizado FROM proyeccion_docs WHERE col = 'catalogo'").all()).results, noLeido, 'catalogo') || [];
  const clases = [];
  let fundadores = null, paquetes = null, terapias = null, sala = null;
  for (const r of cat) {
    const d = parse(r.data);
    if (!d) continue;
    if (r.id === '_fundadores') fundadores = pick(d, ['cupo', 'tomados', 'descuento']);
    else if (r.id === '_paquetes') paquetes = { publicar: !!d.publicar, items: d.items || [], promo: d.promo || null, actualizado: r.actualizado };
    else if (r.id === '_terapias') terapias = (d.items || []).map(t => pick(t, ['id', 'titulo', 'nombre', 'guia', 'estado', 'precio', 'duracion', 'dur']));
    else if (r.id === '_sala') sala = configPublica(d);
    else if (!r.id.startsWith('_'))
      clases.push({
        id: r.id, actualizado: r.actualizado,
        ...pick(d, ['titulo', 'guia', 'fam', 'estado', 'intensidad', 'regula', 'desc', 'orden']),
        horarios: (d.horarios || []).map(x => pick(x, ['dia', 'h', 'm', 'dur', 'cupo', 'precio'])),
      });
  }
  clases.sort((a, b) => (Number(a.orden) || 99) - (Number(b.orden) || 99));

  const ocup = await seguro(() => ocupacion(env), noLeido, 'ocupacion');

  // Votos: solo conteos por clase, día, hora y combinación. Sin nombres ni teléfonos.
  const votos = await seguro(async () => {
    await tablaVotos(env);
    const { results } = await env.DB.prepare('SELECT clase, titulo, dias, horas, slots, modalidad FROM votos').all();
    const m = new Map();
    for (const v of results) {
      if (!m.has(v.clase)) m.set(v.clase, { clase: v.clase, titulo: v.titulo || v.clase, personas: 0, dias: {}, horas: {}, combos: {}, modalidad: {} });
      const c = m.get(v.clase), dias = parse(v.dias) || [], horas = parse(v.horas) || [], slots = v.slots ? parse(v.slots) : null;
      c.personas++;
      for (const d of dias) c.dias[d] = (c.dias[d] || 0) + 1;
      for (const x of horas) c.horas[x] = (c.horas[x] || 0) + 1;
      if (slots) for (const k of slots) c.combos[k] = (c.combos[k] || 0) + 1;
      else for (const d of dias) for (const x of horas) c.combos[d + '-' + x] = (c.combos[d + '-' + x] || 0) + 1;
      const mo = v.modalidad || 'Presencial'; c.modalidad[mo] = (c.modalidad[mo] || 0) + 1;
    }
    return [...m.values()]
      .map(c => ({ ...c, top: Object.entries(c.combos).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => ({ dia_hora: k, n })) }))
      .sort((a, b) => b.personas - a.personas);
  }, noLeido, 'votos');

  const embudo = await seguro(() => resumenOrigen(env), noLeido, 'embudo_por_origen');

  // Proyección Sadhana (datos que guarda la herramienta en D1).
  const docs = async col => (await seguro(async () => (await env.DB.prepare('SELECT id, data, actualizado FROM proyeccion_docs WHERE col = ?').bind(col).all()).results
    .map(r => ({ id: r.id, actualizado: r.actualizado, data: parse(r.data) || {} })), noLeido, 'proyeccion_' + col)) || [];
  const [tasks, escenarios, meta, actuals, invest, kpis] = await Promise.all(['tasks', 'escenarios', 'meta', 'actuals', 'invest', 'kpis'].map(docs));
  const ultimo = [...tasks, ...escenarios, ...meta, ...actuals, ...invest, ...kpis, ...cat].map(r => r.actualizado).filter(Boolean).sort().pop() || null;

  return json({
    ok: true,
    generado: ahora.toISOString(),
    generado_monterrey: new Date(ahora.getTime() + MTY).toISOString().replace('Z', '').replace('T', ' ').slice(0, 16),
    ultimo_cambio_en_datos: ultimo,
    no_se_pudo_leer: noLeido,
    nota: 'Foto de solo lectura. Sin datos personales de alumnos ni expedientes de maestros. Citar siempre la fecha de «generado».',
    directorio: { clases, fundadores, paquetes, terapias, sala },
    ocupacion_proximos_horarios: ocup,
    votos_por_horario: votos,
    embudo_por_origen_30_dias: embudo,
    proyeccion: {
      pendientes: tasks.map(t => ({ id: t.id, actualizado: t.actualizado, ...pick(t.data, ['title', 'type', 'area', 'owner', 'status', 'progress', 'start', 'due', 'milestone', 'parent', 'deps', 'urgent', 'important', 'countermeasure']) })),
      escenarios: escenarios.map(e => ({ id: e.id, actualizado: e.actualizado, ...e.data })),
      meta: meta.map(e => ({ id: e.id, actualizado: e.actualizado, ...e.data })),
      presupuesto_vs_real: actuals.map(e => ({ id: e.id, actualizado: e.actualizado, ...e.data })),
      inversion: invest.map(e => ({ id: e.id, actualizado: e.actualizado, ...e.data })),
      kpis: kpis.map(e => ({ id: e.id, actualizado: e.actualizado, ...e.data })),
    },
  });
}
