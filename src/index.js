// Worker de sadhanaholistics.com.
// Casi todo lo sirve Cloudflare directo desde public/ (sin invocar el Worker).
// Solo pasan por aquí las rutas de run_worker_first (wrangler.jsonc):
//  - www.sadhanaholistics.com → 301 al dominio sin www.
//  - /audios/* → respuesta 206 con Range (Safari lo necesita para reproducir).
//  - /api/* y /admin → reservas en D1 (ver src/api.js).
//  - /equipo, /api/crm/* y /api/confirmar → CRM y panel del equipo (ver src/crm.js).
//  - /entrar y /salir → inicio de sesión del equipo con cookie de 90 días (ver src/sesion.js).
import { esMedia, servirConRango } from './range.js';
import { esApi, api } from './api.js';
import { esCRM, crm, resumenKpisDeLosLunes } from './crm.js';
import { esSesion, sesion } from './sesion.js';
import { correosProgramados } from './recordatorios.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.hostname === 'www.sadhanaholistics.com') {
      url.hostname = 'sadhanaholistics.com';
      return Response.redirect(url.toString(), 301);
    }
    if (esSesion(url.pathname)) return sesion(request, env);
    if (esCRM(url.pathname)) return crm(request, env);
    if (esApi(url.pathname)) return api(request, env, ctx);
    if (esMedia(url.pathname)) return servirConRango(request, env, ctx);
    return env.ASSETS.fetch(request);
  },
  // Lunes 8:00 am (Monterrey): guarda el resumen de KPIs de la semana anterior (wrangler.jsonc → triggers).
  async scheduled(event, env, ctx) {
    if (event.cron === '*/15 * * * *') { if (env.DB) ctx.waitUntil(correosProgramados(env).catch(e => console.error('correos programados', e && e.stack ? e.stack : e))); return; }
    if (env.DB) ctx.waitUntil(resumenKpisDeLosLunes(env).catch(e => console.error('resumen kpis', e && e.stack ? e.stack : e)));
  },
};
