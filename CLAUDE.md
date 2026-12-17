# LoToWarehouse — guía para Claude

Seguimiento de SKU por posición y ocupación del depósito CD Neuquén (Logística Total SRL, distribuidora de
cerveza/gaseosa). Todo en español rioplatense: código, comentarios, textos de pantalla y commits.

## Estado y forma de trabajo
- Todavía no está en producción: se trabaja y se sube directo a `main`. Para probar algo grande, rama aparte y
  después merge a `main`.
- GitHub Pages publica la carpeta `docs/` de `main` (web: `/`, celular: `/movil/`). Lo que se sube a `main` queda
  publicado.
- No hay build, ni npm, ni tests. Son archivos estáticos con JS ES5 (`var`, `function`, sin módulos ni
  frameworks). Mantener ese estilo: funciones cortas en una línea, nombres en español.
- Para chequear sintaxis: `node --check docs/<archivo>.js`. La lógica pura (por ejemplo `ubicar.js`) se puede
  probar con node definiendo `global.window = {}` antes del `require`.
- Firebase no es alcanzable desde la sesión en la nube: lo que dependa de datos reales lo prueba el usuario.

## Archivos
- `docs/index.html` + `docs/deposito.js` (~2200 líneas) + `docs/deposito.css`: web de escritorio (mapa Leaflet,
  posiciones, layout, recepción, ABC, KPIs, usuarios).
- `docs/movil/` (`movil.js` ~1300 líneas, `sw.js`, manifest): PWA del celular. Pantallas por puesto:
  verificador (ingreso), autoelevador (tareas, no escanea), pickero (reposición de canchas).
- `docs/ubicar.js` (`window.LTW_UBICAR`): reglas compartidas web/celular para decidir dónde guardar un ingreso,
  la geometría de la grilla y los niveles de la pila. Si cambia una regla, actualizar también la pestaña
  Información de la web (`vistaInfo` en `deposito.js`).
- `docs/lt-firebase.js` (`window.LTFirebase`): Auth + Realtime Database por REST, escucha en vivo con
  EventSource y cola offline. Es una copia del archivo de LoToDeliver: un arreglo acá puede hacer falta allá.
- `docs/semilla.js`: layout inicial, generado con `scripts/semilla-lotowarehouse.py` (no editar a mano).
- `docs/skus.json`: maestro de artículos de Chess. `reglas.json`: reglas de seguridad de Firebase (nodo `deposito`).

## Modelo de datos
- Posición = `bloque|fila-columna` (en Firebase, `bloque~fila-columna`; convertir con `aFb`/`deFb` o `replace`).
  Fila 0 = fila 1 en pantalla = la que da a la calle del autoelevador. Cada columna es un carril. Las canchas
  de picking conservan su numeración original (ver `fisica()` en `ubicar.js`).
- Rutas: `deposito/layout`, `deposito/dias/{día}/pos`, `deposito/resumen/{día}`, `deposito/skus`,
  `deposito/maestro`, `deposito/estibas/{id}` (ingresos de planta), `deposito/pedidos/{día}` (reposiciones),
  `deposito/movimientos/{día}`, `deposito/asig` (SKU de cada frente de cancha), `deposito/conteos`,
  `deposito/usuarios/{uid}`.
- Ítems de una posición: `{ s: SKU, p: pallets, v: vencimiento aaaa-mm-dd, l: lote }`, de abajo hacia arriba.
- El celular escribe con un update multi-ruta en `deposito` (`operar()` en `movil.js`). Las escuchas en vivo
  reciben eso como `patch` con claves de varios tramos (`pos/A~0-1`).
- Chrome deja 6 conexiones a Firebase entre todas las pestañas: cada pantalla tiene una sola escucha en vivo
  (posiciones del día) y el resto se consulta cada tanto.

## Reglas del negocio (no romper)
- Ingreso: el verificador registra la estiba e imprime los frentes con QR. Eso NO suma stock. El stock entra
  cuando el autoelevador confirma cada paso en "Tareas del autoelevador".
- Ubicación: de la pared hacia adelante, FEFO sin mover pallets, un SKU por carril, litro solo al alero y
  latas al pulmón de lata (detalle en el encabezado de `ubicar.js`).
- Reposición de canchas: el pickero pide → el autoelevador lleva ("Lo llevo" / "Listo, lo dejé") → el pickero
  confirma la llegada. Recién ahí se mueve el stock.
- Roles: supervisor, líder, analista, operario (web) + autoelevador, pickero, verificador (celular).
