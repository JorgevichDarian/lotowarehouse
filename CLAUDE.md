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
  Para probar pantallas: servir `docs/` con `python3 -m http.server` y usar Playwright con `context.route` que
  simule `identitytoolkit` (login) y `*.firebaseio.com` (GET/PUT/PATCH sobre un objeto en memoria).

## Archivos
- `docs/index.html` + `docs/deposito.js` (~2200 líneas) + `docs/deposito.css`: web de escritorio (mapa Leaflet,
  posiciones, layout, recepción, ABC, KPIs, usuarios).
- `docs/movil/` (`movil.js` ~1300 líneas, `sw.js`, manifest): PWA del celular. Pantallas por puesto:
  verificador (ingreso), autoelevador (tareas y movimientos), pickero (reposición de canchas). Ver "Roles".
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
  `deposito/movimientos/{día}`, `deposito/asig` (SKU de cada frente de cancha), `deposito/calles`
  (SKU dueño de cada carril de almacén, clave `bloque~columna`; se asigna en la web), `deposito/conteos`,
  `deposito/usuarios/{uid}`.
- Ítems de una posición: `{ s: SKU, p: pallets, v: vencimiento aaaa-mm-dd, l: lote }`, de abajo hacia arriba.
- El celular escribe con un update multi-ruta en `deposito` (`operar()` en `movil.js`). Las escuchas en vivo
  reciben eso como `patch` con claves de varios tramos (`pos/A~0-1`).
- Chrome deja 6 conexiones a Firebase entre todas las pestañas: cada pantalla tiene una sola escucha en vivo
  (posiciones del día) y el resto se consulta cada tanto.

## Reglas del negocio (no romper)
- Ingreso: el verificador registra la estiba e imprime los frentes con QR. Eso NO suma stock. El stock entra
  cuando el autoelevador confirma cada paso en "Tareas del autoelevador".
- Ubicación: de la pared hacia adelante (cada columna es un carril y se llena desde el fondo), FEFO siempre
  (lo de adelante y arriba sale primero), un SKU por carril, litro solo al alero y latas al pulmón de lata.
  Orden: delante de pallets que vencen igual o después → carril vacío asignado al SKU (`o.asignado`) →
  reacomodo del carril (`reac`: sacar a la calle, nuevo al fondo, viejo adelante; en el celular es UNA tarea
  con los pasos en orden) → carril vacío del bloque → respaldo. Detalle en el encabezado de `ubicar.js`.
- Carriles asignados: un SKU va primero a sus carriles y nunca a un carril asignado a otro SKU. Se asignan en
  la web (Mapa → tocar una posición → "Carril", o ABC → "Fijar carriles del plan" por grupo de zonas) y se ven
  con el color "Carriles".
- Carteles de posición: nombre del bloque, FILA y POS grandes, QR abajo a la izquierda y la clase ABC en un
  círculo negro (4 por A4, `imprimirCarteles` en `deposito.js`).
- Para sacar un pallet (reposición) se elige entre los accesibles: el de arriba de la primera posición ocupada
  de cada carril (`accesibles()` en `movil.js`), el que vence primero entre esos.
- Operaciones de stock encadenadas: `operar()` usa el stock local mientras haya cambios sin enviar en la cola.
- Reposición de canchas: el pickero pide → el autoelevador lleva ("Lo llevo" / "Listo, lo dejé") → el pickero
  confirma: paso 1 cartel QR del frente (siempre), paso 2 QR del pallet (stock viejo sin QR: confirma mirando la
  etiqueta, solo si ese pallet no tiene frente con QR registrado). Recién ahí se mueve el stock.

## Roles
- Web: supervisor, líder y analista (permisos en `ROLES` de `deposito.js`). Verificador: solo la pestaña
  Recepción (`rec: 1`). Autoelevador y pickero: no entran (cartel "usá el celular").
- Celular (`PERMISOS` y `permite()` en `movil.js`; supervisor/líder/analista pueden todo):
  - pickero: ver depósito, buscar SKU, pedir reposición y confirmar llegada. No modifica stock por su cuenta.
  - autoelevador: tareas (ingresos, reacomodos, reposiciones), escanear, mover pallets, abastecer, ver.
  - verificador: ingreso con frentes QR, escanear, ver. No ubica pallets (eso es del autoelevador).
  - Indicadores en el celular: supervisor, líder y analista. "Ingreso directo sin frentes": solo ellos.
