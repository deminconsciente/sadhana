# sadhanaholistics.com

Sitio de Sadhana en un Cloudflare Worker, con el mismo flujo que www.deminconsciente.com:
**publicar = `git push` a `main`** (Cloudflare Workers Builds construye y publica en ~1 min).

## Páginas

| URL | Archivo |
|---|---|
| sadhanaholistics.com/ | `public/index.html` (landing oficial de Sadhana) |
| sadhanaholistics.com/om/ | `public/om/index.html` (El Poder del OM) |
| sadhanaholistics.com/reservar/ | enlace corto que abre la renta de la sala en el sitio (`/?renta=sala`), conservando los utm_* |
| audio de la prueba | `public/audios/om-prueba-1min.mp3` |
| recursos compartidos | `public/assets/` (Glacial Indifference, logo secundario, sello, foto de velas) |

Página nueva = carpeta nueva en `public/` con su `index.html` (ej. `public/residencia/index.html` → `/residencia/`).
www.sadhanaholistics.com redirige al dominio sin www. Los audios pasan por `src/range.js`
para responder 206, porque Safari no reproduce audio sin Range.

## Workers Builds (configuración en el dashboard)

- Repositorio: este, rama `main`. Directorio raíz: `/`
- Build: `npm ci` · Deploy: `npm run deploy` · Ramas que no son main: `npm run preview`

## Correo (Google Workspace): NO BORRAR estos registros DNS

- MX `@` → `smtp.google.com` (prioridad 1)
- TXT `@` → `v=spf1 include:_spf.google.com ~all`
- TXT `google._domainkey` → `v=DKIM1; k=rsa; p=…` (DKIM de Workspace)
- Cualquier TXT `google-site-verification=…` y `_dmarc` si existen
- Todos en "DNS only" (nube gris).

Los A de Squarespace (198.185.159.144/145, 198.49.23.144/145) y el CNAME `www → ext-sq.squarespace.com`
se borran: los reemplazan los dominios personalizados del Worker.

## Probar en local

`npm install && npm run dev` → http://localhost:8787 · `npm run check` = dry-run del deploy.

## Reservas, CRM y panel del equipo (base D1 `sadhana_crm`)

| URL | Para quién | Archivo |
|---|---|---|
| /equipo | Diego, Isa, Diane y quien tenga acceso: agenda del día, pagos por verificar, alta manual, fichas de alumno, membresías y accesos | `src/equipo.html` + `src/crm.js` |
| /confirmar/?f=FOLIO&t=TOKEN | El cliente confirma o avisa que no va (el enlace sale del botón "Pedir confirmación") | `public/confirmar/index.html` |
| /admin | Panel anterior de reservas (solo clave maestra) | `src/admin.html` + `src/api.js` |
| /api/crm/resumen?mes=YYYY-MM | Números del mes para Proyección Sadhana (solo administración) | `src/crm.js` |

- **Permisos (se validan en el servidor, `src/crm.js` y `src/alcance.js`)**: administración ve todo. Un maestro solo ve las reservas de sus clases (la guía del ticket o `reserva_crm.maestro` coincide con su nombre o usuario), con nombre y teléfono pero sin montos, correo, paquetes ni cobros. Puede pasar lista (`{vino:true}`), anotar y registrar a quien llegó (queda «pendiente» sin cobro). No puede confirmar pagos, crear membresías, ni leer Proyección, KPIs, Directorio ni Equipo (403).
- Esquema: `migrations/0001_reservas.sql` y `0002_crm.sql`. Cada visita es una fila de `reservas`; las fichas (`alumnos`) se ligan por teléfono.
- Entrar: sadhanaholistics.com/entrar (o abre /equipo, /proyeccion o /admin y te lleva ahí). Tu nombre o correo + la clave maestra `ADMIN_CLAVE` (secreto del Worker) entra como administración; cada maestro entra con su usuario y clave propia (se crean en la pestaña Equipo). Queda una cookie firmada de 90 días que se renueva sola con el uso; /salir la borra. El formulario es normal, así que el navegador ofrece guardar la clave. Cambiar `ADMIN_CLAVE` cierra todas las sesiones de clave maestra; cambiar la clave de un maestro o desactivarlo cierra la suya. El acceso viejo por Basic Auth sigue funcionando (`src/sesion.js`).
- Local: `printf 'ADMIN_CLAVE=prueba\n' > .dev.vars && npx wrangler d1 migrations apply sadhana_crm --local && npm run dev`.

## Arranque de clases (4 de enero de 2027)
Ninguna clase ni evento se puede reservar para una fecha anterior. Para cambiar la fecha hay que editar dos lugares: `INICIO_CLASES` en `src/inicio.js` (el servidor rechaza con `antes_del_inicio`, y la mensualidad corre desde ese día) y `CONFIG.inicioClases` en `public/index.html` (respaldo; `/api/catalogo` manda la del servidor y la página la usa). Terapias 1:1 y renta de sala no entran en la regla.

## Sala única y renta por hora (`src/sala.js`)

- Hay una sola sala. La sección **«Soy terapeuta»** de `public/index.html` (mismo flujo de reserva, datos, pago y ticket que el resto del sitio) pide la disponibilidad a `GET /api/sala/disponibilidad` y aparta con `POST /api/sala/reservar`. Cuentan como ocupado: clases (directorio activo + bloques base), eventos y bloqueos propios, terapias 1:1 y rentas apartadas, con 15 min de margen; lunes a viernes.
- El apartado es atómico en D1 (`sala_ocupacion`, migración `0005_sala.sql`; el Worker también la crea sola). Una renta pendiente libera la sala a las 24 h; cancelarla en /equipo la libera de inmediato.
- **Paquetes de horas**: se compran como reserva («Paquete de horas»); al confirmar el pago en /equipo se abre una membresía «Paquete N h de sala» (clases = horas). Al rentar, «Tengo un paquete de horas» descuenta de ahí con el mismo WhatsApp.
- **/equipo → Directorio → Sala y rentas** edita todo en el documento `_sala` (`proyeccion_docs`, col `catalogo`): precios por hora, bloque mensual, paquetes de horas, horario, fines de semana, días cerrados, bloqueos y eventos, clave del calendario. Lo público sale en `/api/catalogo` (`sala`).
- **Calendario** `GET /api/sala/calendario.ics?t=CLAVE`: se suscribe una vez en Google Calendar («Desde URL») y trae rentas, terapias, clases y eventos de la sala. Sin clave configurada responde 404.
- `salaKpis(env, desde, hasta)` (exportada) da horas libres, ocupación e ingreso por renta para el tablero de KPIs. El origen UTM de cada renta va en `reservas.utm`.

## Cupo, lista de espera, membresía automática y aviso por correo

- `src/cupo.js`: `GET /api/ocupacion` (personas por horario, sin datos personales), `POST /api/espera` (lista de espera de un horario lleno) y `GET /api/crm/espera` (administración). La reserva que rebasa el cupo (del directorio, 12 por defecto) recibe 409 `lleno`; una reserva con pago pendiente libera su lugar a las 24 h.
- Al confirmar el pago de un paquete de clases (solo o con una clase) se crea la membresía sola (30 días; ilimitado sin tope), una vez por folio.
- `GET /api/crm/origen`: reservas por fuente:campaña de los últimos 30 días; también se ve en Hoy.
- Aviso por correo a administración al entrar una reserva (Resend). Secretos del Worker: `RESEND_API_KEY`, `AVISO_EMAIL` (uno o varios, separados por coma) y `AVISO_DE` (remitente de un dominio verificado). Sin ellos no hace nada y la reserva se guarda igual.

## Foto de solo lectura para Claude (`GET /api/estado`, `src/estado.js`)

- Entrega clases con horarios y cupos, ocupación de los próximos horarios, paquetes y precio fundador, terapias, sala, votos por horario (solo conteos), embudo por origen (30 días) y los datos de Proyección (pendientes sin notas, escenarios, meta, presupuesto vs real, KPIs). Indica `generado`, `ultimo_cambio_en_datos` y `no_se_pudo_leer`.
- No entrega datos personales de alumnos ni votantes, ni usuarios, claves o expedientes del equipo.
- Se llama con `Authorization: Bearer <ESTADO_CLAVE>`. `ESTADO_CLAVE` es un secreto del Worker (`npx wrangler secret put ESTADO_CLAVE`, o dashboard → Worker → Settings → Variables and Secrets); sin ella la ruta responde 404. Para que Claude la use, la misma clave va en los secretos del entorno de Claude como `ESTADO_CLAVE`. Para rotarla se cambian ambas.
- Proyección: la única versión de la herramienta es `src/proyeccion.html`; se publica con cada merge a `main`.

## Expediente de maestros (solo administración)

En /equipo → Equipo → «Expediente» de cada persona: datos de contratación (nombre legal, CURP, RFC, NSS, CLABE, esquema de pago…), archivos (contrato, INE, CURP…) y resumen de pagos. Código: `src/expediente.js` (`/api/crm/expediente/:id…`).
- Solo administración: el servidor responde 403 a un maestro y 401 sin sesión; nada se sirve desde una URL pública.
- Archivos en la base D1 privada (base64, PDF o imagen, hasta 1.2 MB; las fotos se reducen en el navegador). Descarga solo con sesión, como adjunto y sin caché. Si el volumen crece, migrar a R2 con un binding.
- Ingresos por maestro: la escalera aprobada (la de /proyeccion, `headPay`: máx($150, $40 por persona que llegó hasta la 8.ª, $50 por cada una desde la 9.ª; 0 si nadie llegó) se aplica a cada clase según quién llegó (reserva en «asistió» o «Vino»). Cada maestro puede traer su propia escalera del contrato. El resumen mensual muestra clases, asistentes, lo que le toca, lo pagado (pagos registrados a mano) y el saldo.
- El aviso de privacidad público (`/privacidad/`) no menciona estos datos de maestros: conviene que lo revise un abogado.
