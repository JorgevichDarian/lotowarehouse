/* LoToWarehouse — ocupación del depósito por posición (CD Neuquén).
   - Layout: bloques (canchas y zonas de pallets en piso) dibujados en metros sobre el croquis y
     ubicados sobre el satélite con una transformación (centro, giro, escala). Cada bloque es una
     grilla filas × columnas; cada celda es una posición de piso.
   - Cada posición tiene apilabilidad (la del bloque o propia), profundidad (pallets por frente) y
     una lista de SKU con pallets. Capacidad = apilabilidad × profundidad.
   - Los datos se guardan por día. Un día sin datos arranca con lo del último día cargado.
   - Firebase (mismo proyecto de LoToDeliver) es opcional: sin sesión todo queda en el navegador.
     Rutas: deposito/layout, deposito/dias/{día}/pos, deposito/resumen/{día}, deposito/skus. */
/* global L, LTFirebase */
(function () {
  'use strict';
  var SEM = window.DEP_SEMILLA;
  var fb = window.LTFirebase && LTFirebase.crear(window.LT_FIREBASE, { prefijo: 'ldDep' });
  var PALETA = ['#1F6FD1', '#2E9E44', '#8E44AD', '#F07F1D', '#0FA3B1', '#8D5524', '#D63384', '#7A8B12',
    '#3F3D99', '#C49000', '#2B7A78', '#B35C9E', '#5B8C2A', '#E05A2B', '#4A90A4', '#6B4E9B'];
  var ABC = { A: '#2ECC71', B: '#F5D233', C: '#F58A1F' };
  var C = { vacia: '#7FD6FF', parc: '#F2B33D', llena: '#2ECC71', exc: '#FF5A5A', sel: '#FFFFFF', off: '#6B7079' };
  var M = 111320; // metros por grado de latitud

  // ---------- almacenamiento local ----------
  function leer(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
  function guardar(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { aviso('No se pudo guardar en el navegador (espacio lleno).'); } }
  function copia(o) { return JSON.parse(JSON.stringify(o)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function hoy() { return LTFirebase ? LTFirebase.dia() : new Date().toISOString().slice(0, 10); }
  function fdia(d) { var p = String(d).split('-'); return p[2] + '/' + p[1]; }
  function num(v, d) { v = parseFloat(String(v).replace(',', '.')); return isFinite(v) ? v : d; }

  var cfg = Object.assign({ base: 'gris', color: 'ocup', vista: null }, leer('ldDepCfg', {}));
  if (cfg.base === 'rx') cfg.base = 'gris'; // la vista Rayos X se reemplazó por Gris
  var layout = leer('ldDepLayout', null) || copia(SEM);
  delete layout.pos; delete layout.dia;
  function sumarAbcSemilla() {
    var cambio = false;
    if (!layout.abcV) {
      Object.keys(layout.bloques).forEach(function (id) { var s = SEM.bloques[id]; if (s && s.abc && !layout.bloques[id].abc) layout.bloques[id].abc = copia(s.abc); });
      layout.abcV = 1; cambio = true;
    }
    // bloques que se sumaron a la semilla después (alero de litro y lata, litro C, rack lateral): se agregan una sola vez
    if ((layout.bloquesV || 1) < (SEM.bloquesV || 1)) {
      Object.keys(SEM.bloques).forEach(function (id) { if (!layout.bloques[id]) layout.bloques[id] = copia(SEM.bloques[id]); });
      layout.bloquesV = SEM.bloquesV; cambio = true;
    }
    return cambio;
  }
  var abcNuevo = sumarAbcSemilla();
  var skus = leer('ldDepSkus', {}); // { cod: { d: descripción } }
  var resumenes = leer('ldDepResumen', {}); // { día: { pal, cap, pos, posOc, skus } }
  var DIA = hoy();
  var pos = {}; // { "BLOQUE|f-c": { it: [{ s, p }], ap } }
  var desde = null; // día del que se arrastraron los datos
  var modo = 'pos', sel = null, selB = null, busca = '';
  var escuchas = [];
  // Roles del depósito. Sin sesión (modo local) se puede todo en este navegador.
  var ROLES = {
    supervisor: { nombre: 'Supervisor', d: 'Todo: posiciones, layout, categorías, SKUs y gestión de usuarios.', editar: 1, layout: 1, abc: 1, skus: 1, usuarios: 1 },
    lider: { nombre: 'Líder', d: 'Posiciones, layout, alineación, categorías y lista de SKUs.', editar: 1, layout: 1, abc: 1, skus: 1 },
    analista: { nombre: 'Analista', d: 'Posiciones, categorías A/B/C, lista de SKUs y reportes. No cambia el layout.', editar: 1, abc: 1, skus: 1 },
    autoelevador: { nombre: 'Autoelevadorista', d: 'Solo celular: sus tareas (ingresos, reacomodos FEFO y reposiciones), mover pallets por su cuenta y ver el depósito.', cel: 1 },
    pickero: { nombre: 'Pickero', d: 'Solo celular: pide reposición de su cancha, confirma lo que llega (cartel + QR del pallet), busca SKU y ve el depósito. No modifica stock.', cel: 1 },
    verificador: { nombre: 'Verificador', d: 'Celular: ingreso de mercadería con frentes QR y ver el depósito. Web: solo Recepción.', cel: 1, rec: 1 },
    operario: { nombre: 'Operario (viejo)', d: 'Rol anterior: elegí Autoelevadorista, Pickero o Verificador.', cel: 1, viejo: 1 }
  };
  // puesto de un operario: decide qué le muestra la app del celular (los demás roles ven todo)
  var PUESTOS = { autoelevador: 'Autoelevadorista', pickero: 'Pickero', verificador: 'Verificador' };
  var yo = null; // { uid, usuario, nombre, rol }
  function puede(x) { if (!fb || !fb.sesion()) return true; return !!(yo && ROLES[yo.rol] && ROLES[yo.rol][x]); }

  function claveDia(d) { return 'ldDepDia:' + d; }
  function diasLocales() {
    var r = [];
    for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf('ldDepDia:') === 0) r.push(k.slice(9)); }
    return r.sort();
  }
  function cargarDiaLocal(d) {
    var x = leer(claveDia(d), null);
    if (x) { pos = x.pos || {}; desde = x.desde || null; return true; }
    if (d === SEM.dia || !diasLocales().length) { pos = copia(SEM.pos); desde = null; return false; }
    var prev = diasLocales().filter(function (k) { return k < d; }).pop() || diasLocales().pop();
    var px = leer(claveDia(prev), {}); pos = copia(px.pos || {}); desde = prev;
    return false;
  }
  function guardarDia() {
    guardar(claveDia(DIA), { pos: pos, desde: desde });
    var r = calcular(); resumenes[DIA] = { pal: r.pal, cap: r.cap, pos: r.posT, posOc: r.posOc, skus: r.nSkus };
    if (abcProd) { var ad = adherencia().tot; if (ad.n) { resumenes[DIA].adh = pct(ad.ok, ad.n); resumenes[DIA].abcMes = abcProd.mes; } }
    try { var kk = kpis(); ['adhDep', 'adhCan', 'occ', 'm2Oc', 'm3Dens'].forEach(function (c) { if (kk[c] != null) resumenes[DIA][c] = kk[c]; }); } catch (e) { }
    guardar('ldDepResumen', resumenes);
    subir('patch', 'deposito/resumen', obj(DIA, resumenes[DIA]));
  }
  function obj(k, v) { var o = {}; o[k] = v; return o; }

  // ---------- geometría: metros del croquis → lat/lng ----------
  function aLL(x, y) {
    var t = layout.trans, W = layout.croquis.ancho, H = layout.croquis.alto;
    var dx = (x - W / 2) * t.esc, dy = (y - H / 2) * t.esc, a = t.ang * Math.PI / 180;
    var rx = dx * Math.cos(a) - dy * Math.sin(a), ry = dx * Math.sin(a) + dy * Math.cos(a);
    return L.latLng(t.lat - ry / M, t.lng + rx / (M * Math.cos(t.lat * Math.PI / 180)));
  }
  function aLocal(ll) {
    var t = layout.trans, W = layout.croquis.ancho, H = layout.croquis.alto, a = t.ang * Math.PI / 180;
    var rx = (ll.lng - t.lng) * M * Math.cos(t.lat * Math.PI / 180), ry = (t.lat - ll.lat) * M;
    var dx = rx * Math.cos(a) + ry * Math.sin(a), dy = -rx * Math.sin(a) + ry * Math.cos(a);
    return { x: dx / t.esc + W / 2, y: dy / t.esc + H / 2 };
  }
  var U = window.LTW_UBICAR;
  function celdaPoly(b, f, c) {
    var r = U.rect(b, f, c, Math.min(b.cw, b.ch) * 0.08);
    return [aLL(r.x, r.y), aLL(r.x + r.w, r.y), aLL(r.x + r.w, r.y + r.h), aLL(r.x, r.y + r.h)];
  }

  // ---------- cálculos ----------
  function celdas(b) {
    var r = [];
    for (var f = 0; f < b.filas; f++) for (var c = 0; c < b.cols; c++) if (!(b.off && b.off[f + '-' + c])) r.push({ f: f, c: c, k: b.id + '|' + f + '-' + c });
    return r;
  }
  function apilDe(b, k) { var p = pos[k]; return p && p.ap ? p.ap : b.apil; }
  function capDe(b, k) { return apilDe(b, k) * (b.prof || 1); }
  function abcDe(k) { var p = k.split('|'), b = layout.bloques[p[0]]; return b && b.abc ? b.abc[p[1]] || '' : ''; }
  function palDe(k) { var p = pos[k]; return p && p.it ? p.it.reduce(function (s, i) { return s + (+i.p || 0); }, 0) : 0; }
  // ---------- ABC de productos (lo publica el Tablero Depósito: código → clase A/B/C) ----------
  // p = clase de picking (canchas, ABC por bultos 3 meses); e = clase de estibas (pallets en piso, ABC por pallets 6 meses).
  var URL_ABC = 'https://firestore.googleapis.com/v1/projects/planificador-logistica-total/databases/(default)/documents/deposito_publico/abc_vigente';
  var abcProd = leer('ldDepAbcProd', null); // { mes, generado, articulos: { cod: { p, e, f } } }
  var ADH = { ok: '#2ECC71', subir: '#FF5A5A', bajar: '#F2B33D' };
  // artículos NO anulados en Chess: los sube todos los días la bajada del depósito (chess_deposito.py) a
  // deposito_publico/articulos_vigentes. Si todavía no está, se usa la marca "anulado" de la lista de SKUs.
  var vigentes = leer('ldDepVigentes', null); // { generado, n, cods: { cod: [desc, bultos/pallet] } }
  function cargarVigentes() {
    return fetch(URL_ABC.replace('abc_vigente', 'articulos_vigentes'), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (j) {
      if (!j || !j.fields || !j.fields.json) return;
      var c = JSON.parse(j.fields.json.stringValue); if (!c || Object.keys(c).length < 50) return;
      vigentes = { generado: j.fields.generado ? j.fields.generado.stringValue : '', n: Object.keys(c).length, cods: c };
      guardar('ldDepVigentes', vigentes);
      if (vista === 'abc') vistaAbc();
      if (cfg.color === 'sug') restilar();
    }).catch(function () {});
  }
  function cargarAbcProd() {
    var u = new URLSearchParams(location.search).get('abc') || URL_ABC;
    return fetch(u, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (j) {
      var o = j && j.fields && j.fields.json ? JSON.parse(j.fields.json.stringValue) : j;
      if (!o || !o.articulos) return;
      abcProd = { mes: o.mes, generado: o.generado, cortes: o.cortes, periodos: o.periodos, tendencia: o.tendencia || null, articulos: o.articulos };
      guardar('ldDepAbcProd', abcProd);
      if (cfg.color === 'adh') { restilar(); dibujarLeyenda(); }
      if (vista === 'abc') vistaAbc();
      if (vista === 'mapa') panel();
    }).catch(function (e) { if (window.console) console.warn('ABC del tablero:', e.message); });
  }
  // clase del producto según dónde está: cancha → picking; piso/rack → estibas. Sin dato = sin movimiento en el período (C).
  function claseProd(s, b) {
    if (!abcProd || !s) return '';
    var a = abcProd.articulos[String(s).trim()] || abcProd.articulos[String(+s)];
    var cl = a ? (b && b.tipo === 'cancha' ? a.p : a.e) : '';
    return cl || 'C';
  }
  function famProd(s) { var a = abcProd && (abcProd.articulos[String(s).trim()] || abcProd.articulos[String(+s)]); return a ? a.f || '' : ''; }
  // estado de una posición frente al ABC: vacia | sincat | ok | subir (producto más rápido que la zona) | bajar (más lento)
  function adhDe(b, k) {
    var p = pos[k], its = (p && p.it || []).filter(function (i) { return i.s; }), zona = abcDe(k);
    if (!its.length || !abcProd) return { est: 'vacia', zona: zona, its: [] };
    var x = its.map(function (i) { return { s: i.s, p: +i.p || 0, cl: claseProd(i.s, b) }; });
    if (!zona) return { est: 'sincat', zona: '', its: x };
    var est = x.some(function (i) { return i.cl < zona; }) ? 'subir' : x.some(function (i) { return i.cl > zona; }) ? 'bajar' : 'ok';
    return { est: est, zona: zona, its: x };
  }
  function adherencia() {
    var r = { tot: { n: 0, ok: 0, subir: 0, bajar: 0, sincat: 0 }, tipo: {}, grupos: {}, mal: [] };
    if (!abcProd) return r;
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id], tk = b.tipo === 'cancha' ? 'Canchas de picking' : 'Pallets en piso';
      var t = r.tipo[tk] || (r.tipo[tk] = { n: 0, ok: 0, subir: 0, bajar: 0, sincat: 0 }), g = r.grupos[b.grupo] || (r.grupos[b.grupo] = { n: 0, ok: 0, subir: 0, bajar: 0, sincat: 0, tipo: b.tipo });
      celdas(b).forEach(function (c) {
        var a = adhDe(b, c.k); if (a.est === 'vacia') return;
        [r.tot, t, g].forEach(function (o) { if (a.est === 'sincat') o.sincat++; else { o.n++; o[a.est]++; } });
        if (a.est === 'subir' || a.est === 'bajar') r.mal.push({ k: c.k, b: b, zona: a.zona, est: a.est, its: a.its });
      });
    });
    return r;
  }
  // lugares sugeridos para un producto de clase cl que está en el bloque b: posiciones libres de esa categoría (primero en la misma cancha)
  function sugerir(b, cl) {
    if (b.tipo === 'cancha') {   // en las canchas: frente libre o intercambio con un producto más lento, dentro de la misma cancha
      var op = [];
      Object.keys(layout.bloques).forEach(function (id) {
        var x = layout.bloques[id]; if (x.grupo !== b.grupo) return;
        celdas(x).forEach(function (c) { if (abcDe(c.k) !== cl) return; var a = adhDe(x, c.k);
          if (a.est === 'vacia') op.push({ k: c.k, t: 'libre', o: 0 });
          else { var lento = a.its.filter(function (i) { return i.cl > cl; })[0]; if (lento) op.push({ k: c.k, t: 'cambiar con ' + lento.s + ' (' + lento.cl + ')', o: lento.cl === 'C' ? 1 : 2 }); } });
      });
      op.sort(function (p, q) { return p.o - q.o || p.k.localeCompare(q.k, 'es', { numeric: true }); });
      return op.slice(0, 2).map(function (o) { var fc = o.k.split('|')[1].split('-'); return layout.bloques[o.k.split('|')[0]].nombre + ' f' + (+fc[0] + 1) + ' p' + (+fc[1] + 1) + ': ' + o.t; }).join(' · ') || 'no hay frente ' + cl + ' en ' + b.grupo;
    }
    var libres = {};
    Object.keys(layout.bloques).forEach(function (id) {
      var x = layout.bloques[id]; if ((x.tipo === 'cancha') !== (b.tipo === 'cancha')) return;
      celdas(x).forEach(function (c) { if (abcDe(c.k) !== cl) return; var lib = capDe(x, c.k) - palDe(c.k); if (lib <= 0) return;
        var o = libres[id] || (libres[id] = { b: x, lug: 0 }); o.lug += x.tipo === 'cancha' ? (palDe(c.k) ? 0 : 1) : lib; });
    });
    return Object.keys(libres).map(function (id) { return libres[id]; }).filter(function (o) { return o.lug > 0; })
      .sort(function (p, q) { return (q.b.grupo === b.grupo) - (p.b.grupo === b.grupo) || q.lug - p.lug; }).slice(0, 2)
      .map(function (o) { return o.b.nombre + ' (' + o.lug + (o.b.tipo === 'cancha' ? ' frentes libres' : ' pallets libres') + ')'; }).join(' · ') || 'sin lugar libre de categoría ' + cl;
  }

  // ---------- plan sugerido: qué SKU debería ir en cada posición ----------
  // Canchas: dentro de cada cancha se reacomodan los mismos SKUs (cada frente con lo que tiene hoy); los más rápidos
  // de picking van a los frentes A y, entre iguales, a los más cerca de la reposición (que entra por la derecha).
  // Almacenamiento: cada familia recibe lugares según el % de pallets que mueve (estibas) y, en orden de ranking,
  // toma las posiciones con menos recorrido de autoelevador: desde el alero de carga y descarga hasta la posición
  // y de ahí a la punta derecha de cada cancha (pesada por lo que se pickea en esa cancha).
  // Los bloques con uso (alero de litro / pulmón de lata) solo reciben ese tipo de producto.
  var MUELLE = { x: 31, y: -12 };
  // Paredes del depósito (metros del croquis; x crece al este, y al sur). El autoelevador solo cruza por los pasos:
  //   P1 alero ↔ nave de pallets: entre Alero litro tipo A y Litro tipo C
  //   P2 nave de pallets ↔ picking: entre Zona 15/36 PP y Línea superior; las canchas se reponen todas por el este
  //   Entre la fila 15/84/10 y la fila 36/42/24 der. hay pared (de 36 al este): Zona 24 der. y 28 se entran por la calle de abajo (54/77/60)
  //   Entre Zona 17/10 y el rack sí se pasa (corregido por Ivo 10/12/2026)
  var PAREDES = [
    [[-8, -6.5], [29.1, -6.5]], [[41.3, -6.5], [98, -6.5]],   // alero | nave (paso del alero en el medio)
    [[16, -6.5], [16, 22.4]],                                 // fondo oeste de la nave curva
    [[-8, 22.4], [47.2, 22.4]],                               // nave | picking (paso a picking al este de Línea superior)
    [[58, 20.8], [98, 20.8]],                                 // entre la fila 15/84/10 y la fila 36/42/24 der.
    [[93.5, 20.8], [93.5, 53.5]], [[-8, 53.5], [98, 53.5]]    // pared este y pared sur
  ];
  var PASOS = [{ x: 35.2, y: -6.5, n: 'Paso alero' }, { x: 51.5, y: 22.4, n: 'Paso a picking' }];
  // frente de acceso de una posición de piso: punto de la calle (fila 1) frente a ella, y profundidad hasta el pallet
  function puerta(b, m) {
    var g = +b.giro || 0, cl = U.calle(b), o = 0.7;
    if (g === 90 || g === 270) { var x = cl[0][0]; return { p: { x: x + (g === 90 ? o : -o), y: m.y }, prof: Math.abs(m.x - x) }; }
    var y = cl[0][1]; return { p: { x: m.x, y: y + (g === 180 ? o : -o) }, prof: Math.abs(m.y - y) };
  }
  // ALMACÉN POR CALLES. Cada columna de una zona es una "calle": el autoelevador entra por la fila 1 y los pallets
  // quedan uno detrás del otro. Para no tener que mover pallets de otro producto para sacar el de atrás, una calle es
  // siempre de UN solo producto. Cada producto (por ranking, los A primero) pide lugares según el % de pallets que
  // mueve y toma calles enteras: las de menos recorrido, pero sin desperdiciar fondo; los de mucho volumen van a las
  // calles largas (aunque estén más lejos) y los de 1-2 pallets a las cortas (rack, Litro C, 24 der., 28, 10).
  function asignarCalles(lugares, lista) {
    var calles = {}, cl = [];
    lugares.forEach(function (l) { var k = l.bl + '#' + l.c, c = calles[k] || (calles[k] = { k: k, bl: l.bl, c: l.c, uso: l.uso, cel: [] }); c.cel.push(l); });
    Object.keys(calles).forEach(function (k) { var c = calles[k]; c.cel.sort(function (p, q) { return p.f - q.f; }); c.D = c.cel.length; c.d = c.cel.reduce(function (t, l) { return t + l.d; }, 0) / c.D; cl.push(c); });
    // lugares que pide cada producto: % de pallets que mueve, dentro de lo que puede usar (el litro solo va al alero de litro)
    var cap = { litro: 0, otro: 0 }; cl.forEach(function (c) { cap[c.uso === 'litro' ? 'litro' : 'otro'] += c.D; });
    var wG = { litro: 0, otro: 0 }; lista.forEach(function (f) { wG[f.uso === 'litro' ? 'litro' : 'otro'] += f.w; });
    lista.forEach(function (f) { var g = f.uso === 'litro' ? 'litro' : 'otro'; f.q = wG[g] ? Math.round(f.w / wG[g] * cap[g]) : 0; });
    var tipoZona = {}, libre = cl.slice(), asig = [], sinCalle = [], LAMBDA = 10, MU = 300;
    var ok = function (c, f) {
      if (f.uso === 'litro' ? c.uso !== 'litro' : c.uso && c.uso !== f.uso) return false;
      if (f.tl && tipoZona[c.bl] && tipoZona[c.bl] !== f.tl) return false;   // latas y latones nunca en la misma zona
      return true;
    };
    lista.forEach(function (f) {
      if (f.q < 1) return;   // mueve tan poco que no necesita almacén: va directo a su frente de picking
      var r = f.q, prev = null;
      while (r > 0) {
        if (prev && r <= Math.max(2, 0.15 * f.q)) break;   // lo que sobra entra en sus calles (van apilados) o en el frente
        var mejor = null, ms = 1e18;
        libre.forEach(function (c) { if (!ok(c, f)) return;
          var usa = Math.min(c.D, r), s = c.d + LAMBDA * Math.max(0, c.D - r) + MU / usa - (prev && prev.bl === c.bl ? (Math.abs(prev.c - c.c) === 1 ? 20 : 12) : 0);
          if (s < ms) { ms = s; mejor = c; } });
        if (!mejor) { if (r === f.q) sinCalle.push(f); break; }
        libre.splice(libre.indexOf(mejor), 1); if (f.tl) tipoZona[mejor.bl] = f.tl;
        mejor.cel.forEach(function (l) { asig.push({ l: l, f: f, calle: mejor.k }); });
        r -= mejor.D; prev = mejor;
      }
    });
    return { asig: asig, sinCalle: sinCalle, libres: libre.reduce(function (t, c) { return t + c.D; }, 0), calles: cl.length };
  }
  // distancias de manejo sobre una grilla de 0,5 m: los bloques y las paredes no se atraviesan (Dijkstra, 8 vecinos)
  var recCache = null;
  function recorrido(rep) {
    var clave = JSON.stringify([layout.t || 0, Object.keys(layout.bloques).map(function (id) { var b = layout.bloques[id]; return [id, b.x, b.y, b.filas, b.cols, b.cw, b.ch, b.giro || 0]; }), PAREDES, rep]);
    if (recCache && recCache.clave === clave) return recCache;
    var X0 = -10, Y0 = -34, S = 0.5, W = Math.ceil((100 - X0) / S), H = Math.ceil((60 - Y0) / S), N = W * H, bl = new Uint8Array(N);
    var ix = function (x, y) { var i = Math.floor((x - X0) / S), j = Math.floor((y - Y0) / S); return i < 0 || j < 0 || i >= W || j >= H ? -1 : j * W + i; };
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id], w = U.ancho(b), h = U.alto(b);
      for (var j = 0; j < H; j++) { var cy = Y0 + (j + 0.5) * S; if (cy <= b.y || cy >= b.y + h) continue;
        for (var i = 0; i < W; i++) { var cx = X0 + (i + 0.5) * S; if (cx > b.x && cx < b.x + w) bl[j * W + i] = 1; } }
    });
    PAREDES.forEach(function (pl) { for (var s = 1; s < pl.length; s++) { var a = pl[s - 1], z = pl[s], L2 = Math.hypot(z[0] - a[0], z[1] - a[1]), n = Math.ceil(L2 / 0.05);
      for (var k = 0; k <= n; k++) { var q = ix(a[0] + (z[0] - a[0]) * k / n, a[1] + (z[1] - a[1]) * k / n); if (q >= 0) bl[q] = 1; } } });
    var cerca = function (x, y) { var q = ix(x, y); if (q >= 0 && !bl[q]) return q; var i0 = Math.floor((x - X0) / S), j0 = Math.floor((y - Y0) / S), mejor = -1, md = 1e9;
      for (var r = 1; r <= 8 && mejor < 0; r++) for (var dj = -r; dj <= r; dj++) for (var di = -r; di <= r; di++) { var i = i0 + di, j = j0 + dj; if (i < 0 || j < 0 || i >= W || j >= H || bl[j * W + i]) continue; var dd = di * di + dj * dj; if (dd < md) { md = dd; mejor = j * W + i; } }
      return mejor; };
    var dijkstra = function (x, y) {
      var d = new Float64Array(N).fill(1e9), s = cerca(x, y); if (s < 0) return d;
      var hq = [s], hd = [0]; d[s] = 0;
      var push = function (q, v) { var k = hq.length; hq.push(q); hd.push(v); while (k > 0) { var pk = (k - 1) >> 1; if (hd[pk] <= v) break; hq[k] = hq[pk]; hd[k] = hd[pk]; k = pk; } hq[k] = q; hd[k] = v; };
      var pop = function () { var q = hq[0], lq = hq.pop(), lv = hd.pop(), n = hq.length; if (n) { var k = 0; while (true) { var a = 2 * k + 1, c = a; if (a >= n) break; if (a + 1 < n && hd[a + 1] < hd[a]) c = a + 1; if (hd[c] >= lv) break; hq[k] = hq[c]; hd[k] = hd[c]; k = c; } hq[k] = lq; hd[k] = lv; } return q; };
      while (hq.length) {
        var v0 = hd[0], q = pop(); if (v0 > d[q]) continue;
        var i = q % W, j = (q - i) / W;
        for (var dj = -1; dj <= 1; dj++) for (var di = -1; di <= 1; di++) {
          if (!di && !dj) continue; var ni = i + di, nj = j + dj; if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
          var nq = nj * W + ni; if (bl[nq]) continue;
          if (di && dj && (bl[j * W + ni] || bl[nj * W + i])) continue;   // sin cortar esquinas (las paredes son de una celda)
          var nv = v0 + (di && dj ? 1.4142 : 1) * S; if (nv < d[nq]) { d[nq] = nv; push(nq, nv); }
        }
      }
      return d;
    };
    var dM = dijkstra(MUELLE.x, MUELLE.y), wT = rep.reduce(function (t, r) { return t + r.w; }, 0) || 1, dC = new Float64Array(N);
    rep.forEach(function (r) { var d = dijkstra(r.x, r.y); for (var q = 0; q < N; q++) dC[q] += Math.min(d[q], 500) * r.w / wT; });
    var leer2 = function (arr) { return function (p) { var q = cerca(p.x, p.y); if (q < 0) return 500; var i = q % W, j = (q - i) / W; return Math.min(arr[q], 500) + Math.hypot(p.x - (X0 + (i + 0.5) * S), p.y - (Y0 + (j + 0.5) * S)); }; };
    recCache = { clave: clave, dM: leer2(dM), dC: leer2(dC) };
    return recCache;
  }
  function datoAbc(s) { return abcProd && s ? abcProd.articulos[String(s).trim()] || abcProd.articulos[String(+s)] || null : null; }
  // litro = cerveza retornable de litro en vidrio (va al alero); lata = cualquier lata
  function usoDe(f) { f = String(f || '').toUpperCase(); return /LATA/.test(f) ? 'lata' : /\b(1000|970|975) ?CC VIDRIO\b/.test(f) && !/APERITIVO|NO APLICABLE/.test(f) ? 'litro' : ''; }
  // canchas "de fondo": la fila 2 está detrás de la 1 y la columna entera es un frente (mismo producto adelante y atrás).
  // Cancha 1 · derecha y el sector de litro (Línea superior y Cancha 4, la "U"). Se cambia en Editar layout.
  var FONDO = { 'C1-D': 1, 'L-SUP': 1, 'C4-A': 1, 'C4-B': 1 };
  // SECTORES de las canchas (definidos por Ivo, 07/12/2026). Fila 1 = índice 0.
  var SECTORES = {
    latas: 'Latas y latones', ss: 'Single serve (gaseosas y aguas chicas)', fam: 'Gaseosas y aguas familiares',
    litro: 'Cerveza litro (1000/970/975) y barriles', mkt: 'Marketplace', cajas: 'Cajas, sidras, Corona, Patagonia y otros'
  };
  var SECTOR_FILA = {
    'C1-D': ['latas', 'latas'], 'C1-I': ['latas', 'latas'], 'C2-I': ['ss', 'latas'], 'C2-D': ['ss', 'latas'],
    'C3-I': ['fam', 'ss'], 'C3-D': ['fam', 'ss'], 'C5': ['cajas', 'fam'], 'C4-C': ['litro', 'fam'],
    'L-SUP': ['litro', 'litro'], 'C4-A': ['litro', 'litro'], 'C4-B': ['litro', 'litro'], 'C5-E': ['mkt', 'mkt'], 'C5-K': ['cajas', 'cajas']
  };
  function sectorDe(id, f) { var b = layout.bloques[id]; if (b && b.sec) return (b.sec[f] || b.sec[0]); var s = SECTOR_FILA[id]; return s ? s[Math.min(f, s.length - 1)] : 'otros'; }
  var CERVEZA = /^(ANDES|BRAHMA|BUDWEISER|CORONA|MICHELOB|PATAGONIA|QUILMES|STOUT QUILMES|STELLA)/;
  var GASEOSA = /^(7 UP|MIRINDA|PEPSI|H2OH|PASO DE LOS TOROS|GATORADE|GLACIAR|ECO DE LOS ANDES|NESTLE|RED BULL|ROCKSTAR)/;
  function volCc(cal) {
    cal = String(cal || '').toUpperCase(); var m = cal.match(/(\d+(?:[.,]\d+)?)\s*L(?:TS|T)?\b/); if (m && !/CC/.test(cal)) return parseFloat(m[1].replace(',', '.')) * 1000;
    m = cal.match(/(\d+(?:[.,]\d+)?)\s*L\s*CC/); if (m) return parseFloat(m[1].replace(',', '.')) * 1000;
    m = cal.match(/(\d{3,4})/); return m ? +m[1] : 0;
  }
  function sectorProd(f) {
    var t = String(f || '').toUpperCase().split(' · '), marca = t[0] || '', cal = t[1] || '';
    if (/MARKETPLACE|MKTP/.test(marca) || /^PACK \d/.test(cal) || /\bGR\b|\bKG\b/.test(cal)) return 'mkt';
    if (/BARRIL|KEG/.test(cal)) return 'litro';   // barriles: sector litro, en Cancha 4 C (ver colocación)
    if (GASEOSA.test(marca)) return /LATA/.test(cal) ? 'latas' : volCc(cal) >= 1500 ? 'fam' : 'ss';
    if (CERVEZA.test(marca)) {
      if (/LATA/.test(cal) || /^(473|354|355|269|710) CC$/.test(cal) && !/VIDRIO|BOT/.test(cal)) return 'latas';
      if (/^(CORONA|PATAGONIA)/.test(marca)) return 'cajas';   // Corona y Patagonia (vienen en caja) van a Cancha 5
      var v = volCc(cal); if (v >= 700 || /730|710/.test(cal)) return 'litro';
      return 'cajas';
    }
    if (/SIDRA|JAGER/.test(marca)) return 'cajas';
    return 'mkt';
  }
  // productos que no están en el ABC (sin familia): se clasifican por la descripción del SKU
  function sectorDesc(d) {
    d = String(d || '').toUpperCase().split(' · ')[0];
    if (!d) return 'mkt';
    if (/KEG|BARRIL|\b(20|30|50) ?L\b/.test(d)) return 'litro';
    var beb = /^(PEPSI|7 ?UP|SEVEN|MIRINDA|PDT|PASO|H2OH|GATORADE|GLACIAR|ECO|NESTLE|NPV|RED BULL|RB |ROCKSTAR)/.test(d);
    var cer = /^(QUILMES|ANDES|BRAHMA|STELLA|CORONA|PATAGONIA|PATAGO|BUD|MICHELOB|STOUT)/.test(d);
    var vol = 0, m = d.match(/(\d+(?:[.,]\d+)?)\s*L\b/); if (m) vol = parseFloat(m[1].replace(',', '.')) * 1000; else { m = d.match(/(\d{3,4})\s*(?:CC|#|$)/) || d.match(/(?:PET|LAT|CAN|RET|OW|VD)\D*(\d{3,4})/); if (m) vol = +m[1]; }
    if (beb) return /\bLAT|\bCAN\b/.test(d) ? 'latas' : vol >= 1500 ? 'fam' : 'ss';
    if (cer) { if (/\bLAT|\bCAN\b/.test(d)) return 'latas'; if (/^(CORONA|PATAGO)/.test(d)) return 'cajas'; if (/RET|1000|970|975|710|730/.test(d)) return 'litro'; return 'cajas'; }
    if (/SIDRA|JAGER/.test(d)) return 'cajas';
    return 'mkt';
  }
  var LITRO_CAN = { 'L-SUP': 1, 'C4-A': 1, 'C4-B': 1, 'C4-C': 1 };
  function esBarrilFam(u) { return /BARRIL|KEG/.test(String(u && u.f || '').toUpperCase()) || (!(u && u.f) && /KEG|BARRIL|\b(20|30|50) ?L\b/.test(String(descSku(u && u.cods && u.cods[0])).toUpperCase())); }
  function esFondo(b) { return b.fondo != null ? !!+b.fondo : !!FONDO[b.id]; }
  function plan() {
    if (!abcProd) return null;
    var res = {}, canchas = {}, centro = function (b, c) { return U.centro(b, c.f, c.c); };
    var orden = { A: 0, B: 1, C: 2 };
    // CANCHAS POR SECTOR (07/12/2026, definido por Ivo):
    // · Cada fila de cancha pertenece a un sector (latas, single serve, familiares, litro, marketplace, cajas).
    // · Cada producto va al sector que le corresponde. Si ya está en su sector, SE QUEDA EN SU FRENTE (no se reordena).
    // · Los que están en otro sector (ej. barriles en Cancha 4) o no tienen frente, van a frentes libres de su sector,
    //   al lado de su misma marca o calibre. Si no hay lugar, se le saca un frente al que más frentes tiene para lo que vende.
    // · En las canchas "de fondo" la columna es un frente: el mismo producto adelante y atrás.
    // · Los frentes que quedan libres se los lleva el vecino que más vende.
    heredado = {};
    var famDe = function (s) { var a = datoAbc(s); if (a && a.f) return a.f; if (lanzVigente(s)) return 'cod:' + s; var h = familiaHeredada(s); return h ? h.f : 'cod:' + s; };
    var famInfo = {};
    Object.keys(abcProd.articulos).forEach(function (cod) {
      var a = abcProd.articulos[cod], fk = a.f || 'cod:' + cod;
      var u = famInfo[fk] || (famInfo[fk] = { f: a.f || '', cods: [], r: 1e9, cl: '', w: 0, activo: false });
      u.cods.push(String(cod)); if (a.p) { u.activo = true; if ((a.pr || 1e9) < u.r) { u.r = a.pr || 1e9; u.cl = a.p; } u.w = Math.max(u.w, a.pw || 0); }
    });
    var infoDe = function (fk, s) { return famInfo[fk] || (famInfo[fk] = { f: '', cods: [String(s)], r: 1e9, cl: 'C', w: 0, activo: true }); };
    var marcaDe = function (fk) { return String(famInfo[fk] && famInfo[fk].f || '').split(' · ')[0]; };
    var calDe = function (fk) { return String(famInfo[fk] && famInfo[fk].f || '').split(' · ')[1] || ''; };
    var slots = [], porK = {}, porSec = {};
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id]; if (b.tipo !== 'cancha') return;
      var g = canchas[b.grupo] || (canchas[b.grupo] = { xmax: -1e9, ys: 0, n: 0, peso: 0 });
      g.xmax = Math.max(g.xmax, b.x + U.ancho(b));
      var fondo = esFondo(b), mios = {};
      celdas(b).forEach(function (c) {
        var m = centro(b, c); g.ys += m.y; g.n++;
        var sk = fondo ? id + '|c' + c.c : c.k, sl = mios[sk];
        if (!sl) { sl = mios[sk] = { k: sk, bl: id, g: b.grupo, sec: sectorDe(id, fondo ? 0 : c.f), cel: [], cat: '', x: 0, n: 0, f: fondo ? 0 : c.f, c: c.c, hoy: {}, fam: null }; slots.push(sl); (porSec[sl.sec] = porSec[sl.sec] || []).push(sl); }
        sl.cel.push(c); sl.x += m.x; sl.n++; porK[c.k] = sl;
        var ct = abcDe(c.k); if (ct && (!sl.cat || orden[ct] < orden[sl.cat])) sl.cat = ct;
        // qué hay HOY en el frente: lo cargado hoy y, si está vacío, la planilla de layout
        var its = (pos[c.k] && pos[c.k].it || []).filter(function (i) { return i.s; });
        if (!its.length && SEM.pos && SEM.pos[c.k]) its = (SEM.pos[c.k].it || []).filter(function (i) { return i.s; });
        its.forEach(function (i) { var fk = famDe(i.s), u = infoDe(fk, i.s); if (u.cods.indexOf(String(i.s)) < 0) u.cods.push(String(i.s)); sl.hoy[fk] = (sl.hoy[fk] || 0) + (c.f === 0 ? 2 : 1); });
      });
    });
    slots.forEach(function (sl) { sl.x /= sl.n; sl.cel.sort(function (p, q) { return p.f - q.f; }); });
    // productos activos: venta de picking (ABC) o stock guardado; más los que hoy tienen frente
    var activos = {};
    Object.keys(famInfo).forEach(function (fk) { if (famInfo[fk].activo && !/^(HELADERA|HEL |GORRA|SILLA|SOMBRILLA|RACK|BANDEJA|TARIMA|PILON|BAJO COOLER|STA |CHAPADUR)/.test(famInfo[fk].f)) activos[fk] = 1; });
    Object.keys(pos).forEach(function (k) { var b = layout.bloques[k.split('|')[0]]; if (!b || b.tipo === 'cancha') return; (pos[k].it || []).forEach(function (i) { if (i.s && +i.p > 0) { var fk = famDe(i.s); infoDe(fk, i.s); activos[fk] = 1; } }); });
    slots.forEach(function (sl) { Object.keys(sl.hoy).forEach(function (fk) { activos[fk] = 1; }); });
    // lanzamientos vigentes: entran siempre y van primero (clase A, puesto 0, peso alto para que tengan frentes)
    var nLanz = 0;
    Object.keys(lanz).forEach(function (cod) {
      if (!lanzVigente(cod)) return; var fk = famDe(cod), u = infoDe(fk, cod); if (u.cods.indexOf(String(cod)) < 0) u.cods.push(String(cod));
      u.lanz = 1; u.r = -1000 + (u.r < 1e9 ? u.r : 500); u.cl = 'A'; u.w = Math.max(u.w || 0, 1); activos[fk] = 1; nLanz++;
    });
    // los artículos anulados en Chess no van a las canchas: una familia queda solo con sus códigos vigentes,
    // y si no le queda ninguno, sale del plan
    var anulados = 0;
    Object.keys(activos).forEach(function (fk) {
      var u = famInfo[fk], vivos = u.cods.filter(function (c) { return !anuladoChess(c) || lanzVigente(c); });
      if (!vivos.length) { delete activos[fk]; anulados++; } else u.cods = vivos;
    });
    var secFam = {}; Object.keys(activos).forEach(function (fk) { secFam[fk] = famInfo[fk].f ? sectorProd(famInfo[fk].f) : sectorDesc(descSku(famInfo[fk].cods[0])); });
    // ARMADO POR ABC DENTRO DE CADA SECTOR:
    // 1) productos del sector ordenados por su puesto en el ABC de picking (el más vendido primero)
    // 2) frentes: 1 por producto y los que sobran se reparten por volumen de picking (primero los A; tope media cancha)
    // 3) los frentes del sector se ordenan del mejor al peor: el bloque más cerca de la reposición (derecha) primero,
    //    fila por fila, de derecha a izquierda; cada producto toma sus frentes seguidos (quedan juntos)
    var cuantosHoy = {}; slots.forEach(function (sl) { Object.keys(sl.hoy).forEach(function (fk) { cuantosHoy[fk] = (cuantosHoy[fk] || 0) + 1; }); });
    var sinLugar = [], nuevos = 0, q = {};
    var vecinos = function (sl) { return (porSec[sl.sec] || []).filter(function (o) { return o.bl === sl.bl && o.f === sl.f && Math.abs(o.c - sl.c) === 1; }); };
    var sinSector = Object.keys(activos).filter(function (fk) { return !porSec[secFam[fk]]; });
    // a) productos de cada sector; los que no entran pasan al sector con lugar más cercano (ej. Cancha 3 izq. → Cancha 3 der.)
    var famsSec = {}, sobrantes = [];
    var centroSec = {}; Object.keys(porSec).forEach(function (sec) { var x = 0, y = 0, n = 0; porSec[sec].forEach(function (sl) { sl.cel.forEach(function (c) { var m = centro(layout.bloques[sl.bl], c); x += m.x; y += m.y; n++; }); }); centroSec[sec] = { x: x / n, y: y / n }; });
    Object.keys(porSec).forEach(function (sec) {
      var L = Object.keys(activos).filter(function (fk) { return secFam[fk] === sec; })
        .sort(function (p, r) { return famInfo[p].r - famInfo[r].r || (famInfo[r].w || 0) - (famInfo[p].w || 0) || (cuantosHoy[r] || 0) - (cuantosHoy[p] || 0); });
      if (L.length > porSec[sec].length) { L.slice(porSec[sec].length).forEach(function (fk) { sobrantes.push(fk); }); L = L.slice(0, porSec[sec].length); }
      famsSec[sec] = L;
    });
    var fuera = {};
    sobrantes.forEach(function (fk) {
      var o = centroSec[secFam[fk]], mejor = null;
      Object.keys(porSec).forEach(function (sec) {
        if (sec === secFam[fk] || famsSec[sec].length >= porSec[sec].length) return;
        // el sector más cercano: el que tiene un frente más cerca del sector original
        var d = Math.min.apply(null, porSec[sec].map(function (sl) { return Math.abs(sl.x - o.x) + Math.abs(centro(layout.bloques[sl.bl], sl.cel[0]).y - o.y); }));
        if (!mejor || d < mejor.d) mejor = { sec: sec, d: d };
      });
      if (mejor) { famsSec[mejor.sec].push(fk); fuera[fk] = mejor.sec; } else sinLugar.push(fk);
    });
    Object.keys(porSec).forEach(function (sec) {
      var S = porSec[sec], fams = famsSec[sec];
      fams.forEach(function (fk) { q[fk] = 1; });
      var sobra = S.length - fams.length, tope = Math.max(2, Math.ceil(S.length / 4));
      [['A'], ['A', 'B', 'C']].forEach(function (cls) {
        var cand = fams.filter(function (fk) { return !fuera[fk] && !esBarrilFam(famInfo[fk]) && cls.indexOf(famInfo[fk].cl || 'C') >= 0 && famInfo[fk].w > 0; });
        while (sobra > 0 && cand.length) {
          var m = null; cand.forEach(function (fk) { if (q[fk] < tope && (!m || famInfo[fk].w / (q[fk] + 1) > famInfo[m].w / (q[m] + 1))) m = fk; });
          if (!m) break; q[m]++; sobra--;
        }
      });
      // mejores frentes: los más cerca del lado este (por donde entra la reposición). Cada producto, en orden de ABC,
      // toma el frente libre más al este y sigue con los de al lado en la misma fila, así queda junto.
      var ord = S.slice().sort(function (p, r) { return r.x - p.x; });
      // los prestados (de otro sector que no tenía lugar) van al frente de este sector más cercano a su sector
      fams.filter(function (fk) { return fuera[fk]; }).forEach(function (fk) {
        var o = centroSec[secFam[fk]], dd = function (a) { return Math.abs(a.x - o.x) + Math.abs(centro(layout.bloques[a.bl], a.cel[0]).y - o.y); };
        var sl = ord.filter(function (x) { return !x.fam; }).sort(function (a, b) { return dd(a) - dd(b); })[0];
        if (sl) sl.fam = fk; if (!cuantosHoy[fk]) nuevos++;
      });
      // barriles: un frente cada uno en Cancha 4 C, desde el lado oeste (lejos de la reposición)
      fams.filter(function (fk) { return !fuera[fk] && esBarrilFam(famInfo[fk]); }).forEach(function (fk) {
        var sl = ord.filter(function (x) { return !x.fam && x.bl === 'C4-C'; }).sort(function (a, b) { return a.x - b.x; })[0] || ord.filter(function (x) { return !x.fam; }).slice(-1)[0];
        if (sl) sl.fam = fk; if (!cuantosHoy[fk]) nuevos++;
      });
      fams.filter(function (fk) { return !fuera[fk] && !esBarrilFam(famInfo[fk]); }).forEach(function (fk) {
        var mios = [];
        for (var n = 0; n < q[fk]; n++) {
          var sig = null;
          // primero un vecino libre (misma fila, columna de al lado) de los frentes que ya tomó; el más al este
          mios.forEach(function (m) { vecinos(m).forEach(function (v) { if (!v.fam && (!sig || v.x > sig.x)) sig = v; }); });
          if (!sig) sig = ord.filter(function (x) { return !x.fam; })[0];
          if (!sig) break;
          sig.fam = fk; mios.push(sig);
        }
        if (!cuantosHoy[fk]) nuevos++;
      });
    });
    slots.forEach(function (sl) {
      if (!sl.fam) return; var u = famInfo[sl.fam];
      sl.cel.forEach(function (c) { res[c.k] = { cods: u.cods, f: u.f || ('Código ' + u.cods[0]), cl: u.cl || 'C', tipo: 'cancha', sec: sl.sec, prestado: fuera[sl.fam] ? SECTORES[secFam[sl.fam]] : '', lanz: u.lanz ? 1 : 0, nuevo: cuantosHoy[sl.fam] ? 0 : 1, mueve: sl.hoy[sl.fam] ? 0 : 1, frentes: q[sl.fam] }; });
      canchas[sl.g].peso += (u.w || 0) / Math.max(1, q[sl.fam]);
    });
    planInfo = { lanz: nLanz, anulados: anulados, activos: Object.keys(activos).length, conFrente: Object.keys(activos).length - sinLugar.length - sinSector.length, nuevos: nuevos,
      sinLugar: sinLugar.concat(sinSector).map(function (fk) { return famInfo[fk].f || famInfo[fk].cods[0]; }), frentes: slots.length,
      porSector: Object.keys(porSec).map(function (sc) { return { sec: sc, frentes: porSec[sc].length, libres: porSec[sc].filter(function (sl) { return !sl.fam; }).length }; }) };
    // ALMACÉN (zonas de pallets en piso), rearmado completo por ABC de estibas (pallets, 6 meses cerrados).
    // Costo de un lugar = recorrido real del autoelevador, respetando paredes y pasos (ver PAREDES):
    //   ingreso (muelle del alero → frente de la zona) + reposición (frente → punta este de cada cancha, pesada
    //   por lo que se pickea ahí) + 2 × la profundidad del pallet dentro de la zona (entrar y salir).
    var rep = Object.keys(canchas).map(function (gn) { var g = canchas[gn]; return { x: g.xmax + 0.8, y: g.ys / Math.max(1, g.n), w: g.peso || 1 }; });
    var R = recorrido(rep);
    var lugares = [], zonaInfo = {};
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id]; if (b.tipo === 'cancha') return;
      celdas(b).forEach(function (c) {
        var m = centro(b, c), pu = puerta(b, m), d = R.dM(pu.p) + R.dC(pu.p) + 2 * pu.prof;
        lugares.push({ k: c.k, d: d, uso: b.uso || '', bl: id, f: c.f, c: c.c });
      });
    });
    var fams = {};
    Object.keys(abcProd.articulos).forEach(function (cod) {
      var a = abcProd.articulos[cod]; if (!a.e || anuladoChess(cod)) return;
      if (/^(HELADERA|HEL |GORRA|SILLA|SOMBRILLA|RACK|BANDEJA|TARIMA|PILON|BAJO COOLER|STA |CHAPADUR)/.test(a.f || '')) return;
      var F = String(a.f || '').toUpperCase(), tl = /LATA/.test(F) ? (/\b710\b/.test(F) ? 'laton' : 'lata') : '';
      var f = fams[a.f] || (fams[a.f] = { f: a.f, cods: [], cl: a.e, r: a.er || 1e9, w: a.ew || 0, uso: usoDe(a.f), tl: tl });
      f.cods.push(cod);
    });
    var lista = Object.keys(fams).map(function (k) { return fams[k]; }).sort(function (p, q) { return p.r - q.r; });
    var A = asignarCalles(lugares, lista);
    A.asig.forEach(function (x) { var l = x.l, f = x.f; res[l.k] = { cods: f.cods.slice(0, 3), f: f.f, cl: f.cl, tipo: 'alm', d: l.d, tl: f.tl, calle: x.calle };
      var z = zonaInfo[l.bl] || (zonaInfo[l.bl] = { A: 0, B: 0, C: 0, d: 0, n: 0, tl: '' }); z[f.cl in z ? f.cl : 'C']++; z.d += l.d; z.n++; if (f.tl) z.tl = f.tl; });
    if (planInfo) { planInfo.almSinCalle = A.sinCalle.map(function (f) { return f.f; }); planInfo.almLibres = A.libres; planInfo.almCalles = A.calles; }
    if (planInfo) planInfo.zonas = Object.keys(zonaInfo).map(function (id) { var z = zonaInfo[id]; return { id: id, nombre: layout.bloques[id].nombre || id, A: z.A, B: z.B, C: z.C, d: z.d / z.n, tl: z.tl }; }).sort(function (p, q) { return p.d - q.d; });
    return res;
  }
  var planVista = null, planInfo = null, asigOf = leer('ldDepAsigWeb', {}); // asigOf: SKU oficial de cada frente de cancha (deposito/asig)
  // Carriles asignados (espacio definido de cada SKU en el almacén): calles['bloque|columna'] = SKU. En Firebase,
  // deposito/calles/{bloque~columna}. Lo usa ubicar.js: el SKU va primero a sus carriles y nunca a uno de otro SKU.
  var calles = leer('ldDepCalles', {});
  function carrilDe(k) { var p = k.split('|'); return p[0] + '|' + p[1].split('-')[1]; }
  function asignadoDe(k) { return calles[carrilDe(k)] || ''; }
  function guardarCalles(cambios) { // cambios: { 'bloque|col': SKU o null }
    var fbc = {};
    Object.keys(cambios).forEach(function (c) { if (cambios[c]) calles[c] = cambios[c]; else delete calles[c]; fbc[c.replace('|', '~')] = cambios[c] || null; });
    guardar('ldDepCalles', calles); subir('patch', 'deposito/calles', fbc);
    if (cfg.color === 'carril') restilar();
  }
  // Fija los carriles de un grupo de zonas con el plan sugerido (cada calle del plan → el SKU de su familia).
  function fijarCalles(grupo) {
    var pl = plan(); if (!pl) return aviso('Falta el ABC para armar el plan.');
    var cambios = {}, n = 0;
    Object.keys(pl).forEach(function (k) {
      var x = pl[k], b = layout.bloques[k.split('|')[0]]; if (x.tipo !== 'alm' || !b || b.grupo !== grupo) return;
      var c = carrilDe(k); if (!cambios[c]) { cambios[c] = codPlan(k, x); n++; }
    });
    Object.keys(layout.bloques).forEach(function (id) { var b = layout.bloques[id]; if (b.grupo !== grupo || b.tipo === 'cancha') return; for (var c = 0; c < b.cols; c++) if (!((id + '|' + c) in cambios) && calles[id + '|' + c]) cambios[id + '|' + c] = null; });
    if (!n) return aviso('El plan no tiene carriles para ' + grupo + '.');
    if (!confirm('Se van a asignar ' + n + ' carriles de ' + grupo + ' con el SKU del plan sugerido (reemplaza lo asignado en esas zonas). Los pallets no se mueven. ¿Seguimos?')) return;
    guardarCalles(cambios);
    aviso('Listo: ' + n + ' carriles de ' + grupo + ' asignados. Revisalos en el mapa con el color "Carriles".');
  }
  // el código que se muestra para un frente del plan: el que ya está ahí si es de la familia; si no, el primero
  function codPlan(k, sg) { if (!sg) return ''; var hoy = (pos[k] && pos[k].it || []).map(function (i) { return String(i.s); }); return sg.cods.filter(function (c) { return hoy.indexOf(c) >= 0; })[0] || (asigOf[k] && sg.cods.indexOf(String(asigOf[k])) >= 0 ? String(asigOf[k]) : sg.cods[0]); } // el plan que se está pintando (modo de color "Plan sugerido")
  function sugTxt(x) { return x ? x.cods.join(' / ') + (x.f ? ' — ' + x.f : '') + ' (clase ' + x.cl + ')' : 'sin sugerencia'; }
  // deja como "posición oficial" de cada frente de cancha el SKU del plan (deposito/asig): lo usan el celular y la adherencia
  // Propone la categoría A/B/C de cada frente de cancha: en cada cancha, los frentes más cerca de la reposición (derecha)
  // son A, en la cantidad que necesitan sus productos A según el plan; después B y el resto C.
  function proponerCategorias() {
    if (!abcProd) return aviso('Falta el ABC para proponer las categorías.');
    var ids = Object.keys(layout.bloques).filter(function (id) { return layout.bloques[id].tipo === 'cancha'; });
    var antes = {}; ids.forEach(function (id) { antes[id] = copia(layout.bloques[id].abc || {}); layout.bloques[id].abc = {}; });
    var pl = plan() || {}, nueva = {}, resumen = [];
    var grupos = {};
    ids.forEach(function (id) { var b = layout.bloques[id]; celdas(b).forEach(function (c) { var m = U.centro(b, c.f, c.c), sc = SECTORES[sectorDe(id, esFondo(b) ? 0 : c.f)] || 'Otros'; (grupos[sc] = grupos[sc] || []).push({ id: id, c: c, x: m.x, cl: pl[c.k] ? pl[c.k].cl || 'C' : '' }); }); });
    Object.keys(grupos).sort().forEach(function (gn) {
      var L = grupos[gn], n = { A: 0, B: 0, C: 0 };
      // la categoría de cada frente = la clase del producto que el plan pone ahí (así la adherencia queda alineada al plan)
      var cuenta = { A: 0, B: 0, C: 0 };
      L.forEach(function (x) { var cat = x.cl === 'A' || x.cl === 'B' ? x.cl : 'C'; (nueva[x.id] = nueva[x.id] || {})[x.c.f + '-' + x.c.c] = cat; cuenta[cat]++; });
      resumen.push(gn + ': ' + cuenta.A + ' A · ' + cuenta.B + ' B · ' + cuenta.C + ' C');
    });
    ids.forEach(function (id) { layout.bloques[id].abc = antes[id]; });
    if (!confirm('Categorías propuestas para los frentes de las canchas (cada frente toma la clase A/B/C del producto que le asigna el plan):\n\n' + resumen.join('\n') + '\n\nSe reemplazan las categorías actuales de las canchas. Podés volver atrás con "Volver a las categorías anteriores". ¿Aplicar?')) return;
    guardar('ldDepCatAntes', antes);
    ids.forEach(function (id) { layout.bloques[id].abc = nueva[id] || {}; });
    guardarLayout(); if (typeof dibujar === 'function' && mapa) dibujar();
    aviso('Listo: categorías de las canchas actualizadas. Revisalas en el Mapa (botón ABC) y corregí a mano lo que no te cierre.');
    if (vista === 'abc') vistaAbc();
  }
  function volverCategorias() {
    var antes = leer('ldDepCatAntes', null); if (!antes) return aviso('No hay categorías anteriores guardadas en este navegador.');
    if (!confirm('¿Volver a las categorías de las canchas que había antes de la propuesta?')) return;
    Object.keys(antes).forEach(function (id) { if (layout.bloques[id]) layout.bloques[id].abc = antes[id]; });
    guardarLayout(); if (mapa) dibujar(); guardar('ldDepCatAntes', null);
    aviso('Volvieron las categorías anteriores.'); if (vista === 'abc') vistaAbc();
  }
  function fijarCanchas() {
    var pl = plan(); if (!pl) return aviso('Falta el ABC para armar el plan.');
    var asig = {}, n = 0;
    Object.keys(pl).forEach(function (k) { var x = pl[k]; if (x.tipo !== 'cancha') return; asig[k.replace('|', '~')] = codPlan(k, x); n++; });
    if (!n) return aviso('No hay frentes de cancha con producto para fijar.');
    if (!confirm('Se van a fijar ' + n + ' frentes de cancha con el SKU del plan sugerido (columna entera por producto). Los pallets no se mueven: después se reacomodan con las tareas. ¿Seguimos?')) return;
    subir('patch', 'deposito/asig', asig);
    Object.keys(asig).forEach(function (k) { asigOf[k.replace('~', '|')] = asig[k]; }); guardar('ldDepAsigWeb', asigOf);
    aviso('Listo: ' + n + ' frentes de cancha quedaron con su SKU oficial. El celular y el mapa ya los usan.');
  }
  function cargarPlanilla() {
    var n = 0, asig = {};
    Object.keys(SEM.pos || {}).forEach(function (k) {
      var b = layout.bloques[k.split('|')[0]]; if (!b || b.tipo !== 'cancha') return;
      var p = pos[k]; if (p && p.it && p.it.some(function (i) { return i.s; })) return;
      pos[k] = { it: SEM.pos[k].it.map(function (i) { return { s: i.s, p: 0 }; }) }; if (p && p.ap) pos[k].ap = p.ap;
      pendientes[k] = 1; asig[k.replace('|', '~')] = SEM.pos[k].it[0].s; n++;
    });
    if (!n) { aviso('Las canchas ya tienen SKU en todos los frentes de la planilla.'); return; }
    var s0 = sel; sel = null; cambio(); sel = s0;
    subir('patch', 'deposito/asig', asig);
    aviso('Se pusieron ' + n + ' frentes de cancha con el SKU de la planilla (con 0 pallets: completá los pallets si querés).');
  }

  function calcular() {
    var r = { cap: 0, pal: 0, posT: 0, posOc: 0, grupos: {}, bloques: {}, abc: {}, skus: {}, nSkus: 0 };
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id], g = r.grupos[b.grupo] || (r.grupos[b.grupo] = { cap: 0, pal: 0, pos: 0, oc: 0 }), bb = r.bloques[id] = { cap: 0, pal: 0, pos: 0, oc: 0 };
      celdas(b).forEach(function (x) {
        var cap = capDe(b, x.k), pal = palDe(x.k);
        r.cap += cap; r.pal += pal; r.posT++; g.cap += cap; g.pal += pal; g.pos++; bb.cap += cap; bb.pal += pal; bb.pos++;
        var cat = (b.abc && b.abc[x.f + '-' + x.c]) || 'Sin categoría', ca = r.abc[cat] || (r.abc[cat] = { cap: 0, pal: 0, pos: 0, oc: 0 });
        ca.cap += cap; ca.pal += pal; ca.pos++;
        if (pal > 0) { r.posOc++; g.oc++; bb.oc++; ca.oc++; }
        (pos[x.k] && pos[x.k].it || []).forEach(function (i) {
          if (!i.s) return;
          var s = r.skus[i.s] || (r.skus[i.s] = { pal: 0, pos: [] });
          s.pal += +i.p || 0; s.pos.push(x.k);
        });
      });
    });
    r.nSkus = Object.keys(r.skus).length;
    return r;
  }
  function pct(a, b) { return b ? Math.round(a / b * 1000) / 10 : 0; }
  function nombreCelda(k) {
    var p = k.split('|'), b = layout.bloques[p[0]], fc = p[1].split('-');
    return (b ? b.nombre : p[0]) + ' · fila ' + (+fc[0] + 1) + ' · pos. ' + (+fc[1] + 1);
  }
  function colorSku(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return PALETA[h % PALETA.length]; }

  // ---------- mapa ----------
  var mapa = L.map('lienzo', { preferCanvas: true, zoomSnap: 0.25, maxZoom: 23, zoomControl: true }).setView([SEM.trans.lat, SEM.trans.lng], 18.5);
  var render = L.canvas({ padding: 0.3, tolerance: 2 });
  var esri = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 19, maxZoom: 23, attribution: 'Imagen &copy; Esri, Maxar' });
  var osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19, maxZoom: 23, attribution: '&copy; colaboradores de OpenStreetMap' });
  var capaCeldas = L.layerGroup().addTo(mapa), capaEtq = L.layerGroup().addTo(mapa), capaManijas = L.layerGroup().addTo(mapa);

  function ponerBase() {
    [esri, osm].forEach(function (l) { if (mapa.hasLayer(l)) mapa.removeLayer(l); });
    (cfg.base === 'osm' ? osm : esri).addTo(mapa);
    var caja = document.querySelector('.mapa-caja'), claro = cfg.base === 'claro' || cfg.base === 'osm';
    caja.classList.toggle('gris', cfg.base === 'gris'); caja.classList.toggle('claro', cfg.base === 'claro'); caja.classList.toggle('fondo-claro', claro);
    C.vacia = claro ? '#2F6690' : '#8EC5E8';
    if (Object.keys(poligonos).length) restilar();
    marcar('.capas [data-b]', 'b', cfg.base);
    dibujarLeyenda();
  }
  mapa.on('zoomend viewreset', dibujarEtiquetas);
  mapa.on('moveend', dibujarEtiquetas);

  var poligonos = {};
  function estilo(b, k) {
    var off = b.off && b.off[k.split('|')[1]];
    if (off) return { color: C.off, weight: 1, dashArray: '3 3', fillOpacity: 0.05, fillColor: C.off, opacity: 0.8 };
    var pal = palDe(k), cap = capDe(b, k), p = pos[k], col, fo;
    var cat = abcDe(k);
    if (cfg.color === 'abc') { col = cat ? ABC[cat] : C.vacia; fo = cat ? (pal ? 0.78 : 0.3) : (pal ? 0.35 : 0.06); }
    else if (cfg.color === 'sug') { var sg = planVista && planVista[k]; col = sg ? colorSku(sg.f || sg.cods[0]) : C.vacia; fo = sg ? 0.75 : 0.06; }
    else if (cfg.color === 'fres') { var fr = pal ? fresPos(k) : { est: 'sin' }; col = FRES[fr.est] || C.vacia; fo = FRES[fr.est] ? (fr.est === 'ok' ? 0.35 : 0.85) : pal ? 0.25 : 0.06; }
    else if (cfg.color === 'adh') { var ad = adhDe(b, k); col = ADH[ad.est] || C.vacia; fo = ADH[ad.est] ? 0.8 : ad.est === 'sincat' ? 0.3 : 0.06; }
    else if (cfg.color === 'sku' && p && p.it && p.it.length && p.it[0].s) { col = colorSku(p.it[0].s); fo = 0.75; }
    else if (cfg.color === 'carril') { var du = b.tipo === 'cancha' ? asigOf[k] : asignadoDe(k), ot = du && p && p.it && p.it.some(function (i) { return i.s && +i.p > 0 && String(i.s) !== String(du); }); col = ot ? '#FF4D4D' : du ? colorSku(du) : C.vacia; fo = ot ? 0.85 : du ? (pal ? 0.8 : 0.35) : 0.06; }
    else if (!pal) { col = C.vacia; fo = 0.08; }
    else { col = pal > cap ? C.exc : pal >= cap ? C.llena : C.parc; fo = 0.6; }
    var marcada = busca && p && p.it && p.it.some(function (i) { return i.s === busca; });
    var s = { color: col, fillColor: col, fillOpacity: fo, weight: 1.2, opacity: 0.95, dashArray: null };
    if (busca && !marcada) { s.fillOpacity = fo * 0.25; s.opacity = 0.3; }
    if (marcada) { s.weight = 3; s.color = '#FFFFFF'; }
    if (k === sel) { s.weight = 3.5; s.color = C.sel; }
    if (modo === 'edit' && b.id === selB && k !== sel) { s.color = '#FFB35C'; s.weight = 2; }
    return s;
  }
  function dibujar() {
    capaCeldas.clearLayers(); poligonos = {};
    planVista = cfg.color === 'sug' ? plan() : null;
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id];
      for (var f = 0; f < b.filas; f++) for (var c = 0; c < b.cols; c++) {
        var k = id + '|' + f + '-' + c, off = b.off && b.off[f + '-' + c];
        if (off && modo !== 'edit') continue;
        var pg = L.polygon(celdaPoly(b, f, c), Object.assign({ renderer: render, bubblingMouseEvents: false }, estilo(b, k)));
        pg.k = k; pg.on('click', clicCelda);
        pg.addTo(capaCeldas); poligonos[k] = pg;
      }
    });
    dibujarEtiquetas(); dibujarManijas(); dibujarKpis();
  }
  function restilar() {
    planVista = cfg.color === 'sug' ? plan() : null;
    Object.keys(poligonos).forEach(function (k) { poligonos[k].setStyle(estilo(layout.bloques[k.split('|')[0]], k)); });
    dibujarEtiquetas(); dibujarKpis();
  }
  function dibujarEtiquetas() {
    capaEtq.clearLayers();
    var z = mapa.getZoom(), bnd = mapa.getBounds().pad(0.1);
    if (cfg.color === 'sug') {   // paredes (rojo) y pasos (verde) que usa el plan de almacén para medir el recorrido
      PAREDES.forEach(function (pl) { L.polyline(pl.map(function (p) { return aLL(p[0], p[1]); }), { renderer: render, color: '#FF4D4D', weight: 5, opacity: 0.9, interactive: false }).addTo(capaEtq); });
      PASOS.forEach(function (p) { L.circleMarker(aLL(p.x, p.y), { renderer: render, radius: 9, color: '#2ECC71', weight: 3, fillOpacity: 0.3, interactive: false }).bindTooltip(p.n, { permanent: z >= 19, direction: 'top', className: 'etq' }).addTo(capaEtq); });
    }
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id];
      if (z >= 19) {
        var ll = aLL(b.x + U.ancho(b) / 2, b.y - 0.9);
        if (bnd.contains(ll)) L.tooltip({ permanent: true, direction: 'center', className: 'etq etq-blq', interactive: false }).setLatLng(ll).setContent(esc(b.nombre)).addTo(capaEtq);
        if (b.tipo !== 'cancha') { var cl = U.calle(b); L.polyline([aLL(cl[0][0], cl[0][1]), aLL(cl[1][0], cl[1][1])], { renderer: render, color: '#22D3EE', weight: 4, opacity: 0.9, dashArray: '6 4', interactive: false }).addTo(capaEtq); }
      }
      if (z < 21) return;
      celdas(b).forEach(function (x) {
        var p = pos[x.k], sg = cfg.color === 'sug' && planVista ? planVista[x.k] : null, du = cfg.color === 'carril' ? (b.tipo === 'cancha' ? asigOf[x.k] : asignadoDe(x.k)) : '';
        if (cfg.color === 'carril' ? !du : !sg && (cfg.color === 'sug' || !p || !p.it || !p.it.length)) return;
        var mc = U.centro(b, x.f, x.c), ll = aLL(mc.x, mc.y);
        if (!bnd.contains(ll)) return;
        var t = du ? du : sg ? codPlan(x.k, sg) : p.it.map(function (i) { return i.s; }).join('/');
        L.tooltip({ permanent: true, direction: 'center', className: 'etq', interactive: false }).setLatLng(ll).setContent(esc(t)).addTo(capaEtq);
      });
    });
  }
  function dibujarLeyenda() {
    var h = cfg.color === 'fres' ? fresLeyenda() : cfg.color === 'sug'
      ? (!abcProd ? '<span class="sub" style="color:#FFB35C">Todavía no se pudo leer el ABC del Tablero Depósito.</span>'
        : '<span><i style="border-color:#1F6FD1;background:#1F6FD1"></i>Color = producto sugerido para la posición</span><span class="sub" style="color:#A9AEB6">Acercá el mapa para ver el código sugerido · tocá una posición para ver hoy vs. sugerido</span>')
      : cfg.color === 'adh'
      ? (!abcProd ? '<span class="sub" style="color:#FFB35C">Todavía no se pudo leer el ABC del Tablero Depósito.</span>'
        : '<span><i style="border-color:' + ADH.ok + ';background:' + ADH.ok + '"></i>En su zona</span><span><i style="border-color:' + ADH.subir + ';background:' + ADH.subir + '"></i>Rota más que su zona (acercar)</span><span><i style="border-color:' + ADH.bajar + ';background:' + ADH.bajar + '"></i>Rota menos que su zona</span><span><i style="border-color:' + C.vacia + '"></i>Vacía o sin categoría</span><span class="sub" style="color:#A9AEB6">ABC de ' + esc(mesTxt(abcProd.mes)) + '</span>')
      : cfg.color === 'abc'
      ? ['A', 'B', 'C'].map(function (k) { return '<span><i style="border-color:' + ABC[k] + ';background:' + ABC[k] + '"></i>Posición ' + k + '</span>'; }).join('') + '<span><i style="border-color:' + C.vacia + '"></i>Sin categoría</span><span class="sub" style="color:#A9AEB6">Relleno fuerte = con pallets</span>'
      : cfg.color === 'carril'
      ? '<span><i style="border-color:#1F6FD1;background:#1F6FD1"></i>Color = SKU dueño del carril (claro: vacío)</span><span><i style="border-color:#FF4D4D;background:#FF4D4D"></i>Tiene otro SKU</span><span class="sub" style="color:#A9AEB6">Tocá una posición para asignar su carril.</span>'
      : cfg.color === 'sku'
      ? '<span><i style="border-color:#1F6FD1;background:#1F6FD1"></i>Color = SKU principal de la posición</span><span><i style="border-color:' + C.vacia + '"></i>Vacía</span>'
      : '<span><i style="border-color:' + C.vacia + '"></i>Vacía</span><span><i style="border-color:' + C.parc + ';background:' + C.parc + '"></i>Con lugar</span><span><i style="border-color:' + C.llena + ';background:' + C.llena + '"></i>Completa</span><span><i style="border-color:' + C.exc + ';background:' + C.exc + '"></i>Más pallets que capacidad</span>';
    if (modo === 'edit') h += '<span><i style="border-color:' + C.off + ';border-style:dashed"></i>No es posición</span>';
    document.getElementById('ley').innerHTML = h;
    var lf = document.getElementById('ley-fres'); if (lf) lf.onchange = function () { cfg.fres = +lf.value; guardar('ldDepCfg', cfg); restilar(); panel(); };
  }

  // ---------- manijas (alinear grillas y mover bloques) ----------
  function manija(ll, cls, alArrastrar, alSoltar) {
    var m = L.marker(ll, { draggable: true, icon: L.divIcon({ className: '', html: '<div class="manija ' + cls + '"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }), zIndexOffset: 1000 });
    var pend = false;
    m.on('drag', function () { if (pend) return; pend = true; requestAnimationFrame(function () { pend = false; alArrastrar(m.getLatLng()); }); });
    m.on('dragend', function () { alArrastrar(m.getLatLng()); alSoltar(); });
    return m.addTo(capaManijas);
  }
  function moverTodo() {
    Object.keys(poligonos).forEach(function (k) { var p = k.split('|'), fc = p[1].split('-'); poligonos[k].setLatLngs(celdaPoly(layout.bloques[p[0]], +fc[0], +fc[1])); });
  }
  function dibujarManijas() {
    capaManijas.clearLayers();
    var W = layout.croquis.ancho, H = layout.croquis.alto;
    if (modo === 'alin') {
      var mRot;
      manija(aLL(W / 2, H / 2), '', function (ll) {
        layout.trans.lat = ll.lat; layout.trans.lng = ll.lng; moverTodo(); mRot.setLatLng(aLL(W, H / 2)); panelAlin(true);
      }, guardarLayout);
      mRot = manija(aLL(W, H / 2), 'rot', function (ll) {
        var t = layout.trans, rx = (ll.lng - t.lng) * M * Math.cos(t.lat * Math.PI / 180), ry = (t.lat - ll.lat) * M;
        t.ang = Math.round(Math.atan2(ry, rx) * 180 / Math.PI * 10) / 10;
        t.esc = Math.round(Math.hypot(rx, ry) / (W / 2) * 1000) / 1000;
        moverTodo(); panelAlin(true);
      }, function () { guardarLayout(); dibujarManijas(); });
    } else if (modo === 'edit' && selB && layout.bloques[selB]) {
      var b = layout.bloques[selB];
      manija(aLL(b.x, b.y), 'blq', function (ll) {
        var p = aLocal(ll); b.x = Math.round(p.x * 100) / 100; b.y = Math.round(p.y * 100) / 100;
        Object.keys(poligonos).forEach(function (k) { if (k.indexOf(b.id + '|') === 0) { var fc = k.split('|')[1].split('-'); poligonos[k].setLatLngs(celdaPoly(b, +fc[0], +fc[1])); } });
        var ix = document.getElementById('b-x'), iy = document.getElementById('b-y');
        if (ix) { ix.value = b.x; iy.value = b.y; }
      }, function () { guardarLayout(); dibujarEtiquetas(); });
    }
  }

  // ---------- clics ----------
  function clicCelda(e) {
    var k = e.target.k, id = k.split('|')[0];
    if (modo === 'alin') return;
    sel = k;
    if (modo === 'edit') { selB = id; dibujarManijas(); panelEdit(); }
    else panelPos();
    restilar();
  }
  mapa.on('click', function () { if (modo === 'alin') return; sel = null; if (modo === 'edit') { selB = null; dibujarManijas(); } panel(); restilar(); });

  // ---------- paneles ----------
  var $panel = document.getElementById('panel');
  function panel() { if (modo === 'pos') panelPos(); else if (modo === 'edit') panelEdit(); else panelAlin(); }

  function panelPos() {
    panelPosArmar();
    if (sel && poligonos[sel] && !puede('editar')) {
      var t = $panel.querySelector('.tarj');
      t.querySelectorAll('input, select, button').forEach(function (x) { x.disabled = true; });
      t.insertAdjacentHTML('beforeend', '<p class="nota">Solo lectura: tu rol (' + esc(ROLES[yo.rol].nombre) + ') no modifica posiciones desde la web.</p>');
    } else if (sel && poligonos[sel] && !puede('abc')) {
      $panel.querySelectorAll('[data-cat],[data-catcopia]').forEach(function (x) { x.disabled = true; });
    }
  }
  function panelPosArmar() {
    var h = '';
    if (desde) h += '<p class="nota"><span class="chip nar">Arrastrado del ' + esc(fdia(desde)) + '</span> El ' + esc(fdia(DIA)) + ' arrancó con las posiciones de ese día. Lo que cambies queda solo en este día.</p>';
    if (sel && poligonos[sel]) {
      var b = layout.bloques[sel.split('|')[0]], p = pos[sel] || { it: [] }, cap = capDe(b, sel), pal = palDe(sel);
      var it = p.it && p.it.length ? p.it : [{ s: '', p: 0 }];
      h += '<div class="tarj"><h2>' + esc(nombreCelda(sel)) + '</h2>' +
        '<div class="grid2"><label class="campo">Apilabilidad<select id="p-ap"><option value="">Del bloque (' + b.apil + ')</option>' +
        [1, 2, 3, 4, 5].map(function (n) { return '<option' + (p.ap === n ? ' selected' : '') + '>' + n + '</option>'; }).join('') + '</select></label>' +
        '<label class="campo">Pallets por frente<input value="' + (b.prof || 1) + '" disabled title="Se cambia en Editar layout"></label></div>' +
        '<div class="campo">Categoría de la posición<div class="seg cat" role="group" aria-label="Categoría">' +
        ['A', 'B', 'C', ''].map(function (k) { return '<button type="button" data-cat="' + k + '" aria-pressed="' + (abcDe(sel) === k) + '"' + (k ? ' style="--c:' + ABC[k] + '"' : '') + '>' + (k || 'Sin') + '</button>'; }).join('') +
        '</div><div class="fila-btn"><button type="button" class="btn sec chico" data-catcopia="fila">Categoría a toda la fila</button><button type="button" class="btn sec chico" data-catcopia="col">Categoría a toda la columna</button></div></div>' +
        '<div class="cap"><div class="medidor"><i class="' + (pal > cap ? 'exc' : pal < cap ? 'parc' : '') + '" style="width:' + Math.min(100, pct(pal, cap)) + '%"></i></div><b>' + pal + ' / ' + cap + ' pallets</b></div>' +
        '<p class="nota" style="margin:6px 0 2px">Pila de <b>abajo (piso, nivel 1) hacia arriba</b>. Con ▲▼ cambiás el orden.</p>' +
        (function () { var av = U.fefoPila(p.it, apilDe(b, sel), b.prof || 1); return av.map(function (a) { return '<p class="nota" style="color:#FFB35C;margin:2px 0">⚠ FEFO: ' + esc(a.txt) + '</p>'; }).join(''); })() +
        '<div class="items" id="p-items">' + it.map(function (i, n, arr) {
          var rn = U.rangoNiveles(arr, apilDe(b, sel), b.prof || 1)[n];
          return '<div class="item" data-n="' + n + '"><input class="inp" list="dl-skus" placeholder="SKU" value="' + esc(i.s) + '" data-f="s" aria-label="SKU">' +
            '<input class="inp" type="number" min="0" step="1" value="' + (+i.p || 0) + '" data-f="p" aria-label="Pallets">' +
            '<button type="button" class="x" data-quitar="' + n + '" aria-label="Quitar">×</button>' +
            (arr.length > 1 ? '<span class="orden-pila"><button type="button" class="x" data-subir="' + n + '" aria-label="Subir en la pila"' + (n === arr.length - 1 ? ' disabled' : '') + '>▲</button><button type="button" class="x" data-bajar="' + n + '" aria-label="Bajar en la pila"' + (n === 0 ? ' disabled' : '') + '>▼</button></span>' : '') +
            '<small>' + (rn ? '<b>' + esc(rn) + '</b> · ' : '') + esc(descSku(i.s)) + (i.s && abcProd ? ' · <b>clase ' + claseProd(i.s, b) + '</b>' + (abcDe(sel) && claseProd(i.s, b) !== abcDe(sel) ? ' (posición ' + abcDe(sel) + ')' : '') : '') + (i.v ? ' · vence ' + esc(fdia(i.v)) + '/' + esc(String(i.v).slice(2, 4)) : '') + (i.l ? ' · lote ' + esc(i.l) : '') + '</small></div>';
        }).join('') + '</div>' +
        '<div class="fila-btn"><button type="button" class="btn sec chico" id="p-mas">+ Otro SKU (posición mixta)</button>' +
        '<button type="button" class="btn sec chico" id="p-lleno">Completar a ' + cap + '</button></div>' +
        '<div class="fila-btn"><button type="button" class="btn sec chico" id="p-fila">Copiar a toda la fila</button><button type="button" class="btn sec chico" id="p-col">Copiar a toda la columna</button>' +
        '<button type="button" class="btn malo chico" id="p-vaciar">Vaciar</button></div>' +
        '<p class="nota">Cada cambio se guarda solo. Al poner un SKU nuevo se completa la capacidad; corregí los pallets si no está llena.</p></div>';
      if (b.tipo !== 'cancha') {
        var du = asignadoDe(sel), cc = +sel.split('|')[1].split('-')[1], otros = [];
        celdas(b).forEach(function (x) { if (x.c === cc) (pos[x.k] && pos[x.k].it || []).forEach(function (i) { if (i.s && +i.p > 0 && du && String(i.s) !== du && otros.indexOf(i.s) < 0) otros.push(i.s); }); });
        h += '<div class="tarj"><h3>Carril P' + (cc + 1) + ' de ' + esc(b.nombre) + '</h3><p class="nota">Toda la columna, de la fila 1 (calle) al fondo. Los ingresos de ese SKU van primero a sus carriles y ningún otro SKU se guarda acá.</p>' +
          '<p>Asignado a: <b>' + (du ? esc(du) + ' · ' + esc(descSku(du)) : 'nadie (libre)') + '</b></p>' +
          (otros.length ? '<p class="nota" style="color:#FF8A8A">Hoy tiene ' + esc(otros.join(', ')) + ': hay que sacarlo de este carril.</p>' : '') +
          (puede('abc') ? '<div class="fila-btn"><input class="inp" id="p-carril" list="dl-skus" placeholder="SKU" value="' + esc(du) + '" style="flex:1"><button type="button" class="btn prim chico" id="p-carril-ok">Asignar</button>' + (du ? '<button type="button" class="btn sec chico" id="p-carril-x">Liberar</button>' : '') + '</div>' +
            '<div class="fila-btn"><button type="button" class="btn sec chico" id="p-carril-bloque">Asignar este SKU a todo el bloque</button></div>' : '') + '</div>';
      }
      var frs = (p.it || []).map(function (i, n) { return { k: sel, n: n, i: i, f: fresDe(i) }; }).filter(function (x) { return +x.i.p && (x.f.est === 'bloq' || x.f.est === 'riesgo'); });
      if (frs.length) h += '<div class="tarj" style="border-left:4px solid ' + FRES.bloq + '"><h3>Frescura</h3>' + frs.map(function (x) { return '<p><b>' + esc(x.i.s) + '</b> × ' + x.i.p + ' ' + fresChip(x.f) + '<br><span class="sub">' + esc(fresTxt(x.f)) + '</span></p>'; }).join('') +
        '<div class="fila-btn"><button type="button" class="btn prim chico" id="p-fres">Imprimir planilla SKU frescura</button></div></div>';
      if (abcProd) { var sg = (planVista || plan() || {})[sel];
        h += '<div class="tarj"><h3>Sugerencia para esta posición</h3><p>Hoy: <b>' + esc((p.it || []).map(function (i) { return i.s; }).join(' / ') || 'vacía') + '</b><br>Va: <b>' + esc(sg ? codPlan(sel, sg) + ' · ' + (descSku(codPlan(sel, sg)) || sg.f) : 'sin sugerencia') + '</b>' + (sg ? ' (clase ' + esc(sg.cl) + ')' : '') + (sg && sg.lanz ? '<br><b style="color:#2ECC71">Lanzamiento: va primero en su sector.</b>' : '') + (sg && sg.prestado ? '<br><span style="color:#FFB35C">Es de ' + esc(sg.prestado) + ', pero ahí no entra: queda acá, lo más cerca posible.</span>' : '') + '</p>' +
          '<p class="nota">' + (b.tipo === 'cancha' ? 'Sector: <b>' + esc(SECTORES[sectorDe(b.id, esFondo(b) ? 0 : +sel.split('|')[1].split('-')[0])] || 'sin sector') + '</b>. ' : 'Almacén: ABC por pallets (6 meses). Las posiciones con menos recorrido real del autoelevador (muelle → paso del alero → zona → paso a picking → punta este de las canchas, sin atravesar paredes) son para los A. ' + (sg && sg.tl ? 'Zona de ' + (sg.tl === 'laton' ? 'latones' : 'latas') + ' (no se mezclan). ' : '')) + (b.tipo === 'cancha' ? 'Dentro del sector se arma por ABC: los que más se pickean, en los frentes más cerca de la reposición y con más frentes. "Hoy" es lo cargado hoy; "Va" es lo que pide el plan (igual que "SKU sugerido" en el CSV).' : 'Calle (columna) de un solo producto: se entra por la fila 1 y nunca hay otro producto adelante. Los de mucho volumen van a calles largas; los de 1-2 pallets, a las cortas.') + '</p></div>'; }
    } else {
      if (cfg.color === 'fres') { var fl = fresLista(); h += '<div class="tarj"><h2>Frescura</h2><p>' + (fl.length ? '<b>' + fl.length + '</b> posiciones con pallets bloqueados o con bloqueo en ≤ ' + (+cfg.fres || 30) + ' días. Tocá una en rojo o ámbar para imprimir su planilla.' : 'No hay pallets con problema de frescura con ese margen.') + '</p>' +
        '<div class="fila-btn"><button type="button" class="btn prim chico" id="p-fres-todas">Ver la lista y elegir cuáles imprimir</button></div></div>'; }
      h += '<div class="tarj"><h2>Posiciones</h2><p>Tocá un cuadrito del mapa para cargar SKU, pallets y apilabilidad. Acercá el mapa para ver los códigos.</p>' +
        (puede('editar') ? '<div class="fila-btn"><button type="button" class="btn sec chico" id="p-planilla">Poner en las canchas los SKU de la planilla</button></div><p class="nota">Completa los frentes de cancha vacíos del ' + esc(fdia(DIA)) + ' con el SKU del layout (noviembre 2026), con 0 pallets. No toca los que ya tienen SKU.</p>' : '') + '</div>';
    }
    var r = calcular();
    h += '<div class="tarj"><h3>Buscar SKU</h3><input class="inp" id="p-busca" list="dl-skus" placeholder="Código de SKU" value="' + esc(busca) + '">';
    if (busca) {
      var s = r.skus[busca];
      h += s ? '<p class="nota">' + (skus[busca] ? esc(descSku(busca)) + ' — ' : '') + '<b>' + s.pal + ' pallets</b> en ' + s.pos.length + ' posiciones</p><ul class="lista">' +
        s.pos.map(function (k) { return '<li><button type="button" data-ir="' + esc(k) + '"><span>' + esc(nombreCelda(k)) + '</span><b>' + palDe(k) + '</b></button></li>'; }).join('') + '</ul>'
        : '<p class="nota">Ese SKU no está en ninguna posición el ' + esc(fdia(DIA)) + '.</p>';
    }
    h += '</div>';
    $panel.innerHTML = h + datalist();
    var bp = document.getElementById('p-planilla'); if (bp) bp.onclick = cargarPlanilla;
    var pf = document.getElementById('p-fres'); if (pf) pf.onclick = function () { imprimirFrescura((pos[sel].it || []).map(function (i, n) { return { k: sel, n: n, i: i, f: fresDe(i) }; }).filter(function (x) { return +x.i.p && (x.f.est === 'bloq' || x.f.est === 'riesgo'); })); };
    var pft = document.getElementById('p-fres-todas'); if (pft) pft.onclick = function () { location.hash = 'frescura'; irVista('frescura'); };
    var b2 = document.getElementById('p-busca');
    b2.onchange = function () { busca = b2.value.trim(); panelPos(); restilar(); };
    $panel.querySelectorAll('[data-ir]').forEach(function (x) { x.onclick = function () { irA(x.dataset.ir); }; });
    if (!sel || !poligonos[sel]) return;
    var bl = layout.bloques[sel.split('|')[0]];
    var pc = document.getElementById('p-carril');
    if (pc) {
      var cSel = carrilDe(sel), una = {};
      document.getElementById('p-carril-ok').onclick = function () { var s = pc.value.trim(); if (!s) return aviso('Poné el SKU.'); una = {}; una[cSel] = s; guardarCalles(una); aviso('Carril asignado a ' + s + '.'); panelPos(); };
      var px = document.getElementById('p-carril-x'); if (px) px.onclick = function () { una = {}; una[cSel] = null; guardarCalles(una); aviso('Carril liberado.'); panelPos(); };
      document.getElementById('p-carril-bloque').onclick = function () {
        var s = pc.value.trim(); if (!s) return aviso('Poné el SKU.');
        if (!confirm('¿Asignar ' + s + ' a las ' + bl.cols + ' columnas de ' + bl.nombre + '?')) return;
        var todo = {}; for (var c = 0; c < bl.cols; c++) todo[bl.id + '|' + c] = s; guardarCalles(todo); aviso(bl.nombre + ': todos los carriles para ' + s + '.'); panelPos();
      };
    }
    document.getElementById('p-ap').onchange = function (e) { var p = asegurar(sel); if (e.target.value) p.ap = +e.target.value; else delete p.ap; cambio(); };
    $panel.querySelectorAll('#p-items input').forEach(function (inp) {
      inp.onchange = function () {
        var p = asegurar(sel), n = +inp.closest('.item').dataset.n;
        while (p.it.length <= n) p.it.push({ s: '', p: 0 });
        if (inp.dataset.f === 's') {
          var nuevo = inp.value.trim().split(' ')[0];
          if (nuevo && !p.it[n].s && !p.it[n].p) p.it[n].p = Math.max(0, capDe(bl, sel) - palDe(sel));
          p.it[n].s = nuevo;
        } else p.it[n].p = Math.max(0, Math.round(num(inp.value, 0)));
        cambio();
      };
    });
    var moverPila = function (n, d) { var p = asegurar(sel), m = n + d; if (m < 0 || m >= p.it.length) return; var t = p.it[n]; p.it[n] = p.it[m]; p.it[m] = t; cambio(); };
    $panel.querySelectorAll('[data-subir]').forEach(function (x) { x.onclick = function () { moverPila(+x.dataset.subir, 1); }; });
    $panel.querySelectorAll('[data-bajar]').forEach(function (x) { x.onclick = function () { moverPila(+x.dataset.bajar, -1); }; });
    $panel.querySelectorAll('[data-quitar]').forEach(function (x) { x.onclick = function () { var p = asegurar(sel); p.it.splice(+x.dataset.quitar, 1); cambio(); }; });
    document.getElementById('p-mas').onclick = function () { var p = asegurar(sel); if (!p.it.length) p.it.push({ s: '', p: 0 }); p.it.push({ s: '', p: 0 }); panelPos(); };
    document.getElementById('p-lleno').onclick = function () {
      var p = asegurar(sel); if (!p.it.length) return aviso('Primero poné un SKU.');
      var resto = capDe(bl, sel) - palDe(sel); p.it[p.it.length - 1].p = Math.max(0, (+p.it[p.it.length - 1].p || 0) + resto); cambio();
    };
    document.getElementById('p-vaciar').onclick = function () { var ap = pos[sel] && pos[sel].ap; pos[sel] = ap ? { it: [], ap: ap } : { it: [] }; cambio(); };
    var mismas = function (dim) {
      var fc = sel.split('|')[1].split('-');
      return celdas(bl).filter(function (x) { return x.k !== sel && (dim === 'fila' ? String(x.f) === fc[0] : String(x.c) === fc[1]); });
    };
    var copiarA = function (dim) {
      var p = pos[sel] || { it: [] }, xs = mismas(dim);
      xs.forEach(function (x) { pos[x.k] = copia(p); pendientes[x.k] = 1; });
      cambio(); aviso('Copiado a ' + xs.length + ' posiciones de la ' + (dim === 'fila' ? 'fila' : 'columna') + '.');
    };
    document.getElementById('p-fila').onclick = function () { copiarA('fila'); };
    document.getElementById('p-col').onclick = function () { copiarA('col'); };
    var ponerCat = function (keys, v) {
      bl.abc = bl.abc || {};
      keys.forEach(function (k) { var fc = k.split('|')[1]; if (v) bl.abc[fc] = v; else delete bl.abc[fc]; });
      guardarLayout(); restilar(); panelPos();
    };
    $panel.querySelectorAll('[data-cat]').forEach(function (bt) { bt.onclick = function () { ponerCat([sel], bt.dataset.cat); }; });
    $panel.querySelectorAll('[data-catcopia]').forEach(function (bt) {
      bt.onclick = function () { var xs = mismas(bt.dataset.catcopia); ponerCat(xs.map(function (x) { return x.k; }), abcDe(sel)); aviso('Categoría ' + (abcDe(sel) || 'quitada') + ' en ' + xs.length + ' posiciones más.'); };
    });
  }
  function asegurar(k) { var p = pos[k] || (pos[k] = { it: [] }); if (!p.it) p.it = []; return p; }
  var tGuardar = null, pendientes = {};
  function cambio() {
    if (sel) pendientes[sel] = 1;
    restilar(); panelPos();
    clearTimeout(tGuardar);
    tGuardar = setTimeout(function () {
      guardarDia();
      var cambios = {};
      Object.keys(pendientes).forEach(function (k) { cambios[k.replace('|', '~')] = limpiar(pos[k]); });
      pendientes = {};
      subir('patch', 'deposito/dias/' + DIA + '/pos', cambios);
      if (desde) subir('patch', 'deposito/dias/' + DIA, { desde: desde });
    }, 500);
  }
  function limpiar(p) {
    if (!p) return null;
    var it = (p.it || []).filter(function (i) { return i.s || +i.p; }).map(function (i) { var o = { s: i.s || '', p: +i.p || 0 }; if (i.v) o.v = i.v; if (i.l) o.l = i.l; return o; });
    if (!it.length && !p.ap) return null;
    var o = { it: it }; if (p.ap) o.ap = p.ap; return o;
  }
  function irA(k) {
    sel = k; var b = layout.bloques[k.split('|')[0]], fc = k.split('|')[1].split('-');
    var mc = U.centro(b, +fc[0], +fc[1]); mapa.setView(aLL(mc.x, mc.y), Math.max(mapa.getZoom(), 21));
    panel(); restilar();
  }
  // LANZAMIENTOS / INNOVACIONES (deposito/lanzamientos/{cod} = { hasta, u, t }): mientras estén vigentes van PRIMERO
  // en su sector (clase A, frentes más al este), aunque todavía no tengan historia en el ABC.
  var lanz = leer('ldDepLanz', {});
  function lanzVigente(s) { var x = lanz[String(s)]; return !!(x && (!x.hasta || x.hasta >= DIA)); }
  function guardarLanz(cod, x) { if (x) lanz[cod] = x; else delete lanz[cod]; guardar('ldDepLanz', lanz); var o = {}; o[cod] = x || null; subir('patch', 'deposito/lanzamientos', o); }
  // HEREDAR: un código nuevo (sin historia en el ABC) que es el mismo producto que otro que sí está (mismo calibre,
  // mismas palabras de la descripción) toma la familia de ese otro: misma clase y va pegado a él.
  var tokDesc = function (d) { return String(d || '').toUpperCase().replace(/[^A-Z0-9ÁÉÍÓÚÑ.,]+/g, ' ').split(' ').filter(function (w) { return w && !/^(X\d*|DE|LA|EL|Y|CC|ML|NF|NVA|NUEVA|NUEVO|PROMO|PACK|ED|EDICION|ANULADO)$/.test(w); }); };
  var heredado = {};
  function familiaHeredada(s) {
    s = String(s); if (s in heredado) return heredado[s];
    var d = (skus[s] && skus[s].d) || (vigentes && vigentes.cods && vigentes.cods[s] && vigentes.cods[s][0]) || '';
    var t = tokDesc(d), nums = t.filter(function (w) { return /^\d/.test(w); }).sort().join(','), mejor = null;
    if (t.length >= 2 && abcProd) Object.keys(abcProd.articulos).forEach(function (c) {
      var a = abcProd.articulos[c]; if (!a.f || !a.p) return;
      var t2 = tokDesc((skus[c] && skus[c].d) || ''); if (!t2.length) return;
      if (t2.filter(function (w) { return /^\d/.test(w); }).sort().join(',') !== nums) return;
      var inter = t.filter(function (w) { return t2.indexOf(w) >= 0; }).length, uni = t.length + t2.length - inter, sc = inter / uni;
      if (sc >= 0.6 && (!mejor || sc > mejor.sc)) mejor = { sc: sc, f: a.f, cod: c };
    });
    heredado[s] = mejor; return mejor;
  }
  // ALERTA DE TENDENCIA: compara la clase del ABC cerrado (p, la del layout) con la del mes en curso (t).
  // No cambia el plan: solo avisa. "Sube" = este mes viene en una clase mejor; "baja" = era A y este mes viene en C o sin venta.
  function tendencias() {
    if (!abcProd || !abcProd.tendencia) return null;
    var ord = { A: 0, B: 1, C: 2 }, fam = {};
    Object.keys(abcProd.articulos).forEach(function (c) {
      var a = abcProd.articulos[c], k = a.f || c; if (anuladoChess(c) || /^(HELADERA|HEL |GORRA|SILLA|SOMBRILLA|RACK|BANDEJA|TARIMA|PILON|BAJO COOLER|STA |CHAPADUR)/.test(a.f || '')) return;
      var x = fam[k] || (fam[k] = { f: a.f || c, cods: [], p: a.p || '', t: a.t || '', pw: a.pw || 0, tw: a.tw || 0 }); x.cods.push(c);
    });
    var dia = +String(abcProd.tendencia.hasta || '').slice(8, 10) || 0, sube = [], baja = [];
    Object.keys(fam).forEach(function (k) {
      var x = fam[k], p = x.p in ord ? ord[x.p] : 3, t = x.t in ord ? ord[x.t] : 3;
      if (t < p && x.t && x.tw >= 0.05) sube.push(x);
      else if (x.p === 'A' && t >= 2 && dia >= 7) baja.push(x);
    });
    sube.sort(function (a, b) { return (b.tw - b.pw) - (a.tw - a.pw); }); baja.sort(function (a, b) { return b.pw - a.pw; });
    return { dia: dia, hasta: abcProd.tendencia.hasta, sube: sube, baja: baja };
  }
  function cardTendencia() {
    var T = tendencias();
    if (!T) return '<div class="caja-b"><h2>Tendencia del mes (alerta)</h2><p class="nota">Todavía no llegó la tendencia: la publica el Tablero Depósito (se actualiza sola cuando entra un administrador o con "Publicar ahora").</p></div>';
    var fila = function (x, btn) { var c = x.cods[0]; return '<tr><td>' + esc(x.f) + '<div class="sub">' + esc(x.cods.join(' / ')) + '</div></td><td><b>' + esc(x.p || '–') + '</b></td><td><b>' + esc(x.t || 'sin venta') + '</b></td><td class="n">' + (x.pw || 0).toLocaleString('es-AR', { maximumFractionDigits: 2 }) + '%</td><td class="n">' + (x.tw || 0).toLocaleString('es-AR', { maximumFractionDigits: 2 }) + '%</td><td>' + (btn && puede('skus') ? (lanzVigente(c) ? '<span class="sub">ya es lanzamiento</span>' : '<button type="button" class="btn sec chico" data-tl="' + esc(c) + '">Darle prioridad</button>') : '') + '</td></tr>'; };
    var cab = '<thead><tr><th>Producto</th><th>Clase ABC (cerrado)</th><th>Clase en el mes</th><th class="n">% 3 meses</th><th class="n">% del mes</th><th></th></tr></thead>';
    return '<div class="caja-b"><h2>Tendencia del mes (alerta, no cambia el layout)</h2>' +
      '<p class="nota">Lo que va de ' + esc(mesTxt(String(T.hasta).slice(0, 7))) + ' (hasta el ' + esc(fdia(T.hasta)) + ') comparado con el ABC cerrado. El layout sigue con el ABC cerrado; esto avisa antes del cierre. "Darle prioridad" lo marca como lanzamiento por 30 días (va primero en su sector).' + (T.dia < 7 ? ' Con menos de 7 días del mes todavía no se muestran los que bajan.' : '') + '</p>' +
      '<h3>Vienen subiendo (' + T.sube.length + ')</h3>' + (T.sube.length ? '<div class="tabla-caja"><table>' + cab + '<tbody>' + T.sube.slice(0, 40).map(function (x) { return fila(x, true); }).join('') + '</tbody></table></div>' : '<p class="sub">Ninguno.</p>') +
      '<h3 style="margin-top:12px">Vienen bajando (' + T.baja.length + ')</h3>' + (T.baja.length ? '<div class="tabla-caja"><table>' + cab + '<tbody>' + T.baja.slice(0, 40).map(function (x) { return fila(x, false); }).join('') + '</tbody></table></div>' : '<p class="sub">Ninguno.</p>') + '</div>';
  }
  function anuladoChess(s) { if (vigentes && vigentes.cods) return !vigentes.cods[String(+s || s)]; var x = skus[String(s)]; return !!(x && x.a); }
  function descSku(s) {
    if (!s) return '';
    var x = skus[s]; if (!x) { var v = vigentes && vigentes.cods && vigentes.cods[String(+s || s)]; return v ? v[0] + (v[1] ? ' · ' + v[1] + ' bultos/pallet' : '') : 'No está en la lista de artículos de Chess'; }
    return x.d + (x.bp ? ' · ' + x.bp + ' bultos/pallet' : '') + (anuladoChess(s) ? ' · anulado en Chess' : '');
  }
  function datalist() {
    var ks = Object.keys(skus).filter(function (k) { return !skus[k].a; });
    if (!ks.length) return '';
    return '<datalist id="dl-skus">' + ks.slice(0, 5000).map(function (k) { return '<option value="' + esc(k) + '">' + esc(skus[k].d) + '</option>'; }).join('') + '</datalist>';
  }

  function panelEdit() {
    var h = '<div class="tarj"><h2>Editar layout</h2><p>Tocá una posición para elegir su bloque. Arrastrá el cuadrado naranja para mover el bloque. Los cambios valen para todos los días.</p>' +
      '<div class="fila-btn"><button type="button" class="btn prim chico" id="e-nuevo">+ Nueva zona</button><button type="button" class="btn sec chico" id="e-semilla">Volver al layout de la planilla</button></div></div>';
    var b = selB && layout.bloques[selB];
    if (b) {
      var fcSel = sel && sel.indexOf(b.id + '|') === 0 ? sel.split('|')[1] : null;
      h += '<div class="tarj"><h3>' + esc(b.nombre) + '</h3>' +
        '<label class="campo">Nombre<input id="b-nombre" value="' + esc(b.nombre) + '"></label>' +
        '<div class="grid2"><label class="campo">Cancha / grupo<input id="b-grupo" value="' + esc(b.grupo) + '" list="dl-grupos"></label>' +
        '<label class="campo">Tipo<select id="b-tipo"><option value="cancha"' + (b.tipo === 'cancha' ? ' selected' : '') + '>Cancha (frentes)</option><option value="piso"' + (b.tipo === 'piso' ? ' selected' : '') + '>Pallets en piso</option><option value="rack"' + (b.tipo === 'rack' ? ' selected' : '') + '>Rack</option></select></label></div>' +
        '<div class="grid2"><label class="campo">Filas<input id="b-filas" type="number" min="1" value="' + b.filas + '"></label><label class="campo">Posiciones por fila<input id="b-cols" type="number" min="1" value="' + b.cols + '"></label></div>' +
        '<div class="grid2"><label class="campo">Apilabilidad<input id="b-apil" type="number" min="1" max="6" value="' + b.apil + '"></label><label class="campo">Pallets por frente (fondo)<input id="b-prof" type="number" min="1" value="' + (b.prof || 1) + '"></label></div>' +
        (b.tipo === 'cancha' ? '<label class="campo">Las filas de esta cancha<select id="b-fondo"><option value="0"' + (!esFondo(b) ? ' selected' : '') + '>Cada fila mira a su pasillo (una posición = un frente)</option><option value="1"' + (esFondo(b) ? ' selected' : '') + '>La fila 2 está detrás de la 1 (la columna es un frente)</option></select></label>' : '') +
        (b.tipo !== 'cancha' ? '<div class="grid2"><label class="campo">La fila 1 (calle del autoelevador) está<select id="b-giro">' + [[0, 'arriba'], [90, 'a la derecha'], [180, 'abajo'], [270, 'a la izquierda']].map(function (o) { return '<option value="' + o[0] + '"' + ((+b.giro || 0) === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
          '<div class="campo">&nbsp;<button type="button" class="btn sec chico" id="b-rotar">Rotar grilla 90°</button></div></div><p class="nota">La línea celeste punteada del mapa marca la fila 1. Al rotar, el bloque no se mueve: se renumeran filas y posiciones, y los pallets de hoy quedan en su mismo lugar físico.</p>' : '') +
        '<div class="grid2"><label class="campo">Ancho posición (m)<input id="b-cw" value="' + b.cw + '"></label><label class="campo">Largo posición (m)<input id="b-ch" value="' + b.ch + '"></label></div>' +
        '<div class="grid2"><label class="campo">X (m)<input id="b-x" value="' + b.x + '"></label><label class="campo">Y (m)<input id="b-y" value="' + b.y + '"></label></div>' +
        '<p class="nota">Capacidad del bloque: ' + celdas(b).length + ' posiciones × ' + b.apil + ' × ' + (b.prof || 1) + ' = <b>' + celdas(b).length * b.apil * (b.prof || 1) + ' pallets</b></p>' +
        (fcSel ? '<div class="fila-btn"><button type="button" class="btn sec chico" id="b-toggle">' + (b.off && b.off[fcSel] ? 'Habilitar' : 'Deshabilitar') + ' la posición fila ' + (+fcSel.split('-')[0] + 1) + ' · ' + (+fcSel.split('-')[1] + 1) + '</button></div>' : '') +
        '<div class="fila-btn"><button type="button" class="btn sec chico" id="b-dup">Duplicar</button><button type="button" class="btn malo chico" id="b-borrar">Eliminar bloque</button></div>' +
        '<div id="b-conf"></div></div>';
    }
    var grupos = {}; Object.keys(layout.bloques).forEach(function (id) { grupos[layout.bloques[id].grupo] = 1; });
    h += '<datalist id="dl-grupos">' + Object.keys(grupos).map(function (g) { return '<option value="' + esc(g) + '">'; }).join('') + '</datalist>';
    $panel.innerHTML = h;
    document.getElementById('e-nuevo').onclick = function () {
      var c = aLocal(mapa.getCenter()), id = 'Z' + Date.now().toString(36).toUpperCase();
      layout.bloques[id] = { id: id, nombre: 'Zona nueva', grupo: 'Pallets en piso', tipo: 'piso', x: Math.round(c.x * 100) / 100, y: Math.round(c.y * 100) / 100, filas: 4, cols: 6, cw: 1.2, ch: 1.2, apil: 2, prof: 1, off: {} };
      selB = id; sel = null; guardarLayout(); dibujar(); panelEdit();
    };
    document.getElementById('e-semilla').onclick = function () {
      confirmar(document.getElementById('e-semilla').parentNode, 'Se reemplazan bloques y alineación por los de la planilla. Las posiciones cargadas se mantienen.', function () {
        var t = layout.trans; layout = copia(SEM); delete layout.pos; delete layout.dia; layout.trans = t; selB = null; sel = null; guardarLayout(); dibujar(); panelEdit();
      });
    };
    if (!b) return;
    var campos = { nombre: 's', grupo: 's', tipo: 's', filas: 'i', cols: 'i', apil: 'i', prof: 'i', cw: 'n', ch: 'n', x: 'n', y: 'n' };
    Object.keys(campos).forEach(function (f) {
      var inp = document.getElementById('b-' + f);
      inp.onchange = function () {
        var v = inp.value;
        if (campos[f] === 'i') v = Math.max(1, Math.round(num(v, b[f])));
        else if (campos[f] === 'n') v = num(v, b[f]);
        else v = v.trim() || b[f];
        if (f === 'cw' || f === 'ch') v = Math.max(0.3, v);
        b[f] = v; guardarLayout(); dibujar(); panelEdit();
      };
    });
    var rotarA = function (g) {
      var mapaK = U.girar(b, g), re = function (o) { if (!o) return o; var n = {}; Object.keys(o).forEach(function (fc) { n[mapaK[fc] || fc] = o[fc]; }); return n; };
      b.abc = re(b.abc); b.off = re(b.off);
      var pre = b.id + '|', viejos = Object.keys(pos).filter(function (k) { return k.indexOf(pre) === 0; }), nuevos = {}, cambios = {};
      viejos.forEach(function (k) { nuevos[pre + mapaK[k.slice(pre.length)]] = pos[k]; delete pos[k]; cambios[k.replace('|', '~')] = null; });
      Object.keys(nuevos).forEach(function (k) { pos[k] = nuevos[k]; cambios[k.replace('|', '~')] = limpiar(nuevos[k]); });
      guardarDia(); if (viejos.length) subir('patch', 'deposito/dias/' + DIA + '/pos', cambios);
      if (fb && fb.sesion()) fb.get('deposito/asig').then(function (a) {
        if (!a) return; var ch = {}, pf = b.id + '~';
        Object.keys(a).forEach(function (k) { if (k.indexOf(pf) === 0) ch[k] = null; });
        Object.keys(a).forEach(function (k) { if (k.indexOf(pf) === 0) ch[pf + mapaK[k.slice(pf.length)]] = a[k]; });
        if (Object.keys(ch).length) subir('patch', 'deposito/asig', ch);
      }).catch(function () {});
      sel = null; guardarLayout(); dibujar(); panelEdit();
      aviso('Grilla de ' + b.nombre + ' rotada: la fila 1 quedó ' + { 0: 'arriba', 90: 'a la derecha', 180: 'abajo', 270: 'a la izquierda' }[g] + '.' + (viejos.length ? ' Se renumeraron ' + viejos.length + ' posiciones cargadas de hoy.' : ''));
    };
    var bg = document.getElementById('b-giro'); if (bg) bg.onchange = function () { rotarA(+bg.value); };
    var bfo = document.getElementById('b-fondo'); if (bfo) bfo.onchange = function () { b.fondo = +bfo.value; guardarLayout(); dibujar(); panelEdit(); };
    var br0 = document.getElementById('b-rotar'); if (br0) br0.onclick = function () { rotarA(((+b.giro || 0) + 90) % 360); };
    var tg = document.getElementById('b-toggle');
    if (tg) tg.onclick = function () { var fc = sel.split('|')[1]; b.off = b.off || {}; if (b.off[fc]) delete b.off[fc]; else b.off[fc] = 1; guardarLayout(); dibujar(); panelEdit(); };
    document.getElementById('b-dup').onclick = function () {
      var n = copia(b); n.id = 'Z' + Date.now().toString(36).toUpperCase(); n.nombre = b.nombre + ' (copia)'; n.y = b.y + U.alto(b) + 1;
      layout.bloques[n.id] = n; selB = n.id; sel = null; guardarLayout(); dibujar(); panelEdit();
    };
    document.getElementById('b-borrar').onclick = function () {
      confirmar(document.getElementById('b-conf'), 'Se elimina "' + b.nombre + '" del layout (las posiciones cargadas en él dejan de contar).', function () {
        delete layout.bloques[b.id]; selB = null; sel = null; guardarLayout(); dibujar(); panelEdit();
      });
    };
  }
  function confirmar(donde, texto, si) {
    var d = document.createElement('div'); d.className = 'tarj'; d.style.marginTop = '8px';
    d.innerHTML = '<p>' + esc(texto) + '</p><div class="fila-btn"><button type="button" class="btn sec chico">Cancelar</button><button type="button" class="btn malo chico">Confirmar</button></div>';
    donde.appendChild(d);
    var bs = d.querySelectorAll('button'); bs[0].onclick = function () { d.remove(); }; bs[1].onclick = function () { d.remove(); si(); };
  }

  function panelAlin(soloValores) {
    var t = layout.trans;
    if (soloValores && document.getElementById('a-ang')) {
      document.getElementById('a-ang').value = t.ang; document.getElementById('a-esc').value = t.esc;
      document.getElementById('a-ll').textContent = t.lat.toFixed(6) + ', ' + t.lng.toFixed(6);
      return;
    }
    $panel.innerHTML = '<div class="tarj"><h2>Alinear grillas</h2><p>Mové el punto naranja (centro) hasta que las grillas caigan sobre el galpón. Con el punto blanco girás y cambiás la escala. Para el ajuste fino usá los botones.</p>' +
      '<p class="sub">Centro: <span id="a-ll">' + t.lat.toFixed(6) + ', ' + t.lng.toFixed(6) + '</span></p>' +
      '<div class="grid2"><label class="campo">Giro (°)<input id="a-ang" value="' + t.ang + '"></label><label class="campo">Escala<input id="a-esc" value="' + t.esc + '"></label></div>' +
      '<div class="grid3">' +
      [['↑ 0,5 m', 'n'], ['↓ 0,5 m', 's'], ['↺ 0,5°', 'ccw'], ['← 0,5 m', 'o'], ['→ 0,5 m', 'e'], ['↻ 0,5°', 'cw'], ['− 1 %', 'menos'], ['+ 1 %', 'mas']].map(function (x) {
        return '<button type="button" class="btn sec chico" data-a="' + x[1] + '" style="margin-bottom:6px">' + x[0] + '</button>';
      }).join('') + '</div>' +
      '<p class="nota">El conjunto mide ' + layout.croquis.ancho.toFixed(1) + ' × ' + layout.croquis.alto.toFixed(1) + ' m a escala 1 (frente de cancha = 1,2 m). Si con escala 1 no coincide con el galpón, la medida real es esa × la escala.</p></div>';
    document.getElementById('a-ang').onchange = function (e) { t.ang = num(e.target.value, t.ang); moverTodo(); dibujarManijas(); guardarLayout(); };
    document.getElementById('a-esc').onchange = function (e) { t.esc = Math.max(0.2, num(e.target.value, t.esc)); moverTodo(); dibujarManijas(); guardarLayout(); };
    $panel.querySelectorAll('[data-a]').forEach(function (bt) {
      bt.onclick = function () {
        var a = bt.dataset.a, d = 0.5, cosl = Math.cos(t.lat * Math.PI / 180);
        if (a === 'n') t.lat += d / M; if (a === 's') t.lat -= d / M;
        if (a === 'e') t.lng += d / (M * cosl); if (a === 'o') t.lng -= d / (M * cosl);
        if (a === 'cw') t.ang = Math.round((t.ang + 0.5) * 10) / 10; if (a === 'ccw') t.ang = Math.round((t.ang - 0.5) * 10) / 10;
        if (a === 'mas') t.esc = Math.round(t.esc * 1.01 * 1000) / 1000; if (a === 'menos') t.esc = Math.round(t.esc / 1.01 * 1000) / 1000;
        moverTodo(); dibujarManijas(); panelAlin(true); guardarLayout();
      };
    });
  }

  var tLayout = null;
  function guardarLayout() {
    layout.t = Date.now();
    guardar('ldDepLayout', layout);
    clearTimeout(tLayout);
    tLayout = setTimeout(function () { subir('put', 'deposito/layout', layoutParaFb()); }, 800);
  }
  function layoutParaFb() { var l = copia(layout); Object.keys(l.bloques).forEach(function (id) { if (!l.bloques[id].off || !Object.keys(l.bloques[id].off).length) delete l.bloques[id].off; }); return l; }

  function dibujarKpis() {
    var r = calcular();
    document.getElementById('kpis').innerHTML =
      '<span class="pct"><b>' + pct(r.pal, r.cap).toLocaleString('es-AR') + '%</b>ocupación</span>' +
      '<span><b>' + r.pal.toLocaleString('es-AR') + '</b>de ' + r.cap.toLocaleString('es-AR') + ' pallets</span>' +
      '<span><b>' + r.posOc + '</b>de ' + r.posT + ' posiciones</span>' +
      '<span><b>' + r.nSkus + '</b>SKUs</span>';
    if (vista === 'ocupacion') vistaOcupacion();
  }

  // ---------- vista Ocupación ----------
  function vistaOcupacion() {
    var r = calcular(), el = document.getElementById('v-ocupacion');
    var filaB = function (nom, x) {
      var p = pct(x.pal, x.cap);
      return '<div class="barra-f"><span>' + esc(nom) + '</span><div class="medidor"><i class="' + (p > 100 ? 'exc' : p < 85 ? 'parc' : '') + '" style="width:' + Math.min(100, p) + '%"></i></div><em>' + p.toLocaleString('es-AR') + '% · ' + x.pal + '/' + x.cap + '</em></div>';
    };
    var lista = Object.keys(r.skus).map(function (s) { return { s: s, d: skus[s] ? skus[s].d : '', pal: r.skus[s].pal, n: r.skus[s].pos.length }; }).sort(function (a, b) { return b.pal - a.pal; });
    el.innerHTML = '<div>' +
      '<div class="cifras">' +
      '<div class="cifra"><b>' + pct(r.pal, r.cap).toLocaleString('es-AR') + '%</b><span>Ocupación del depósito el ' + esc(fdia(DIA)) + '</span></div>' +
      '<div class="cifra"><b>' + r.pal + '</b><span>pallets de ' + r.cap + ' de capacidad</span></div>' +
      '<div class="cifra"><b>' + (r.cap - r.pal) + '</b><span>pallets libres</span></div>' +
      '<div class="cifra"><b>' + pct(r.posOc, r.posT).toLocaleString('es-AR') + '%</b><span>posiciones de piso usadas (' + r.posOc + ' de ' + r.posT + ')</span></div>' +
      '<div class="cifra"><b>' + r.nSkus + '</b><span>SKUs distintos</span></div></div>' +
      '<div class="caja-b"><h2>Ocupación por día</h2><div class="fig" id="hist"></div><p class="nota">Cada día queda guardado al cargar o cambiar posiciones.</p></div>' +
      '<div class="caja-b"><h2>Por categoría de posición</h2><div class="barras">' +
      ['A', 'B', 'C', 'Sin categoría'].filter(function (k) { return r.abc[k]; }).map(function (k) { return filaB(k.length === 1 ? 'Posiciones ' + k + ' (' + r.abc[k].pos + ')' : k + ' (' + r.abc[k].pos + ')', r.abc[k]); }).join('') + '</div></div>' +
      '<div class="cols2"><div class="caja-b"><h2>Por cancha / zona</h2><div class="barras">' +
      Object.keys(r.grupos).sort().map(function (g) { return filaB(g, r.grupos[g]); }).join('') + '</div></div>' +
      '<div class="caja-b"><h2>Por bloque</h2><div class="barras">' +
      Object.keys(r.bloques).map(function (id) { return filaB(layout.bloques[id].nombre, r.bloques[id]); }).join('') + '</div></div></div>' +
      '<div class="caja-b"><div class="herr"><h2 style="margin:0;flex:1">SKUs en el depósito</h2><button type="button" class="btn sec chico" id="o-csv">Descargar posiciones (CSV)</button></div>' +
      '<div class="tabla-caja"><table><thead><tr><th>SKU</th><th>Descripción</th><th class="n">Pallets</th><th class="n">Posiciones</th></tr></thead><tbody>' +
      lista.map(function (x) { return '<tr><td><a href="#mapa" data-sku="' + esc(x.s) + '">' + esc(x.s) + '</a></td><td>' + esc(descSku(x.s)) + '</td><td class="n">' + x.pal + '</td><td class="n">' + x.n + '</td></tr>'; }).join('') +
      '</tbody></table></div></div></div>';
    el.querySelectorAll('[data-sku]').forEach(function (a) { a.onclick = function () { busca = a.dataset.sku; }; });
    document.getElementById('o-csv').onclick = descargarCsv;
    grafHist();
  }
  function grafHist() {
    var caja = document.getElementById('hist'); if (!caja) return;
    var r = calcular(); resumenes[DIA] = Object.assign({}, resumenes[DIA], { pal: r.pal, cap: r.cap });
    var dias = Object.keys(resumenes).sort().slice(-60), W = caja.clientWidth, H = caja.clientHeight, pl = 40, pb = 24, pt = 10;
    if (!W) return;
    var x = function (i) { return pl + (dias.length < 2 ? (W - pl) / 2 : i * (W - pl - 10) / (dias.length - 1)); };
    var y = function (v) { return pt + (H - pt - pb) * (1 - v / 100); };
    var pts = dias.map(function (d, i) { var s = resumenes[d]; return [x(i), y(Math.min(110, pct(s.pal, s.cap))), d, pct(s.pal, s.cap)]; });
    var s = '<svg role="img" aria-label="Ocupación por día">';
    [0, 25, 50, 75, 100].forEach(function (v) { s += '<line x1="' + pl + '" x2="' + W + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="#E3E6EB"/><text x="' + (pl - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end" font-size="12" fill="#667085">' + v + '%</text>'; });
    s += '<polyline fill="none" stroke="#F07F1D" stroke-width="2.5" points="' + pts.map(function (p) { return p[0] + ',' + p[1]; }).join(' ') + '"/>';
    var paso = Math.ceil(pts.length / Math.max(1, Math.floor(W / 60)));
    pts.forEach(function (p, i) {
      s += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="4" fill="' + (p[2] === DIA ? '#F07F1D' : '#fff') + '" stroke="#F07F1D" stroke-width="2"><title>' + fdia(p[2]) + ': ' + p[3] + '%</title></circle>';
      if (i % paso === 0 || i === pts.length - 1) s += '<text x="' + p[0] + '" y="' + (H - 6) + '" text-anchor="middle" font-size="12" fill="#667085">' + fdia(p[2]) + '</text>';
    });
    caja.innerHTML = s + '</svg>';
  }
  window.addEventListener('resize', function () { if (vista === 'ocupacion') grafHist(); });
  function descargarCsv() {
    var filas = [['Día', 'Cancha/grupo', 'Bloque', 'Fila', 'Posición', 'Categoría', 'Apilabilidad', 'Pallets por frente', 'Capacidad', 'SKU', 'Descripción', 'Pallets', 'Vencimiento', 'Lote']];
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id];
      celdas(b).forEach(function (x) {
        var it = pos[x.k] && pos[x.k].it && pos[x.k].it.length ? pos[x.k].it : [{ s: '', p: 0 }];
        it.forEach(function (i) { filas.push([DIA, b.grupo, b.nombre, x.f + 1, x.c + 1, abcDe(x.k), apilDe(b, x.k), b.prof || 1, capDe(b, x.k), i.s, i.s && skus[i.s] ? skus[i.s].d : '', +i.p || 0, i.v || '', i.l || '']); });
      });
    });
    var csv = '﻿' + filas.map(function (f) { return f.map(function (v) { v = String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(';'); }).join('\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'lotowarehouse-posiciones-' + DIA + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ---------- vista ABC (adherencia de las posiciones al ABC de productos, R1.1.5) ----------
  var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  function mesTxt(m) { var p = String(m || '').split('-'); return p.length === 2 ? MESES[+p[1] - 1] + ' ' + p[0] : String(m || ''); }
  var ACC = { subir: 'Acercar', bajar: 'Alejar' };
  function vistaAbc() {
    var el = document.getElementById('v-abc');
    if (!abcProd) { el.innerHTML = '<div><div class="caja-b"><h2>ABC de productos</h2><p class="nota">Todavía no se pudo leer el ABC que publica el Tablero Depósito. Revisá la conexión y recargá la página.</p></div></div>'; return; }
    var r = adherencia(), t = r.tot;
    var pTxt = function (o) { return o.n ? pct(o.ok, o.n).toLocaleString('es-AR') + '%' : '–'; };
    var fila = function (nom, o) { var p = o.n ? pct(o.ok, o.n) : 100;
      return '<tr><td>' + esc(nom) + '</td><td class="n">' + o.n + '</td><td class="n">' + o.ok + '</td><td class="n">' + o.subir + '</td><td class="n">' + o.bajar + '</td><td class="n">' + o.sincat + '</td><td class="n"><b style="color:' + (p >= 90 ? '#1E8E4E' : p >= 70 ? '#B7791F' : '#C0392B') + '">' + pTxt(o) + '</b></td></tr>'; };
    var cab = '<thead><tr><th></th><th class="n">Posiciones con categoría</th><th class="n">En su zona</th><th class="n">Acercar</th><th class="n">Alejar</th><th class="n">Ocupadas sin categoría</th><th class="n">Adherencia</th></tr></thead>';
    r.mal.sort(function (p, q) { return (p.est === q.est ? 0 : p.est === 'subir' ? -1 : 1) || p.k.localeCompare(q.k, 'es', { numeric: true }); });
    el.innerHTML = '<div>' +
      '<div class="cifras">' +
      '<div class="cifra"><b>' + pTxt(t) + '</b><span>adherencia al ABC el ' + esc(fdia(DIA)) + ' (' + t.ok + ' de ' + t.n + ' posiciones)</span></div>' +
      Object.keys(r.tipo).sort().map(function (k) { var o = r.tipo[k]; return '<div class="cifra"><b>' + pTxt(o) + '</b><span>' + esc(k) + '</span></div>'; }).join('') +
      '<div class="cifra"><b>' + t.subir + '</b><span>posiciones para acercar (producto más rápido que su zona)</span></div>' +
      '<div class="cifra"><b>' + t.bajar + '</b><span>posiciones para alejar (producto más lento)</span></div></div>' +
      cardTendencia() +
      '<div class="caja-b"><h2>Adherencia por día</h2><div class="fig" id="hist-adh"></div><p class="nota">Para el seguimiento semanal (R1.1.5): se guarda cada día que se cargan o cambian posiciones.</p></div>' +
      '<div class="caja-b"><h2>Por cancha / zona</h2><div class="tabla-caja"><table>' + cab + '<tbody>' +
      Object.keys(r.grupos).sort().map(function (g) { return fila(g, r.grupos[g]); }).join('') + fila('Total', t).replace('<tr>', '<tr style="font-weight:700">') + '</tbody></table></div></div>' +
      '<div class="caja-b"><div class="herr"><h2 style="margin:0;flex:1">Productos fuera de su zona</h2><button type="button" class="btn sec chico" id="a-plan">Plan sugerido (CSV)</button>' + (puede('layout') ? '<button type="button" class="btn sec chico" id="a-cat">Proponer categorías de las canchas</button>' + (leer('ldDepCatAntes', null) ? '<button type="button" class="btn sec chico" id="a-cat-x">Volver a las categorías anteriores</button>' : '') + '<button type="button" class="btn prim chico" id="a-fijar">Fijar posiciones de las canchas</button>' +
        '<select class="inp chico" id="a-calles-g" style="width:auto">' + (function () { var gs = []; Object.keys(layout.bloques).forEach(function (id) { var b = layout.bloques[id]; if (b.tipo !== 'cancha' && gs.indexOf(b.grupo) < 0) gs.push(b.grupo); }); return gs.sort(function (a, b) { return /alero/i.test(b) - /alero/i.test(a) || (a < b ? -1 : 1); }).map(function (g) { return '<option>' + esc(g) + '</option>'; }).join(''); })() + '</select><button type="button" class="btn prim chico" id="a-calles">Fijar carriles del plan</button>' : '') + '<button type="button" class="btn sec chico" id="a-csv">Descargar (CSV para Excel)</button></div>' +
      (function () { var pl = plan(), i = planInfo; if (!pl || !i) return ''; return '<div class="cifras"><div class="cifra"><b>' + i.activos + '</b><span>productos activos (venta de picking o stock)</span></div><div class="cifra"><b>' + i.conFrente + '</b><span>con frente en las canchas según el plan</span></div><div class="cifra"><b>' + i.nuevos + '</b><span>hoy sin frente, el plan les da uno</span></div><div class="cifra"><b>' + i.frentes + '</b><span>frentes de picking en total</span></div></div>' +
        '<p class="nota">' + (i.lanz ? i.lanz + ' lanzamiento(s) vigente(s) van primero en su sector. ' : '') + (i.anulados ? 'Quedaron afuera ' + i.anulados + ' productos anulados en Chess. ' : '') + (vigentes ? 'Anulados según Chess, actualizado ' + esc(String(vigentes.generado).replace('T', ' ').slice(0, 16)) + ' (' + vigentes.n + ' artículos vigentes).' : 'Anulados según la lista de SKUs cargada (todavía no llegó la lista diaria de Chess).') + '</p>' + (i.zonas && i.zonas.length ? '<details style="margin:8px 0"><summary><b>Almacén: qué va en cada zona</b> (de menos a más recorrido)</summary><div class="tabla-caja"><table><thead><tr><th>Zona</th><th class="n">Lugares A</th><th class="n">B</th><th class="n">C</th><th>Latas / latones</th></tr></thead><tbody>' + i.zonas.map(function (z) { return '<tr><td>' + esc(z.nombre) + '</td><td class="n">' + z.A + '</td><td class="n">' + z.B + '</td><td class="n">' + z.C + '</td><td>' + (z.tl === 'laton' ? 'Latones (sin latas)' : z.tl === 'lata' ? 'Latas (sin latones)' : '') + '</td></tr>'; }).join('') + '</tbody></table></div><p class="nota">Recorrido real: el camión descarga en el alero, entra a la nave por el paso entre Alero litro A y Litro tipo C, y repone las canchas por el paso al este de Línea superior (todas se cargan por el este). Entre la fila 15/84/10 y la fila 36/42/24 der. hay pared: Zona 24 der. y 28 se entran por la calle de abajo. En Plan sugerido se ven las paredes (rojo) y los pasos (verde). El litro va solo al alero de litro y al Litro tipo C; el pulmón del alero solo latas; latas y latones nunca en la misma zona.</p><p class="nota"><b>Una calle = un producto.</b> Cada columna de una zona es una calle (se entra por la fila 1 y los pallets quedan uno detrás del otro), así que nunca hay un pallet de otro producto adelante. Los productos de mucho volumen van a calles largas aunque estén más lejos; los de 1 o 2 pallets, a las cortas. ' + (i.almCalles ? i.almCalles + ' calles en total' + (i.almLibres ? ', ' + i.almLibres + ' lugares sin asignar (solo sirven para litro o latas)' : '') + '. ' : '') + (i.almSinCalle && i.almSinCalle.length ? '<span style="color:#FFB35C">Sin calle propia (no alcanzan las calles): ' + i.almSinCalle.length + ' productos de poco movimiento (' + esc(i.almSinCalle.slice(0, 8).join(' / ')) + (i.almSinCalle.length > 8 ? '…' : '') + '). Van al frente de picking o a un hueco libre.</span>' : '') + '</p></details>' : '') + (i.porSector ? '<p class="nota">Frentes por sector: ' + i.porSector.map(function (x) { return '<b>' + esc(SECTORES[x.sec] || x.sec) + '</b> ' + x.frentes; }).join(' · ') + '</p>' : '') + (i.sinLugar.length ? '<p class="nota" style="color:#FFB35C"><b>No entran ' + i.sinLugar.length + ' productos</b> (faltan frentes): ' + esc(i.sinLugar.slice(0, 12).join(' / ')) + (i.sinLugar.length > 12 ? '…' : '') + '</p>' : '<p class="nota">Todos los productos activos tienen su frente. Dentro de cada sector se ordenan por ABC y los frentes que sobran se reparten por volumen de picking (los A primero). Los que no entran en su sector quedan en el sector con lugar más cercano.</p>'); })() +
      '<p class="nota">Clase del producto: en canchas, la de picking (bultos, ' + esc((abcProd.periodos && abcProd.periodos.picking || []).length || 3) + ' meses); en pallets en piso, la de estibas (pallets, ' + esc((abcProd.periodos && abcProd.periodos.estibas || []).length || 6) + ' meses). Un código sin movimiento cuenta como C. Tocá la ubicación para verla en el mapa.</p>' +
      '<div class="tabla-caja"><table><thead><tr><th>Ubicación</th><th>Zona</th><th>SKU</th><th>Descripción</th><th>Clase</th><th>Qué hacer</th><th>Lugar sugerido</th></tr></thead><tbody>' +
      (r.mal.length ? r.mal.map(function (m) { return m.its.filter(function (i) { return i.cl !== m.zona; }).map(function (i) {
        var est = i.cl < m.zona ? 'subir' : 'bajar';
        return '<tr><td><a href="#mapa" data-ir="' + esc(m.k) + '">' + esc(nombreCelda(m.k)) + '</a></td><td>' + esc(m.zona) + '</td><td>' + esc(i.s) + '</td><td>' + esc(descSku(i.s)) + '</td><td><b>' + esc(i.cl) + '</b></td><td style="color:' + ADH[est] + ';font-weight:700">' + ACC[est] + '</td><td>' + esc(sugerir(m.b, i.cl)) + '</td></tr>'; }).join(''); }).join('')
        : '<tr><td colspan="7" class="sub">Todo en su zona.</td></tr>') +
      '</tbody></table></div></div>' +
      '<p class="nota">ABC de ' + esc(mesTxt(abcProd.mes)) + ', publicado por el Tablero Depósito el ' + esc(new Date(abcProd.generado).toLocaleString('es-AR')) + '.</p></div>';
    el.querySelectorAll('[data-ir]').forEach(function (a) { a.onclick = function (e) { e.preventDefault(); location.hash = 'mapa'; setTimeout(function () { irA(a.dataset.ir); }, 50); }; });
    document.getElementById('a-csv').onclick = function () { descargarCsvAbc(r); };
    document.getElementById('a-plan').onclick = descargarPlan;
    var af = document.getElementById('a-fijar'); if (af) af.onclick = fijarCanchas;
    var acl = document.getElementById('a-calles'); if (acl) acl.onclick = function () { fijarCalles(document.getElementById('a-calles-g').value); };
    el.querySelectorAll('[data-tl]').forEach(function (b) { b.onclick = function () { var h = new Date(DIA + 'T12:00:00'); h.setDate(h.getDate() + 30); guardarLanz(b.dataset.tl, { hasta: h.toISOString().slice(0, 10), t: Date.now(), u: yo && yo.nombre ? yo.nombre : '', por: 'tendencia' }); aviso('Listo: ' + b.dataset.tl + ' va primero en su sector por 30 días.'); vistaAbc(); }; });
    var ac = document.getElementById('a-cat'); if (ac) ac.onclick = proponerCategorias;
    var acx = document.getElementById('a-cat-x'); if (acx) acx.onclick = volverCategorias;
    grafAdh();
  }
  function grafAdh() {
    var caja = document.getElementById('hist-adh'); if (!caja) return;
    var ad = adherencia().tot; if (ad.n) resumenes[DIA] = Object.assign({}, resumenes[DIA], { adh: pct(ad.ok, ad.n) });
    var dias = Object.keys(resumenes).filter(function (d) { return resumenes[d].adh != null; }).sort().slice(-60), W = caja.clientWidth, H = caja.clientHeight, pl = 40, pb = 24, pt = 10;
    if (!W) return;
    var x = function (i) { return pl + (dias.length < 2 ? (W - pl) / 2 : i * (W - pl - 10) / (dias.length - 1)); };
    var y = function (v) { return pt + (H - pt - pb) * (1 - v / 100); };
    var s = '<svg role="img" aria-label="Adherencia al ABC por día">';
    [0, 25, 50, 75, 100].forEach(function (v) { s += '<line x1="' + pl + '" x2="' + W + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="#E3E6EB"/><text x="' + (pl - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end" font-size="12" fill="#667085">' + v + '%</text>'; });
    var pts = dias.map(function (d, i) { return [x(i), y(resumenes[d].adh), d, resumenes[d].adh]; });
    s += '<polyline fill="none" stroke="#2E9E44" stroke-width="2.5" points="' + pts.map(function (p) { return p[0] + ',' + p[1]; }).join(' ') + '"/>';
    var paso = Math.ceil(pts.length / Math.max(1, Math.floor(W / 60)));
    pts.forEach(function (p, i) {
      s += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="4" fill="' + (p[2] === DIA ? '#2E9E44' : '#fff') + '" stroke="#2E9E44" stroke-width="2"><title>' + fdia(p[2]) + ': ' + p[3] + '%</title></circle>';
      if (i % paso === 0 || i === pts.length - 1) s += '<text x="' + p[0] + '" y="' + (H - 6) + '" text-anchor="middle" font-size="12" fill="#667085">' + fdia(p[2]) + '</text>';
    });
    caja.innerHTML = s + '</svg>';
  }
  window.addEventListener('resize', function () { if (vista === 'abc') grafAdh(); });
  function descargarPlan() {
    var pl = plan() || {}, filas = [['Día', 'ABC de', 'Cancha/grupo', 'Bloque', 'Fila', 'Posición', 'Categoría', 'SKU hoy', 'Descripción hoy', 'SKU sugerido', 'Producto sugerido', 'Clase', '¿Cambia?', 'Sector']];
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id];
      celdas(b).forEach(function (c) {
        var hoy = (pos[c.k] && pos[c.k].it || []).filter(function (i) { return i.s; }).map(function (i) { return i.s; }), sg = pl[c.k];
        var cambia = sg ? !sg.cods.some(function (x) { return hoy.indexOf(x) >= 0; }) : hoy.length > 0;
        filas.push([DIA, abcProd ? abcProd.mes : '', b.grupo, b.nombre, c.f + 1, c.c + 1, abcDe(c.k), hoy.join(' / '), hoy.map(descSku).join(' / '), sg ? codPlan(c.k, sg) : '', sg ? (descSku(codPlan(c.k, sg)) || sg.f) + (sg.cods.length > 1 ? ' (mismo producto: ' + sg.cods.join(' / ') + ')' : '') : '', sg ? sg.cl : '', cambia ? 'Sí' : 'No', SECTORES[sectorDe(id, esFondo(b) ? 0 : c.f)] || '']);
      });
    });
    var csv = '\ufeff' + filas.map(function (f) { return f.map(function (v) { v = String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(';'); }).join('\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'lotowarehouse-plan-sugerido-' + DIA + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
  }
  function descargarCsvAbc(r) {
    var filas = [['Día', 'ABC de', 'Cancha/grupo', 'Bloque', 'Fila', 'Posición', 'Categoría de la posición', 'SKU', 'Descripción', 'Producto (familia)', 'Clase del producto', 'Pallets', 'Estado', 'Lugar sugerido']];
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id];
      celdas(b).forEach(function (c) {
        var a = adhDe(b, c.k); if (a.est === 'vacia') return;
        a.its.forEach(function (i) {
          var est = !a.zona ? 'Sin categoría' : i.cl === a.zona ? 'En su zona' : i.cl < a.zona ? 'Acercar' : 'Alejar';
          filas.push([DIA, abcProd.mes, b.grupo, b.nombre, c.f + 1, c.c + 1, a.zona, i.s, descSku(i.s), famProd(i.s), i.cl, i.p, est, a.zona && i.cl !== a.zona ? sugerir(b, i.cl) : '']);
        });
      });
    });
    var csv = '\ufeff' + filas.map(function (f) { return f.map(function (v) { v = String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(';'); }).join('\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'lotowarehouse-adherencia-abc-' + DIA + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ---------- Recepción: frente de estiba con QR, y carteles de posición ----------
  // El maestro de estibas sale del Excel del frente de estiba (hoja "Maestro sku" y "Cond. Específicas MKT PLACE"):
  // se sube desde la pestaña SKUs y queda en deposito/maestro para la web y el celular.
  var maestro = leer('ldDepMaestro', null); // { sku: { cod: [negocio, bultosPallet, apil, pisos, bultosPiso, kgPallet, vidaUtil, diasBloqueo] }, cond: { cod: texto }, cargado, archivo }
  var estibasHoy = leer('ldDepEstibas', {});
  var QR_LIB = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
  var LOGOS = window.LTW_LOGOS || {};
  function datoMaestro(s) {
    var m = maestro && maestro.sku && maestro.sku[String(s).trim()];
    return m ? { neg: m[0], bp: m[1], ap: m[2], pi: m[3], bpiso: m[4], kg: m[5], vu: m[6], bd: m[7] } : null;
  }
  function sumarDias(d, n) { var x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); }
  function semanaIso(d) { var x = new Date(d + 'T12:00:00'), dia = (x.getDay() + 6) % 7; x.setDate(x.getDate() - dia + 3); var p = new Date(x.getFullYear(), 0, 4); return 1 + Math.round(((x - p) / 864e5 - 3 + (p.getDay() + 6) % 7) / 7); }
  function fLarga(d) { if (!d) return '–'; var p = d.split('-'), m = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic']; return +p[2] + '-' + m[+p[1] - 1] + '-' + p[0].slice(2); }
  function bloqueoDe(s, v) { var m = datoMaestro(s); return v && m && m.bd != null ? sumarDias(v, -m.bd) : ''; }
  function importarMaestro(f) {
    aviso('Leyendo el Excel…');
    cargarXlsx(function (XLSX) {
      var r = new FileReader();
      r.onload = function () {
        try {
          var wb = XLSX.read(r.result, { type: 'array' });
          var hoja = wb.Sheets['Maestro sku'];
          if (!hoja) return aviso('El archivo no tiene la hoja "Maestro sku".');
          var filas = XLSX.utils.sheet_to_json(hoja, { header: 1, raw: true }), enc = -1;
          for (var i = 0; i < 10 && enc < 0; i++) if (String((filas[i] || [])[0] || '').toLowerCase().indexOf('cód') === 0 || String((filas[i] || [])[0] || '').toLowerCase().indexOf('cod') === 0) enc = i;
          if (enc < 0) enc = 1;
          var n2 = function (v) { v = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isFinite(v) ? Math.round(v * 1e4) / 1e4 : null; };
          var sku = {}, n = 0;
          filas.slice(enc + 1).forEach(function (fl) {
            var cod = String(fl[0] == null ? '' : fl[0]).trim().replace(/\.0+$/, '');
            if (!/^\d+$/.test(cod) || sku[cod]) return;   // como el BUSCARV: vale la primera fila de cada código
            sku[cod] = [String(fl[1] || '').trim(), n2(fl[3]), n2(fl[7]), n2(fl[6]), n2(fl[17]), n2(fl[8]), n2(fl[9]), n2(fl[13])]; n++;
          });
          var cond = {}, hc = wb.Sheets['Cond. Específicas MKT PLACE'];
          if (hc) XLSX.utils.sheet_to_json(hc, { header: 1, raw: true }).slice(1).forEach(function (fl) { var c = String(fl[0] == null ? '' : fl[0]).trim().replace(/\.0+$/, ''); if (/^\d+$/.test(c) && fl[1]) cond[c] = String(fl[1]).trim(); });
          maestro = { sku: sku, cond: cond, cargado: new Date().toISOString(), archivo: f.name };
          guardar('ldDepMaestro', maestro);
          subir('put', 'deposito/maestro', maestro);
          aviso('Maestro de estibas cargado: ' + n + ' SKUs.');
          if (vista === 'skus') vistaSkus(); if (vista === 'recepcion') vistaRecepcion();
        } catch (e) { aviso('No pude leer el Excel: ' + e.message); }
      };
      r.readAsArrayBuffer(f);
    });
  }
  // posiciones para guardar los pallets de una estiba: primero las que el plan sugerido le da a esa familia, con lugar;
  // después posiciones vacías de la categoría de su clase de estibas; en orden de menor recorrido.
  // dónde guardar un ingreso: mismo bloque que el SKU ya tiene (todo junto), ordenado por FEFO desde la fila 1,
  // y si no está en el depósito, las posiciones del plan sugerido para su familia (ver ubicar.js y la pestaña Información)
  function posicionesPara(s, n, v) {
    var pl = plan() || {}, a = datoAbc(s), fam = a ? a.f : '', cl = a ? a.e || 'C' : 'C';
    var uso = U.usoDe(fam || (skus[s] && skus[s].d) || '');
    var cands = Object.keys(pl).filter(function (k) { var x = pl[k]; return x.tipo === 'alm' && (fam ? x.f === fam : x.cods.indexOf(String(s)) >= 0); })
      .sort(function (p, q) { return (pl[p].d || 0) - (pl[q].d || 0); });
    var otras = [], resto = [];
    Object.keys(layout.bloques).forEach(function (id) { var b = layout.bloques[id]; if (b.tipo === 'cancha') return; celdas(b).forEach(function (c) { if (palDe(c.k) || cands.indexOf(c.k) >= 0) return; (abcDe(c.k) === cl ? otras : resto).push(c.k); }); });
    var r = U.ubicar({ bloques: layout.bloques, celdas: celdas, items: function (k) { return pos[k] && pos[k].it || []; }, cap: function (k) { return capDe(layout.bloques[k.split('|')[0]], k); },
      s: s, n: n, v: v || '', uso: uso, respaldo: cands.concat(otras, resto), asignado: asignadoDe });
    var lista = []; r.dest.forEach(function (d) { for (var i = 0; i < d.n; i++) lista.push(d.k); });
    lista.mov = r.mov; lista.reac = r.reac || []; lista.falta = r.falta;
    return lista;
  }
  function cortoCelda(k) { var p = k.split('|'), b = layout.bloques[p[0]], fc = p[1].split('-'); return (b ? b.nombre.replace(/^Zona /, '') : p[0]) + ' F' + (+fc[0] + 1) + ' P' + (+fc[1] + 1); }
  var REC = leer('ldDepRecepcion', { planta: 'QUILMES', copias: 2 });
  function vistaRecepcion() {
    var el = document.getElementById('v-recepcion'), f = REC;
    var m = f.s ? datoMaestro(f.s) : null, a = f.s ? datoAbc(f.s) : null, bp = (m && m.bp) || (skus[f.s] && +skus[f.s].bp) || 0;
    var bloq = bloqueoDe(f.s, f.v), dBloq = bloq ? Math.round((new Date(bloq) - new Date(hoy())) / 864e5) : null;
    var grupos = {}; Object.keys(layout.bloques).forEach(function (id) { var g = layout.bloques[id].grupo; (grupos[g] = grupos[g] || []).push(id); });
    el.innerHTML = '<div>' +
      '<div class="caja-b"><h2>Frente de estiba con QR</h2>' +
      (!maestro ? '<p class="nota" style="color:#B7791F"><b>Falta el maestro de estibas.</b> Subí el Excel del frente de estiba en la pestaña SKUs (lee la hoja "Maestro sku") para completar apilabilidad, pisos, peso y bloqueo.</p>' : '<p class="nota">Maestro de estibas: ' + Object.keys(maestro.sku || {}).length + ' SKUs (' + esc(maestro.archivo || '') + ', ' + esc(new Date(maestro.cargado).toLocaleDateString('es-AR')) + ').</p>') +
      '<div class="rec-form">' +
      '<label class="campo">SKU<input class="inp" id="r-s" list="dl-skus" value="' + esc(f.s || '') + '" placeholder="Código"></label>' +
      '<label class="campo">Vencimiento<input class="inp" id="r-v" type="date" value="' + esc(f.v || '') + '"></label>' +
      '<label class="campo">Pallets<input class="inp" id="r-n" type="number" min="1" value="' + esc(f.n || '') + '"></label>' +
      '<label class="campo">Bultos<input class="inp" id="r-b" type="number" min="0" value="' + esc(f.b || (bp && f.n ? bp * f.n : '')) + '"></label>' +
      '<label class="campo">Lote (opcional)<input class="inp" id="r-l" value="' + esc(f.l || '') + '"></label>' +
      '<label class="campo">Planta origen<input class="inp" id="r-planta" value="' + esc(f.planta || '') + '"></label>' +
      '<label class="campo">TR<input class="inp" id="r-tr" value="' + esc(f.tr || '') + '"></label>' +
      '<label class="campo">Chofer<input class="inp" id="r-chofer" value="' + esc(f.chofer || '') + '"></label>' +
      '<label class="campo">Verificó<input class="inp" id="r-verif" value="' + esc(f.verif || '') + '"></label>' +
      '<label class="campo">Recibió<input class="inp" id="r-recib" value="' + esc(f.recib || '') + '"></label>' +
      '<label class="campo">Comentario (sale grande en el frente)<input class="inp" id="r-com" maxlength="120" value="' + esc(f.com || '') + '"></label>' +
      '<label class="campo">Copias por pallet<select class="inp" id="r-copias"><option value="2"' + (f.copias == 2 ? ' selected' : '') + '>2 (una hoja A4 por pallet)</option><option value="1"' + (f.copias == 1 ? ' selected' : '') + '>1 (media hoja por pallet)</option></select></label>' +
      '</div>' + datalist() +
      (f.s ? '<div class="rec-res"><b>' + esc(f.s) + ' · ' + esc(descSku(f.s)) + '</b>' +
        '<span>Clase de estibas: <b>' + esc(a && a.e || '–') + '</b> · picking: <b>' + esc(a && a.p || '–') + '</b></span>' +
        (m ? '<span>Apilabilidad ' + esc(m.ap) + ' · ' + esc(m.bp) + ' bultos/pallet · ' + esc(m.pi) + ' pisos · ' + esc(m.kg) + ' kg</span>' : '<span style="color:#B7791F">No está en el maestro de estibas</span>') +
        (bloq ? '<span>Bloqueo: <b>' + fLarga(bloq) + '</b> (semana ' + semanaIso(bloq) + ')' + (dBloq < 0 ? ' · <b style="color:#C0392B">YA BLOQUEADO</b>' : dBloq <= 30 ? ' · <b style="color:#B7791F">en ' + dBloq + ' días</b>' : '') + '</span>' : '') +
        (maestro && maestro.cond && maestro.cond[f.s] ? '<span style="color:#B7791F">' + esc(maestro.cond[f.s]) + '</span>' : '') +
        (f.n ? (function () { var ps = posicionesPara(f.s, +f.n, f.v); return '<span>Posiciones sugeridas: <b>' + esc(ps.map(cortoCelda).filter(function (x, i, l) { return l.indexOf(x) === i; }).slice(0, 6).join(' · ') || 'sin lugar libre') + '</b>' + (ps.falta ? ' · <b style="color:#C0392B">faltan lugares para ' + ps.falta + ' pallets</b>' : '') + '</span>' +
          (ps.reac.length ? '<span style="color:#B7791F"><b>Reacomodar carril (FEFO):</b> ' + esc(U.textoReac(layout.bloques, ps.reac)) + '</span>' : ps.mov.length ? '<span style="color:#B7791F"><b>Antes, mover (FEFO):</b> ' + esc(U.textoMov(layout.bloques, ps.mov)) + '</span>' : ''); })() : '') +
        '</div>' : '') +
      '<div class="fila-btn"><button type="button" class="btn prim" id="r-imp"' + (f.s && f.v && +f.n > 0 ? '' : ' disabled') + '>Registrar e imprimir frentes</button>' +
      (estibasHoy.ult ? '<button type="button" class="btn sec" id="r-reimp">Reimprimir la última (' + esc(estibasHoy.ult.s) + ' · ' + estibasHoy.ult.n + ' pallets)</button>' : '') + '</div>' +
      '<p class="nota">Se abre una hoja lista para imprimir (o "Guardar como PDF"). Cada pallet lleva su propio QR con SKU, vencimiento y número de pallet: en el celular se escanea el frente y después la posición donde se guarda o a donde se mueve.</p></div>' +
      '<div class="caja-b"><h2>Carteles de posición</h2><p class="nota">Un QR por posición (frente de cancha, posición de piso, alero o rack). Se imprimen una vez y se pegan en el piso, la columna o el cartel de la cancha.</p>' +
      '<div class="rec-grupos">' + Object.keys(grupos).sort().map(function (g) { return '<label><input type="checkbox" data-g="' + esc(g) + '"> ' + esc(g) + ' <span class="sub">(' + grupos[g].reduce(function (t, id) { return t + celdas(layout.bloques[id]).length; }, 0) + ')</span></label>'; }).join('') + '</div>' +
      '<div class="fila-btn"><button type="button" class="btn prim" id="r-pos">Imprimir carteles</button></div></div></div>';
    var campos = { s: 'r-s', v: 'r-v', n: 'r-n', b: 'r-b', l: 'r-l', planta: 'r-planta', tr: 'r-tr', chofer: 'r-chofer', verif: 'r-verif', recib: 'r-recib', com: 'r-com', copias: 'r-copias' };
    Object.keys(campos).forEach(function (k) {
      document.getElementById(campos[k]).onchange = function (e) {
        var val = e.target.value.trim(); if (REC[k] === val) return;
        REC[k] = val;
        if (k === 's' || k === 'n') { var mm = datoMaestro(REC.s), b2 = (mm && mm.bp) || (skus[REC.s] && +skus[REC.s].bp) || 0; if (b2 && +REC.n) REC.b = b2 * +REC.n; }
        guardar('ldDepRecepcion', REC); setTimeout(vistaRecepcion, 0);
      };
    });
    var bi = document.getElementById('r-imp'); if (bi) bi.onclick = registrarEstiba;
    var br = document.getElementById('r-reimp'); if (br) br.onclick = function () { imprimirFrentes(estibasHoy.ult); };
    document.getElementById('r-pos').onclick = function () {
      var gs = [].slice.call(el.querySelectorAll('[data-g]:checked')).map(function (x) { return x.dataset.g; });
      if (!gs.length) return aviso('Elegí al menos una cancha o zona.');
      imprimirCarteles(gs);
    };
  }
  function registrarEstiba() {
    var f = REC, n = Math.max(1, Math.round(+f.n || 0)), m = datoMaestro(f.s), a = datoAbc(f.s);
    var id = 'E' + Date.now().toString(36).toUpperCase();
    var e = { id: id, s: f.s, d: skus[f.s] ? skus[f.s].d : descSku(f.s), v: f.v, l: f.l || '', n: n, b: +f.b || 0, planta: f.planta || '', tr: f.tr || '', chofer: f.chofer || '', verif: f.verif || '', recib: f.recib || '', com: f.com || '',
      t: Date.now(), dia: hoy(), u: yo ? yo.usuario : '', bloq: bloqueoDe(f.s, f.v), cl: a ? a.e || '' : '', copias: +f.copias || 2,
      neg: m ? m.neg : '', ap: m ? m.ap : '', bp: m ? m.bp : (skus[f.s] && +skus[f.s].bp) || '', pi: m ? m.pi : '', bpiso: m ? m.bpiso : '', kg: m ? m.kg : '',
      cond: maestro && maestro.cond ? maestro.cond[f.s] || '' : '', sug: posicionesPara(f.s, n, f.v) };
    e.mov = e.sug.mov || []; e.reac = e.sug.reac || [];
    // apilabilidad del frente: la menor entre la del producto (maestro) y la de la posición donde va (bloque o posición)
    if (e.sug.length) { var k0 = e.sug[0], b0 = layout.bloques[k0.split('|')[0]], apPos = b0 ? apilDe(b0, k0) : 0;
      if (apPos && (!+e.ap || apPos < +e.ap)) { if (+e.ap) e.apProd = +e.ap; e.ap = apPos; } }
    estibasHoy.ult = e; guardar('ldDepEstibas', estibasHoy);
    var rec = Object.assign({}, e); rec.sug = e.sug.map(function (k) { return k.replace('|', '~'); }); rec.mov = e.mov.map(function (m) { return { n: m.n, v: m.v, l: m.l || '', de: m.de.replace('|', '~'), a: m.a.replace('|', '~') }; }); rec.reac = U.reacConv(e.reac, function (k) { return k.replace('|', '~'); });
    subir('put', 'deposito/estibas/' + id, rec);
    if (!fb || !fb.sesion()) aviso('Sin sesión: el frente se imprime pero la estiba no queda registrada en Firebase.');
    imprimirFrentes(e);
    REC.n = ''; REC.b = ''; REC.l = ''; REC.com = ''; guardar('ldDepRecepcion', REC); vistaRecepcion();
  }
  function qrTexto(e, i) { return ['LTW1', 'E', e.id, i, e.n, e.s, e.v || '', e.l || ''].join('|'); }
  function conQR(cb) {
    if (window.qrcode) return cb();
    var sc = document.createElement('script'); sc.src = QR_LIB; sc.onload = cb; sc.onerror = function () { aviso('No se pudo cargar el generador de QR (¿sin internet?).'); };
    document.head.appendChild(sc);
  }
  // abre la ventana enseguida (si no, el navegador la bloquea) y la completa cuando están los QR
  function abrirImpresion(titulo, css, cuerpo, qrs) {
    var w = window.open('', '_blank');
    if (!w) return aviso('El navegador bloqueó la ventana de impresión: permití ventanas emergentes para esta página.');
    w.document.write('<p style="font-family:sans-serif">Armando los frentes…</p>');
    conQR(function () {
      var svg = {};
      qrs.forEach(function (x) { var q = window.qrcode(0, 'M'); q.addData(x[1]); q.make(); svg[x[0]] = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); });
      var html = cuerpo.replace(/<div class="(qr|qrc)" data-qr="([^"]+)"><\/div>/g, function (m, c, id) { return '<div class="' + c + '">' + (svg[id] || '') + '</div>'; });
      w.document.open();
      w.document.write('<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>' + esc(titulo) + '</title><style>' + css + '</style></head><body>' + html +
        '<script>setTimeout(function(){window.print();},400);<\/script></body></html>');
      w.document.close();
    });
  }
  // Frente de estiba v2 (17/12/2026, definido con Ivo): número de pallet gigante para que el autoelevador y el
  // verificador vean de lejos cuál agarrar; SKU y clase arriba; fechas en una línea (con lugar para el prebloqueo);
  // QR y Logística Total a la derecha, DPO abajo a la derecha.
  var CSS_FRENTE = '@page{size:A4 portrait;margin:6mm}*{box-sizing:border-box}body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#000}' +
    '.hoja{height:284mm;display:flex;flex-direction:column;justify-content:space-between;page-break-after:always}.hoja:last-child{page-break-after:auto}.corte{border-top:1px dashed #888;height:0}' +
    '.fr{height:139mm;border:2px solid #000;display:flex;flex-direction:column;font-size:3.2mm}' +
    '.cel{border-right:1px solid #000;padding:.8mm 2mm;display:flex;flex-direction:column;justify-content:center;min-width:0}.cel:last-child{border-right:0}' +
    '.cel small{font-size:2.3mm;font-weight:700;color:#444}.cel b{font-size:4mm;white-space:nowrap;overflow:hidden}' +
    '.top{height:10mm;display:flex;border-bottom:1px solid #000}.top .cel{flex:1}.top .cel.w2{flex:1.5}' +
    '.r2{height:17mm;display:flex;border-bottom:1px solid #000}.r2 .prod{flex:3}.r2 .prod b{font-size:7.5mm}.r2 .sku{flex:1.1;align-items:center}.r2 .sku b{font-size:9mm}' +
    '.r2 .alm{flex:1;background:#000;color:#fff;align-items:center}.r2 .alm small{color:#fff;align-self:flex-start}.r2 .alm b{font-size:11mm;line-height:1}' +
    '.r3{height:17mm;display:flex;border-bottom:1px solid #000}.r3 .cel{flex:1.5;align-items:center}.r3 .cel small{align-self:flex-start}.r3 .cel b{font-size:8mm}.r3 .sem{flex:.8}.r3 .pre b{font-size:5mm;color:#777}' +
    '.r3 .bloqueado{background:#C00;color:#fff}.r3 .bloqueado small{color:#fff}' +
    '.r4{flex:1;display:flex;border-bottom:1px solid #000;min-height:0}.pal{flex:1;border-right:1px solid #000;position:relative;display:flex;align-items:center;justify-content:center}' +
    '.pal small{position:absolute;top:1.5mm;left:2mm;font-size:3mm;font-weight:700;color:#444}.pal b{font-size:46mm;line-height:1;letter-spacing:-1mm}' +
    '.lat{width:40mm;display:flex;flex-direction:column;align-items:center;justify-content:space-around;padding:2mm}.qr svg{width:34mm;height:34mm}.lat img{width:34mm}' +
    '.r5{height:26mm;display:flex}.datos{width:72mm;display:grid;grid-template-columns:repeat(3,1fr);border-right:1px solid #000}.datos .cel{border-bottom:1px solid #000;align-items:center}.datos .cel:nth-child(3n){border-right:0}.datos .cel:nth-child(n+4){border-bottom:0}.datos .cel small{align-self:flex-start;font-size:2mm}' +
    '.pos{flex:1;padding:1mm 2mm;border-right:1px solid #000;font-size:3mm;overflow:hidden}.pos small{font-size:2.3mm;font-weight:700;color:#444}.pos .sug{font-size:4.4mm;font-weight:700;display:block}' +
    '.pos .mov{font-size:3.2mm;font-weight:700;border:1px solid #000;padding:.6mm;margin-top:.6mm}.pos .cond{background:#FFF3B0;padding:.6mm;margin-top:.6mm}.pos .com{margin-top:.6mm}.pos .com.alerta{background:#C00;color:#fff;padding:.6mm;font-weight:700}' +
    '.dpo{width:40mm;display:flex;align-items:center;justify-content:center}.dpo img{height:23mm}' +
    '.fr.fres{border:1.4mm solid #C00}.fres .top{background:#C00;color:#fff}.fres .top .cel{border-color:#fff}.fres .top small{color:#fff}';
  function frenteHtml(e, i) {
    var sug = e.sug && e.sug[i - 1] ? cortoCelda(e.sug[i - 1]) : '';
    var dB = e.bloq ? Math.round((new Date(e.bloq) - new Date(hoy())) / 864e5) : null;
    var cel = function (cls, k, v) { return '<div class="cel ' + cls + '"><small>' + k + '</small><b>' + v + '</b></div>'; };
    return '<div class="fr' + (e.fres ? ' fres' : '') + '">' +
      '<div class="top">' + cel('w2', e.fres ? 'PLANILLA SKU FRESCURA' : 'FRENTE DE ESTIBA', esc(e.neg || '')) + cel('w2', e.fres ? 'EMITIDA' : 'INGRESO AL CD', esc(new Date(e.t).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }))) +
        cel('', 'PL. ORIGEN', esc(e.planta || '–')) + cel('', 'VERIFICÓ', esc(e.verif || '')) + cel('', 'RECIBIÓ', esc(e.recib || '')) + cel('', 'TR', esc(e.tr || '–')) + cel('w2', 'ESTIBA', esc(e.id)) + '</div>' +
      '<div class="r2">' + cel('prod', 'PRODUCTO', esc(e.d || '')) + cel('sku', 'SKU', esc(e.s)) + cel('alm', 'ALMACENAMIENTO', esc(e.cl || '–')) + '</div>' +
      '<div class="r3">' + cel('', 'VENCIMIENTO', esc(fLarga(e.v))) + cel('pre', 'PREBLOQUEO', e.prebloq ? esc(fLarga(e.prebloq)) : '(a definir)') +
        cel(dB != null && (dB < 0 || e.fres) ? 'bloqueado' : '', 'BLOQUEO', esc(e.bloq ? fLarga(e.bloq) : '–')) + cel('sem', 'SEMANA BLOQUEO', e.bloq ? semanaIso(e.bloq) : '–') + '</div>' +
      '<div class="r4"><div class="pal"><small>PALLET</small><b>' + i + '/' + e.n + '</b></div><div class="lat"><div class="qr" data-qr="' + i + '"></div>' + (LOGOS.lt ? '<img src="' + LOGOS.lt + '" alt="Logística Total">' : '') + '</div></div>' +
      '<div class="r5"><div class="datos">' + cel('', 'APILABILIDAD', esc(e.ap || '–') + (e.apProd && +e.apProd !== +e.ap ? ' <span style="font-size:2.3mm;font-weight:400">(prod. ' + esc(e.apProd) + ')</span>' : '')) + cel('', 'BUL x PALLET', esc(e.bp || '–')) + cel('', 'PISOS', esc(e.pi || '–')) +
        cel('', 'BUL x PISO', esc(e.bpiso || '–')) + cel('', 'PESO', e.kg ? esc(Number(e.kg).toLocaleString('es-AR')) + ' kg' : '–') + cel('', 'BULTOS ESTIBA', esc(e.b || '–')) + '</div>' +
        '<div class="pos"><small>' + (e.fres ? 'POSICIÓN' : 'POSICIÓN SUGERIDA') + '</small><span class="sug">' + esc(sug || 'a definir') + '</span>' + ([e.l ? 'Lote ' + esc(e.l) : '', e.chofer ? 'Chofer ' + esc(e.chofer) : ''].filter(Boolean).join(' · ')) +
        (e.reac && e.reac.length ? '<div class="mov">Reacomodar carril (FEFO): ' + esc(U.textoReac(layout.bloques, e.reac)) + '</div>' : e.mov && e.mov.length ? '<div class="mov">Antes de guardar, mover (FEFO): ' + esc(U.textoMov(layout.bloques, e.mov)) + '</div>' : '') + (e.cond ? '<div class="cond">' + esc(e.cond) + '</div>' : '') +
        (e.com ? '<div class="com' + (e.fres ? ' alerta' : '') + '">' + esc(e.com) + '</div>' : '') + '</div>' +
        '<div class="dpo">' + (LOGOS.dpo ? '<img src="' + LOGOS.dpo + '" alt="DPO">' : '') + '</div></div></div>';
  }
  function imprimirFrentes(e) {
    var cuerpo = '', qrs = [];
    for (var i = 1; i <= e.n; i++) qrs.push([String(i), qrTexto(e, i)]);
    if (+e.copias === 1) {
      for (var j = 1; j <= e.n; j += 2) cuerpo += '<div class="hoja">' + frenteHtml(e, j) + (j + 1 <= e.n ? '<div class="corte"></div>' + frenteHtml(e, j + 1) : '') + '</div>';
    } else for (var k = 1; k <= e.n; k++) cuerpo += '<div class="hoja">' + frenteHtml(e, k) + '<div class="corte"></div>' + frenteHtml(e, k) + '</div>';
    abrirImpresion('Frentes ' + e.s + ' ' + e.id, CSS_FRENTE, cuerpo, qrs);
  }
  // Cartel de posición: nombre del bloque, FILA y POS bien grandes (se leen desde el autoelevador), el QR abajo a
  // la izquierda y la clase ABC de la posición en un círculo negro. 4 por hoja A4, para imprimir en blanco y negro.
  function imprimirCarteles(grupos) {
    var cs = [], qrs = [];
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id]; if (grupos.indexOf(b.grupo) < 0) return;
      celdas(b).forEach(function (c) { cs.push({ k: c.k, b: b, c: c }); });
    });
    var css = '@page{size:A4 portrait;margin:8mm}*{box-sizing:border-box}body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#000}' +
      '.pg{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:4mm;height:280mm;page-break-after:always}.pg:last-child{page-break-after:auto}' +
      '.ct{border:.6mm solid #000;border-radius:4mm;display:flex;flex-direction:column;padding:5mm 6mm 5mm;overflow:hidden}' +
      '.ct h3{margin:0;text-align:center;font-size:6mm;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.num{display:grid;grid-template-columns:1fr auto 1fr;align-items:end;text-align:center;flex:1}' +
      '.num small{display:block;font-size:8mm;font-weight:700;margin-bottom:2mm}.num b{display:block;font-size:42mm;line-height:.95;font-weight:700;letter-spacing:-1mm}' +
      '.num .pto{font-size:8mm;font-weight:700;padding-bottom:14mm}' +
      '.pie{display:flex;align-items:center;justify-content:space-between;margin-top:4mm}.qrc svg{width:48mm;height:48mm;display:block}' +
      '.abc{display:flex;flex-direction:column;align-items:center;gap:1.5mm;margin-right:2mm}.abc i{width:30mm;height:30mm;border-radius:50%;background:#000;color:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact;font-style:normal;font-weight:700;font-size:20mm;display:flex;align-items:center;justify-content:center}.abc span{font-size:2.6mm}';
    var cuerpo = '';
    for (var i = 0; i < cs.length; i += 4) {
      cuerpo += '<div class="pg">' + cs.slice(i, i + 4).map(function (x, j) {
        var n = i + j, cat = abcDe(x.k);
        qrs.push([String(n), ['LTW1', 'P', x.b.id, x.c.f + '-' + x.c.c].join('|')]);
        return '<div class="ct"><h3>' + esc(x.b.nombre.replace(/^Zona /, '')) + '</h3>' +
          '<div class="num"><div><small>FILA</small><b>' + (x.c.f + 1) + '</b></div><div class="pto">·</div><div><small>POS</small><b>' + (x.c.c + 1) + '</b></div></div>' +
          '<div class="pie"><div class="qrc" data-qr="' + n + '"></div>' + (cat ? '<div class="abc"><i>' + cat + '</i><span>clase ABC</span></div>' : '') + '</div></div>';
      }).join('') + '</div>';
    }
    abrirImpresion('Carteles de posición', css, cuerpo, qrs);
  }

  // ---------- Frescura: pallets cerca del bloqueo (vencimiento − días de bloqueo del maestro) ----------
  var FRES = { bloq: '#FF5A5A', riesgo: '#F2B33D', ok: '#2ECC71' };
  function diasA(d) { return Math.round((new Date(d + 'T12:00:00') - new Date(hoy() + 'T12:00:00')) / 864e5); }
  // est: 'bloq' (ya pasó la fecha) · 'riesgo' (faltan ≤ umbral días) · 'ok' · 'sin' (sin vencimiento cargado)
  function fresDe(i) {
    if (!i || !i.s || !i.v) return { est: 'sin' };
    var bq = bloqueoDe(i.s, i.v), ref = bq || i.v, d = diasA(ref);
    return { est: d < 0 ? 'bloq' : d <= (+cfg.fres || 30) ? 'riesgo' : 'ok', d: d, ref: ref, porVto: !bq, bloq: bq };
  }
  function fresPos(k) {
    var p = pos[k], peor = { est: 'sin' }, orden = { sin: 0, ok: 1, riesgo: 2, bloq: 3 };
    (p && p.it || []).forEach(function (i) { if (!+i.p) return; var f = fresDe(i); if (orden[f.est] > orden[peor.est] || (f.est === peor.est && f.d < peor.d)) peor = f; });
    return peor;
  }
  function fresLista() {
    var r = [];
    Object.keys(pos).forEach(function (k) {
      if (!layout.bloques[k.split('|')[0]]) return;
      (pos[k].it || []).forEach(function (i, n) { if (!+i.p) return; var f = fresDe(i); if (f.est === 'bloq' || f.est === 'riesgo') r.push({ k: k, n: n, i: i, f: f }); });
    });
    return r.sort(function (a, b) { return a.f.d - b.f.d; });
  }
  function fresTxt(f) {
    var que = f.porVto ? 'vencimiento' : 'bloqueo';
    return f.est === 'bloq' ? (f.porVto ? 'VENCIDO' : 'BLOQUEADO') + ' desde el ' + fLarga(f.ref) + ' — NO DESPACHAR, separar y avisar'
      : f.d === 0 ? que.toUpperCase() + ' HOY — despachar primero' : 'FRESCURA: ' + que + ' en ' + f.d + ' días (' + fLarga(f.ref) + ') — PRIORIZAR DESPACHO';
  }
  function fresChip(f) { return '<span class="chip" style="background:' + (f.est === 'bloq' ? '#FFD9D9;color:#A61B1B' : '#FFF1D6;color:#7A4F00') + '">' + (f.est === 'bloq' ? (f.porVto ? 'vencido' : 'bloqueado') : f.d + ' días') + '</span>'; }
  var nFres = 0;
  // la planilla de frescura es el mismo frente, marcado en rojo; se registra como estiba ya ubicada en su posición
  function imprimirFrescura(sel) {
    if (!sel.length) return aviso('Elegí al menos un pallet.');
    var cuerpo = '', qrs = [], base = Date.now().toString(36).toUpperCase(), copias = +REC.copias || 2;
    sel.forEach(function (x, j) {
      var i = x.i, m = datoMaestro(i.s), b = layout.bloques[x.k.split('|')[0]], n = Math.max(1, Math.round(+i.p) || 1), id = 'F' + base + (nFres++).toString(36).toUpperCase();
      var e = { id: id, fres: 1, s: i.s, d: skus[i.s] ? skus[i.s].d : descSku(i.s), v: i.v, l: i.l || '', n: n, b: (m && m.bp ? m.bp * n : ''), t: Date.now(), dia: hoy(), u: yo ? yo.usuario : '',
        bloq: bloqueoDe(i.s, i.v), cl: claseProd(i.s, b) || '', neg: m ? m.neg : '', ap: m ? m.ap : '', bp: m ? m.bp : (skus[i.s] && +skus[i.s].bp) || '', pi: m ? m.pi : '', bpiso: m ? m.bpiso : '', kg: m ? m.kg : '',
        cond: maestro && maestro.cond ? maestro.cond[i.s] || '' : '', com: fresTxt(x.f), sug: [], planta: '', verif: '', recib: '' };
      for (var q = 0; q < n; q++) e.sug.push(x.k);
      var rec = Object.assign({}, e), ing = {}; rec.sug = e.sug.map(function (k) { return k.replace('|', '~'); });
      for (var p = 1; p <= n; p++) ing[p] = x.k.replace('|', '~');
      rec.ing = ing; rec.tipo = 'frescura';
      subir('put', 'deposito/estibas/' + id, rec);
      for (var a = 1; a <= n; a++) {
        var key = j + '-' + a; qrs.push([key, qrTexto(e, a)]);
        var f1 = frenteHtml(e, a).replace('data-qr="' + a + '"', 'data-qr="' + key + '"');
        cuerpo += '<div class="hoja">' + f1 + (copias === 2 ? '<div class="corte"></div>' + f1 : '') + '</div>';
      }
    });
    abrirImpresion('Planillas SKU frescura ' + hoy(), CSS_FRENTE, cuerpo, qrs);
  }
  function selFresDias(id) {
    return '<select id="' + id + '" class="inp" style="width:auto;display:inline-block;padding:0 4px;height:24px">' + [7, 15, 30, 45, 60, 90].map(function (n) { return '<option' + (n == (+cfg.fres || 30) ? ' selected' : '') + '>' + n + '</option>'; }).join('') + '</select>';
  }
  function fresLeyenda() {
    return '<span><i style="border-color:' + FRES.bloq + ';background:' + FRES.bloq + '"></i>Bloqueado / vencido</span><span><i style="border-color:' + FRES.riesgo + ';background:' + FRES.riesgo + '"></i>Bloqueo en ≤ ' + selFresDias('ley-fres') + ' días</span>' +
      '<span><i style="border-color:' + FRES.ok + ';background:' + FRES.ok + '"></i>OK</span><span><i style="border-color:' + C.vacia + '"></i>Vacía o sin vencimiento</span>' +
      (!maestro ? '<span class="sub" style="color:#FFB35C">Sin maestro de estibas: se usa el vencimiento</span>' : '');
  }
  function vistaFrescura() {
    var el = document.getElementById('v-frescura'), l = fresLista(), sinV = 0;
    Object.keys(pos).forEach(function (k) { (pos[k].it || []).forEach(function (i) { if (+i.p && i.s && !i.v) sinV += +i.p; }); });
    el.innerHTML = '<div><div class="caja-b"><h2>Generar planilla SKU frescura</h2>' +
      '<p class="nota">Pallets del ' + esc(fdia(DIA)) + ' que ya pasaron su fecha de bloqueo o la alcanzan en los próximos ' + selFresDias('f-dias') + ' días. Bloqueo = vencimiento − días de bloqueo del maestro de estibas (sin maestro, se usa el vencimiento).' +
      (sinV ? ' <b>' + sinV + ' pallets no tienen vencimiento cargado</b> y no entran.' : '') + '</p>' +
      '<p class="nota">La planilla es el mismo frente de estiba, con borde rojo y el aviso de frescura en el comentario. Su QR sirve igual en el celular (muestra la posición y permite moverlo).</p>' +
      '<div class="herr"><button type="button" class="btn prim" id="f-imp">Imprimir planillas seleccionadas</button><button type="button" class="btn sec chico" id="f-todas">Marcar todas</button><button type="button" class="btn sec chico" id="f-ninguna">Ninguna</button>' +
      '<button type="button" class="btn sec chico" id="f-mapa">Ver en el mapa</button><span class="sub">' + l.length + ' renglones · ' + l.filter(function (x) { return x.f.est === 'bloq'; }).length + ' bloqueados</span></div>' +
      '<div class="tabla-caja"><table><thead><tr><th></th><th>Posición</th><th>SKU</th><th>Descripción</th><th class="n">Pallets</th><th>Vence</th><th>Bloqueo</th><th>Estado</th><th></th></tr></thead><tbody>' +
      (l.length ? l.map(function (x, n) {
        return '<tr><td><input type="checkbox" data-fi="' + n + '"' + (x.f.est === 'bloq' || x.f.d <= 15 ? ' checked' : '') + '></td><td>' + esc(nombreCelda(x.k)) + '</td><td><b>' + esc(x.i.s) + '</b></td><td>' + esc(skus[x.i.s] ? skus[x.i.s].d : '') + '</td><td class="n">' + (+x.i.p) + '</td>' +
          '<td>' + esc(fLarga(x.i.v)) + '</td><td>' + esc(x.f.bloq ? fLarga(x.f.bloq) : '–') + '</td><td>' + fresChip(x.f) + '</td><td><button type="button" class="btn sec chico" data-fver="' + esc(x.k) + '">Mapa</button></td></tr>';
      }).join('') : '<tr><td colspan="9" class="sub">No hay pallets con problema de frescura con ese margen.</td></tr>') + '</tbody></table></div></div></div>';
    document.getElementById('f-dias').onchange = function (e) { cfg.fres = +e.target.value; guardar('ldDepCfg', cfg); vistaFrescura(); };
    var cbs = function () { return [].slice.call(el.querySelectorAll('[data-fi]')); };
    document.getElementById('f-todas').onclick = function () { cbs().forEach(function (c) { c.checked = true; }); };
    document.getElementById('f-ninguna').onclick = function () { cbs().forEach(function (c) { c.checked = false; }); };
    document.getElementById('f-imp').onclick = function () { imprimirFrescura(cbs().filter(function (c) { return c.checked; }).map(function (c) { return l[+c.dataset.fi]; })); };
    var verMapa = function (k) { cfg.color = 'fres'; guardar('ldDepCfg', cfg); marcar('.capas [data-c]', 'c', cfg.color); location.hash = 'mapa'; irVista('mapa'); dibujarLeyenda(); if (k) irA(k); };
    document.getElementById('f-mapa').onclick = function () { verMapa(null); };
    el.querySelectorAll('[data-fver]').forEach(function (b) { b.onclick = function () { verMapa(b.dataset.fver); }; });
  }

  // ---------- maestro de estibas cargado a mano (para dejar de usar el Excel) ----------
  var CAMPOS_M = [['neg', 'Negocio', 0], ['bp', 'Bultos por pallet', 1], ['ap', 'Apilabilidad', 2], ['pi', 'Pisos', 3], ['bpiso', 'Bultos por piso', 4], ['kg', 'Peso del pallet (kg)', 5], ['vu', 'Vida útil (días)', 6], ['bd', 'Días de bloqueo', 7]];
  var mEdit = '';
  function faltanMaestro() {
    var en = {}, r = [];
    Object.keys(pos).forEach(function (k) { (pos[k].it || []).forEach(function (i) { if (i.s && +i.p) en[i.s] = (en[i.s] || 0) + (+i.p); }); });
    var tiene = function (c) { return maestro && maestro.sku && maestro.sku[c]; };
    Object.keys(en).forEach(function (c) { if (!tiene(c)) r.push({ c: c, why: en[c] + ' pallets en el depósito', o: 0 }); });
    if (abcProd && abcProd.articulos) Object.keys(abcProd.articulos).forEach(function (c) {
      if (tiene(c) || en[c] || (skus[c] && skus[c].a)) return; var a = abcProd.articulos[c];
      r.push({ c: c, why: 'con venta · clase estibas ' + (a.e || 'C') + ', picking ' + (a.p || 'C'), o: { A: 1, B: 2, C: 3 }[a.e || 'C'] || 3 });
    });
    return r.sort(function (a, b) { return a.o - b.o || (+a.c) - (+b.c); });
  }
  function cardMaestro() {
    var m = mEdit ? datoMaestro(mEdit) : null, fl = faltanMaestro(), ed = puede('skus');
    var val = function (k) { if (m && m[k] != null && m[k] !== '') return m[k]; return k === 'bp' && skus[mEdit] && skus[mEdit].bp ? skus[mEdit].bp : ''; };
    return '<div class="caja-b"><h2>Completar o corregir el maestro de estibas</h2>' +
      '<p class="nota">Lo que se carga acá queda en el maestro para todos (web y celular), igual que si viniera del Excel. Ojo: si se vuelve a subir el Excel, lo reemplaza entero.</p>' +
      '<div class="rec-form"><label class="campo">SKU<input class="inp" id="m-cod" list="dl-skus" value="' + esc(mEdit) + '" placeholder="Código"></label>' +
      (mEdit ? CAMPOS_M.map(function (c) { return '<label class="campo">' + c[1] + '<input class="inp" id="m-' + c[0] + '"' + (c[0] === 'neg' ? '' : ' type="number" min="0" step="any"') + ' value="' + esc(val(c[0])) + '"' + (ed ? '' : ' disabled') + '></label>'; }).join('') +
        '<label class="campo" style="grid-column:1/-1">Condición específica (opcional)<input class="inp" id="m-cond" value="' + esc(maestro && maestro.cond && maestro.cond[mEdit] || '') + '"' + (ed ? '' : ' disabled') + '></label>' : '') + '</div>' +
      (mEdit ? '<p class="nota"><b>' + esc(mEdit) + '</b> · ' + esc(descSku(mEdit)) + (m ? ' · ya está en el maestro (podés corregirlo)' : ' · <b style="color:#B7791F">no está en el maestro</b>') + '</p>' +
        (ed ? '<div class="fila-btn"><button type="button" class="btn prim" id="m-guardar">Guardar en el maestro</button><button type="button" class="btn sec" id="m-cancelar">Cancelar</button></div>' : '') : '') +
      '<h3 style="margin-top:14px">Faltan en el maestro (' + fl.length + ')</h3><p class="nota">Primero los que hoy tienen pallets en el depósito, después los que tienen venta según el ABC (A, B y C). Tocá uno para cargarlo.</p>' +
      '<div class="tabla-caja" style="max-height:300px"><table><tbody>' + (fl.length ? fl.slice(0, 300).map(function (x) {
        return '<tr><td><button type="button" class="btn sec chico" data-medit="' + esc(x.c) + '">' + esc(x.c) + '</button></td><td>' + esc(skus[x.c] ? skus[x.c].d : '') + '</td><td class="sub">' + esc(x.why) + '</td></tr>';
      }).join('') : '<tr><td class="sub">No falta ninguno.</td></tr>') + '</tbody></table></div>' +
      '<div class="fila-btn"><button type="button" class="btn sec chico" id="m-csv">Descargar el maestro (CSV para Excel)</button></div></div>';
  }
  function enlazarMaestro() {
    var cod = document.getElementById('m-cod'); if (!cod) return;
    cod.onchange = function () { mEdit = cod.value.trim().split(' ')[0]; vistaSkus(); };
    document.querySelectorAll('[data-medit]').forEach(function (b) { b.onclick = function () { mEdit = b.dataset.medit; vistaSkus(); var c = document.getElementById('m-cod'); if (c) c.scrollIntoView({ block: 'center' }); var n = document.getElementById('m-neg'); if (n) n.focus(); }; });
    var pi = document.getElementById('m-pi'), bpi = document.getElementById('m-bpiso'), bp = document.getElementById('m-bp');
    if (pi && bpi && bp) pi.oninput = bpi.oninput = function () { if (+pi.value && +bpi.value) bp.value = +pi.value * +bpi.value; };
    var c0 = document.getElementById('m-cancelar'); if (c0) c0.onclick = function () { mEdit = ''; vistaSkus(); };
    var g = document.getElementById('m-guardar');
    if (g) g.onclick = function () {
      var arr = CAMPOS_M.map(function (c) { var v = document.getElementById('m-' + c[0]).value.trim(); return c[0] === 'neg' ? v.toUpperCase() : v === '' ? null : num(v, null); });
      if (!arr[1]) return aviso('Falta bultos por pallet.');
      var nuevo = !maestro; if (nuevo) maestro = { sku: {}, cond: {}, cargado: new Date().toISOString(), archivo: 'carga manual' };
      maestro.sku = maestro.sku || {}; maestro.cond = maestro.cond || {};
      maestro.sku[mEdit] = arr;
      var cond = document.getElementById('m-cond').value.trim();
      if (cond) maestro.cond[mEdit] = cond; else delete maestro.cond[mEdit];
      guardar('ldDepMaestro', maestro);
      if (nuevo) subir('put', 'deposito/maestro', maestro);
      else { subir('put', 'deposito/maestro/sku/' + mEdit, arr); subir('put', 'deposito/maestro/cond/' + mEdit, cond || null); }
      aviso(!fb || !fb.sesion() ? 'Sin sesión: quedó solo en este navegador.' : mEdit + ' guardado en el maestro de estibas.');
      mEdit = ''; vistaSkus();
    };
    document.getElementById('m-csv').onclick = function () {
      var filas = [['Código', 'Descripción'].concat(CAMPOS_M.map(function (c) { return c[1]; }), ['Condición específica'])];
      Object.keys(maestro && maestro.sku || {}).sort(function (a, b) { return a - b; }).forEach(function (c) { filas.push([c, skus[c] ? skus[c].d : ''].concat(maestro.sku[c].map(function (v) { return v == null ? '' : v; }), [maestro.cond && maestro.cond[c] || ''])); });
      var csv = '\ufeff' + filas.map(function (f) { return f.map(function (v) { v = String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(';'); }).join('\n');
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'lotowarehouse-maestro-estibas-' + hoy() + '.csv';
      document.body.appendChild(a); a.click(); a.remove();
    };
  }

  // ---------- Indicadores DPO 1.1 (adherencia ABC) y 1.2 (capacidad, m² y m³) ----------
  var KPI_DEF = { m2Total: 0, m2NoAlm: 0, hLibre: 8, hPallet: 1.4, metaAdh: 90 };
  function kpiPar() { return Object.assign({}, KPI_DEF, layout.kpi || {}); }
  // superficie que ocupan los bloques (si no se cargó la superficie cubierta del depósito, se estima con el rectángulo que los contiene)
  function areaBloques() {
    var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    Object.keys(layout.bloques).forEach(function (id) { var b = layout.bloques[id]; x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + U.ancho(b)); y1 = Math.max(y1, b.y + U.alto(b)); });
    return x1 > x0 ? (x1 - x0) * (y1 - y0) : 0;
  }
  function kpis() {
    var P = kpiPar(), ad = adherencia(), r = { m2Alm: 0, m2Oc: 0, m3Alm: 0, m3Oc: 0, cap: 0, pal: 0, porTipo: {} };
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id], t = r.porTipo[b.tipo] || (r.porTipo[b.tipo] = { m2: 0, m2Oc: 0, m3: 0, m3Oc: 0, cap: 0, pal: 0 });
      celdas(b).forEach(function (c) {
        var a = b.cw * b.ch, cap = capDe(b, c.k), pal = palDe(c.k), prof = b.prof || 1;
        var hMax = Math.min(apilDe(b, c.k) * P.hPallet, P.hLibre), hOc = Math.min(Math.ceil(pal / prof) * P.hPallet, P.hLibre);
        r.m2Alm += a; r.m3Alm += a * hMax; r.cap += cap; r.pal += pal; t.m2 += a; t.m3 += a * hMax; t.cap += cap; t.pal += pal;
        if (pal > 0) { r.m2Oc += a; r.m3Oc += a * hOc; t.m2Oc += a; t.m3Oc += a * hOc; }
      });
    });
    var est = !(+P.m2Total > 0), m2Tot = est ? areaBloques() : +P.m2Total, m2Util = Math.max(1, m2Tot - (+P.m2NoAlm || 0)), m3Tot = m2Util * P.hLibre;
    var adh = function (o) { return o && o.n ? pct(o.ok, o.n) : null; };
    return {
      P: P, estimado: est, m2Tot: m2Tot, m2Util: m2Util, m3Tot: m3Tot, r: r,
      adhGen: adh(ad.tot), adhDep: adh(ad.tipo['Pallets en piso']), adhCan: adh(ad.tipo['Canchas de picking']), ad: ad,
      occ: pct(r.pal, r.cap),
      m2Alm: pct(r.m2Alm, m2Util),        // cuánto del depósito está asignado a almacenar (R1.2.3)
      m2Oc: pct(r.m2Oc, r.m2Alm),         // de lo asignado, cuánto tiene pallets hoy
      m3Dens: pct(r.m3Oc, m3Tot),         // densidad: m³ ocupados / m³ del depósito (R1.2.2)
      m3Dis: pct(r.m3Alm, m3Tot),         // densidad de diseño (capacidad cúbica / m³ del depósito)
      m3Oc: pct(r.m3Oc, r.m3Alm)          // de la capacidad cúbica, cuánto se usa
    };
  }
  // carta de control de ocupación (Handbook Almacén 1.2)
  function reglaOcup(p) {
    return p > 100 ? ['Sobreocupación', '#C0392B', 'Avisar a tráfico y pedir bajar el DT de producto con +4 días de venta.']
      : p >= 95 ? ['Sobreocupación moderada', '#E67E22', 'Avisar a tráfico y pedir bajar el DT de producto con +6 días de venta.']
        : p >= 85 ? ['Ocupación OK', '#2E9E44', 'Operar normal y abastecer según forecast y venta del día.']
          : p >= 80 ? ['Subocupación moderada', '#E6A700', 'Avisar a tráfico y pedir subir stock de producto A.']
            : ['Subocupación', '#B7791F', 'Avisar a tráfico y pedir subir stock de producto A y B.'];
  }
  function chispa(campo, color, max) {
    var dias = Object.keys(resumenes).filter(function (d) { return resumenes[d][campo] != null; }).sort().slice(-30);
    if (dias.length < 2) return '<div class="chispa vacia">El histórico se arma con un dato por día.</div>';
    var W = 220, H = 44, vs = dias.map(function (d) { return +resumenes[d][campo]; }), top = max || Math.max.apply(null, vs.concat([1]));
    var pts = vs.map(function (v, i) { return (i * (W - 6) / (vs.length - 1) + 3).toFixed(1) + ',' + (H - 4 - (H - 8) * Math.min(v, top) / top).toFixed(1); });
    return '<svg class="chispa" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="Últimos ' + dias.length + ' días"><polyline fill="none" stroke="' + color + '" stroke-width="2" points="' + pts.join(' ') + '"/><title>' + dias.map(function (d, i) { return fdia(d) + ': ' + vs[i] + '%'; }).join('\n') + '</title></svg>';
  }
  function semanaDe(d) { var x = new Date(d + 'T12:00:00'), w = (x.getDay() + 6) % 7; x.setDate(x.getDate() - w); return x.toISOString().slice(0, 10); }
  var pedidosHoy = null;
  function vistaIndicadores() {
    var el = document.getElementById('v-kpi'), k = kpis(), P = k.P, ro = reglaOcup(k.occ);
    var f1 = function (v) { return v == null ? '–' : v.toLocaleString('es-AR') + '%'; };
    var fm = function (v) { return Math.round(v).toLocaleString('es-AR'); };
    var colAdh = function (v) { return v == null ? '#98A2B3' : v >= P.metaAdh ? '#2E9E44' : v >= P.metaAdh - 10 ? '#E6A700' : '#C0392B'; };
    var tarjeta = function (tit, v, color, sub, campo, max) { return '<div class="kpi-t"><span class="kpi-n">' + tit + '</span><b style="color:' + color + '">' + f1(v) + '</b><span class="sub">' + sub + '</span>' + chispa(campo, color, max) + '</div>'; };
    // semanas (R1.1.5 pide medir la adherencia al menos una vez por semana)
    var sem = {}; Object.keys(resumenes).sort().forEach(function (d) { var s = semanaDe(d), o = sem[s] || (sem[s] = { n: 0 }); o.n++; ['adh', 'adhDep', 'adhCan', 'occ', 'm2Oc', 'm3Dens'].forEach(function (c) { if (resumenes[d][c] != null) { o[c] = (o[c] || 0) + +resumenes[d][c]; o['n' + c] = (o['n' + c] || 0) + 1; } }); });
    var semanas = Object.keys(sem).sort().slice(-12).reverse();
    el.innerHTML = '<div>' +
      '<div class="caja-b"><h2>1.1 · Adherencia a la curva ABC</h2><p class="nota">% de posiciones con producto donde la clase del producto (ABC vigente' + (abcProd ? ' ' + esc(abcProd.mes) : '') + ') coincide con la categoría de la posición. Meta: ' + P.metaAdh + '%. Se mide todos los días y se revisa por semana.</p>' +
      '<div class="kpi-g">' +
      tarjeta('General', k.adhGen, colAdh(k.adhGen), k.ad.tot.ok + ' de ' + k.ad.tot.n + ' posiciones en su zona', 'adh', 100) +
      tarjeta('Depósito (almacenamiento)', k.adhDep, colAdh(k.adhDep), (k.ad.tipo['Pallets en piso'] ? k.ad.tipo['Pallets en piso'].ok + ' de ' + k.ad.tipo['Pallets en piso'].n : '0') + ' posiciones · ABC por pallets', 'adhDep', 100) +
      tarjeta('Canchas de picking', k.adhCan, colAdh(k.adhCan), (k.ad.tipo['Canchas de picking'] ? k.ad.tipo['Canchas de picking'].ok + ' de ' + k.ad.tipo['Canchas de picking'].n : '0') + ' frentes · ABC por bultos', 'adhCan', 100) +
      '</div><p class="nota">Detalle por cancha y zona, y la lista de productos fuera de su zona con el lugar sugerido: pestaña <a href="#abc">ABC</a>.</p></div>' +
      '<div class="caja-b"><h2>1.2 · Gestión de la capacidad</h2><div class="kpi-g">' +
      '<div class="kpi-t"><span class="kpi-n">Utilización de la capacidad</span><b style="color:' + ro[1] + '">' + f1(k.occ) + '</b><span class="sub">' + k.r.pal + ' de ' + k.r.cap + ' pallets</span><span class="regla" style="border-color:' + ro[1] + '"><b>' + ro[0] + ':</b> ' + ro[2] + '</span>' + chispa('occ', ro[1], 110) + '</div>' +
      '<div class="kpi-t"><span class="kpi-n">Utilización de m²</span><b style="color:#1F6FB2">' + f1(k.m2Oc) + '</b><span class="sub">' + fm(k.r.m2Oc) + ' de ' + fm(k.r.m2Alm) + ' m² de posiciones con pallets.<br>Las posiciones ocupan el ' + f1(k.m2Alm) + ' de los ' + fm(k.m2Util) + ' m² útiles' + (k.estimado ? ' (estimado)' : '') + '.</span>' + chispa('m2Oc', '#1F6FB2', 100) + '</div>' +
      '<div class="kpi-t"><span class="kpi-n">Utilización de m³ (densidad)</span><b style="color:#7A4CC2">' + f1(k.m3Dens) + '</b><span class="sub">' + fm(k.r.m3Oc) + ' m³ con producto sobre ' + fm(k.m3Tot) + ' m³ del depósito (' + fm(k.m2Util) + ' m² × ' + P.hLibre + ' m).<br>Densidad de diseño: ' + f1(k.m3Dis) + ' · se usa el ' + f1(k.m3Oc) + ' de la capacidad cúbica.</span>' + chispa('m3Dens', '#7A4CC2', 40) + '</div>' +
      '</div><p class="nota">Referencia del Handbook: la densidad cúbica promedio de la industria es 22-27%; con almacenamiento en piso se espera alrededor del 15%. Carta de control de ocupación: &gt;100% sobreocupación · 95-100% moderada · 85-95% OK · 80-85% subocupación moderada · &lt;80% subocupación.</p>' +
      '<div class="kpi-tabla"><table><thead><tr><th>Área</th><th class="n">Pallets</th><th class="n">Capacidad</th><th class="n">Ocupación</th><th class="n">m² posiciones</th><th class="n">m² usados</th><th class="n">m³ capacidad</th><th class="n">m³ usados</th></tr></thead><tbody>' +
      [['piso', 'Pallets en piso / alero'], ['rack', 'Racks'], ['cancha', 'Canchas de picking']].filter(function (x) { return k.r.porTipo[x[0]]; }).map(function (x) {
        var t = k.r.porTipo[x[0]]; return '<tr><td>' + x[1] + '</td><td class="n">' + t.pal + '</td><td class="n">' + t.cap + '</td><td class="n">' + f1(pct(t.pal, t.cap)) + '</td><td class="n">' + fm(t.m2) + '</td><td class="n">' + fm(t.m2Oc) + '</td><td class="n">' + fm(t.m3) + '</td><td class="n">' + fm(t.m3Oc) + '</td></tr>';
      }).join('') + '</tbody></table></div></div>' +
      '<div class="caja-b"><h2>Datos del depósito para m² y m³</h2><p class="nota">' + (k.estimado ? '<b style="color:#B7791F">Falta la superficie cubierta real:</b> mientras tanto se usa el rectángulo que contiene todos los bloques (' + fm(k.m2Tot) + ' m²). ' : '') + 'Se guardan con el layout (valen para todos).</p>' +
      '<div class="rec-form">' +
      '<label class="campo">Superficie cubierta del depósito (m²)<input class="inp" id="k-m2Total" type="number" min="0" step="any" value="' + (+P.m2Total || '') + '" placeholder="' + fm(areaBloques()) + ' (estimado)"></label>' +
      '<label class="campo">m² que no son de almacenamiento (oficinas, baños, cargadores)<input class="inp" id="k-m2NoAlm" type="number" min="0" step="any" value="' + (+P.m2NoAlm || 0) + '"></label>' +
      '<label class="campo">Altura libre de techo (m)<input class="inp" id="k-hLibre" type="number" min="1" step="0.1" value="' + P.hLibre + '"></label>' +
      '<label class="campo">Altura de un pallet armado (m)<input class="inp" id="k-hPallet" type="number" min="0.5" step="0.05" value="' + P.hPallet + '"></label>' +
      '<label class="campo">Meta de adherencia ABC (%)<input class="inp" id="k-metaAdh" type="number" min="50" max="100" value="' + P.metaAdh + '"></label></div>' +
      (puede('layout') ? '' : '<p class="nota">Solo el supervisor puede cambiar estos datos.</p>') + '</div>' +
      '<div class="caja-b"><h2>Reposición de canchas (4.2)</h2><div id="k-ped"><p class="nota">Buscando los pedidos de hoy…</p></div></div>' +
      '<div class="caja-b"><h2>Por semana</h2><div class="tabla-caja"><table><thead><tr><th>Semana del</th><th class="n">Días</th><th class="n">Adh. general</th><th class="n">Adh. depósito</th><th class="n">Adh. canchas</th><th class="n">Ocupación</th><th class="n">m²</th><th class="n">m³</th></tr></thead><tbody>' +
      (semanas.length ? semanas.map(function (s) { var o = sem[s], av = function (c) { return o['n' + c] ? f1(Math.round(o[c] / o['n' + c] * 10) / 10) : '–'; }; return '<tr><td>' + fdia(s) + '</td><td class="n">' + o.n + '</td><td class="n">' + av('adh') + '</td><td class="n">' + av('adhDep') + '</td><td class="n">' + av('adhCan') + '</td><td class="n">' + av('occ') + '</td><td class="n">' + av('m2Oc') + '</td><td class="n">' + av('m3Dens') + '</td></tr>'; }).join('') : '<tr><td colspan="8" class="sub">Sin datos todavía.</td></tr>') +
      '</tbody></table></div><div class="fila-btn"><button type="button" class="btn sec chico" id="k-csv">Descargar histórico (CSV)</button></div></div></div>';
    ['m2Total', 'm2NoAlm', 'hLibre', 'hPallet', 'metaAdh'].forEach(function (c) {
      var inp = document.getElementById('k-' + c); if (!puede('layout')) { inp.disabled = true; return; }
      inp.onchange = function () { layout.kpi = Object.assign({}, layout.kpi || {}); layout.kpi[c] = inp.value === '' ? 0 : num(inp.value, KPI_DEF[c]); guardarLayout(); guardarDia(); setTimeout(vistaIndicadores, 0); };
    });
    document.getElementById('k-csv').onclick = function () {
      var cs = ['adh', 'adhDep', 'adhCan', 'occ', 'm2Oc', 'm3Dens', 'pal', 'cap'], filas = [['Día', 'Adherencia general %', 'Adherencia depósito %', 'Adherencia canchas %', 'Ocupación %', 'm² usados %', 'Densidad m³ %', 'Pallets', 'Capacidad']];
      Object.keys(resumenes).sort().forEach(function (d) { filas.push([d].concat(cs.map(function (c) { var v = resumenes[d][c]; return v == null ? '' : String(v).replace('.', ','); }))); });
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + filas.map(function (f) { return f.join(';'); }).join('\n')], { type: 'text/csv;charset=utf-8' }));
      a.download = 'lotowarehouse-indicadores-' + hoy() + '.csv'; document.body.appendChild(a); a.click(); a.remove();
    };
    pintarPedidos();
  }
  function pintarPedidos() {
    var caja = document.getElementById('k-ped'); if (!caja) return;
    var mostrar = function (v) {
      var l = Object.keys(v || {}).map(function (id) { return v[id]; }), hechos = l.filter(function (p) { return p.est === 'hecho'; });
      var prom = hechos.length ? Math.round(hechos.reduce(function (t, p) { return t + (p.th - p.t); }, 0) / hechos.length / 60000) : null;
      var porHora = {}; l.forEach(function (p) { var h = new Date(p.t).getHours(); porHora[h] = (porHora[h] || 0) + 1; });
      caja.innerHTML = '<div class="cifras"><div class="cifra"><b>' + l.length + '</b><span>pedidos de reposición hoy</span></div><div class="cifra"><b>' + hechos.length + '</b><span>cumplidos</span></div>' +
        '<div class="cifra"><b>' + l.filter(function (p) { return p.est === 'pend' || p.est === 'curso'; }).length + '</b><span>pendientes</span></div><div class="cifra"><b>' + (prom == null ? '–' : prom + ' min') + '</b><span>tiempo medio de atención</span></div></div>' +
        '<p class="nota">Cada pedido lo hace el pickero desde el celular y lo cumple el autoelevador escaneando el pallet. Sirve como PI de reabastecimiento durante el picking (R4.2.3). Por hora: ' + (Object.keys(porHora).length ? Object.keys(porHora).sort(function (a, b) { return a - b; }).map(function (h) { return h + ' h: ' + porHora[h]; }).join(' · ') : 'sin pedidos') + '.</p>';
    };
    if (!fb || !fb.sesion()) { mostrar(pedidosHoy); return; }
    fb.get('deposito/pedidos/' + hoy()).then(function (v) { pedidosHoy = v || {}; mostrar(pedidosHoy); }).catch(function () { mostrar(null); });
  }

  // ---------- pestaña Información: manual de uso y reglas de decisión ----------
  function vistaInfo() {
    var el = document.getElementById('v-info'), cortes = '85% / 95%';
    var sec = function (t, h) { return '<div class="caja-b info"><h2>' + t + '</h2>' + h + '</div>'; };
    el.innerHTML = '<div class="info-grid">' +
      sec('Qué es LoToWarehouse', '<p>Es el mapa vivo del depósito del CD Neuquén (DPO, pilar Almacén, 1.1 Optimización de layout). Tiene dos partes que comparten los mismos datos:</p>' +
        '<ul><li><b>Esta web</b>: la usa la PC del depósito y la supervisión. Sirve para ver el mapa, el ABC y la ocupación, imprimir frentes de estiba y planillas de frescura, y editar el layout.</li>' +
        '<li><b>La app del celular</b> (<a href="movil/" target="_blank">movil/</a>): la usan los operarios en el piso. Sirve para escanear QR, ingresar, mover, abastecer canchas y hacer inventario.</li></ul>' +
        '<p>Todo se guarda en Firebase por día. Cada día arranca con lo que quedó el día anterior. Arriba a la derecha se ve si los cambios ya se enviaron.</p>') +
      sec('Las pestañas', '<dl class="info-dl">' +
        '<dt>Información</dt><dd>Este manual.</dd>' +
        '<dt>Indicadores</dt><dd>Los KPI del DPO 1.1 y 1.2: adherencia al ABC (general, depósito y canchas), utilización de la capacidad con su carta de control, utilización de m² y de m³ (densidad), reposiciones de canchas y el resumen por semana.</dd>' +
        '<dt>Mapa</dt><dd>El croquis con todas las posiciones. Arriba hay tres modos: <b>Posiciones</b> (tocás una posición y cargás SKU, pallets, vencimiento y categoría), <b>Editar layout</b> (bloques, filas, posiciones, apilabilidad, de qué lado está la fila 1 y rotar la grilla) y <b>Alinear grillas</b> (encaja el croquis sobre el satélite).<br>' +
        'Los botones de color pintan el mapa: <b>Ocupación</b> (lleno, parcial o vacío), <b>ABC</b> (categoría de cada posición), <b>Adherencia ABC</b> (verde = el producto está en su zona; rojo = hay que acercarlo; ámbar = hay que alejarlo), <b>Plan sugerido</b> (qué debería ir en cada lugar), <b>Frescura</b> (rojo = bloqueado o vencido; ámbar = cerca del bloqueo) y <b>Por SKU</b>.<br>La línea celeste punteada de cada bloque marca la fila 1, la que da a la calle del autoelevador.</dd>' +
        '<dt>Ocupación</dt><dd>Pallets contra capacidad por zona y por SKU.</dd>' +
        '<dt>ABC</dt><dd>Adherencia al ABC (R1.1.5): total, por cancha y por zona, con un gráfico por día. Lista los productos fuera de su zona con el lugar sugerido. Se puede descargar el CSV y el plan sugerido.</dd>' +
        '<dt>Recepción</dt><dd>Se carga el ingreso (SKU, vencimiento, pallets, lote, planta, TR, chofer, verificó, recibió y comentario) y se imprimen los frentes de estiba con QR, uno por pallet. Muestra el bloqueo, la clase ABC, la posición sugerida y los pallets que hay que mover antes por FEFO. También imprime los carteles QR de cada posición.</dd>' +
        '<dt>Frescura</dt><dd>Lista los pallets bloqueados o cerca del bloqueo e imprime la <b>planilla SKU frescura</b>: el mismo frente, en rojo, con el aviso en el comentario.</dd>' +
        '<dt>SKUs</dt><dd>El maestro de artículos y el <b>maestro de estibas</b> (bultos por pallet, apilabilidad, pisos, peso, vida útil, días de bloqueo y condición específica). Se carga y se corrige desde acá; ya no hace falta el Excel.</dd>' +
        '<dt>Usuarios</dt><dd>Solo la ve el supervisor. Define quién entra y con qué rol.</dd></dl>') +
      sec('El celular, paso a paso', '<ol>' +
        '<li><b>Llega el camión.</b> En la PC (Recepción) o en el celular (Ingreso) se cargan los datos y se imprimen los frentes con QR. <b>Eso todavía no suma stock</b>: la estiba queda en "Pendientes de ubicar".</li>' +
        '<li><b>Se guarda cada pallet.</b> Con "Escanear QR" se escanea el frente, después "Guardar" y se escanea el cartel de la posición (o se toca en el plano). Recién ahí el pallet cuenta en el sistema, con su vencimiento y su lote.</li>' +
        '<li><b>Escanear QR es la puerta de entrada.</b> Al escanear un frente de estiba, el celular pregunta qué hacer con ese pallet: guardarlo (con la posición sugerida), moverlo a otra posición (rotar o reubicar), llevarlo a una cancha o cumplir un pedido de reposición de ese SKU. Al escanear el cartel de una posición se puede ingresar, mover, contar o, si es una cancha, pedir reposición.</li>' +
        '<li><b>Reposición de canchas.</b> El <b>pickero</b> escanea el cartel del frente que se está quedando sin producto y elige el SKU. El pedido le llega al <b>autoelevador</b> en "Tareas autoelevador" (el celular vibra) con la tarea armada: "sacá de tal posición el pallet que vence primero y llevalo a tal frente". <b>El autoelevador no escanea nada</b>: toca "Lo llevo" y, al dejarlo, "Listo, lo dejé". Después el pickero toca "Confirmar llegada" y sigue siempre el mismo orden: <b>paso 1</b>, el cartel QR del frente; <b>paso 2</b>, el QR del pallet que llegó (si es stock viejo sin frente con QR, confirma mirando la etiqueta). Recién ahí el stock pasa a la cancha y se libera la posición de donde salió. El sistema elige siempre un pallet que se saca sin mover nada (el de arriba de la primera posición ocupada del carril), el que vence primero entre esos.</li>' +
        '<li><b>Ingresos de planta.</b> Cuando el verificador da de alta la estiba (Recepción en la web o Ingreso en el celular), al autoelevador le aparece en "Tareas autoelevador" dónde guardar cada pallet nuevo, del fondo hacia la calle. Si para cumplir FEFO hay que reacomodar un carril, aparece como una sola tarea con los pasos en orden (sacar a la calle, guardar lo nuevo al fondo, volver a poner lo viejo adelante). Va tocando "Hecho" en cada paso o "Hacer todo"; cada OK mueve el stock. Si una posición no le sirve, toca "Otra posición".</li>' +
        '<li><b>Otras herramientas</b> (abajo en el inicio): vencimientos (FEFO), inventario rotativo y mover a mano.</li>' +
        '<li>Si un frente no se lee, se puede escribir el código. Los frentes que faltan se reimprimen desde Pendientes de ubicar.</li></ol>') +
      sec('Indicadores DPO 1.1 y 1.2: qué se mide y cómo', '<p>La idea es medir, con los mismos datos que se cargan día a día, lo que pide el Handbook del pilar Almacén: que el layout respete la curva ABC (1.1) y que la capacidad se use bien (1.2). Cada día queda guardado un valor y en la pestaña Indicadores se ve el resumen semanal que pide la auditoría.</p>' +
        '<dl class="info-dl"><dt>Adherencia al ABC (R1.1.5): general, depósito y canchas</dt><dd>De las posiciones que tienen producto, el % donde la clase del producto coincide con la categoría (A/B/C) de la posición. En el <b>depósito</b> (pallets en piso, alero y racks) se compara con el ABC por pallets de 6 meses. En las <b>canchas</b> se compara con el ABC por bultos de 3 meses. La <b>general</b> junta las dos. Las posiciones sin categoría no cuentan. Meta configurable (90% por defecto). Las acciones para mejorarla (R1.1.6) salen de la lista "fuera de zona" de la pestaña ABC y del plan sugerido.</dd>' +
        '<dt>Utilización de la capacidad (R1.2.1)</dt><dd>Pallets en el depósito ÷ capacidad en pallets (posiciones × apilabilidad × pallets de fondo). Se lee con la carta de control del Handbook: más de 100% sobreocupación (pedir bajar el DT de producto con +4 días de venta), 95-100% moderada (+6 días), 85-95% OK, 80-85% subocupación moderada (pedir subir stock A), menos de 80% subocupación (subir stock A y B).</dd>' +
        '<dt>Utilización de m² (R1.2.3)</dt><dd>Dos números: los m² de posiciones con pallets ÷ los m² de todas las posiciones (cuánto del espacio de almacenamiento se usa hoy) y los m² de posiciones ÷ los m² útiles del depósito (cuánto del edificio se destina a almacenar frente a calles, sendas y oficinas). Los m² de cada posición salen del layout (ancho × largo).</dd>' +
        '<dt>Utilización de m³ o densidad (R1.2.2)</dt><dd>m³ con producto ÷ m³ del depósito. Los m³ con producto son, en cada posición, su área × la altura de la pila (pallets apilados × altura de un pallet). Los m³ del depósito son los m² útiles × la altura libre de techo. También se muestra la densidad de diseño (si todo estuviera lleno). Referencia del Handbook: 22-27% en la industria y alrededor de 15% con almacenamiento en piso.</dd>' +
        '<dt>Datos que hay que cargar una vez</dt><dd>Superficie cubierta, m² que no son de almacenamiento, altura libre de techo y altura de un pallet armado (pestaña Indicadores). Hasta que se cargue la superficie real, se estima con el rectángulo que contiene todos los bloques.</dd>' +
        '<dt>Reposición de canchas (R4.2.3)</dt><dd>Cuenta los pedidos de reposición que hacen los pickeros desde el celular, cuántos se cumplieron, cuánto tardaron y a qué hora se pidieron (reposiciones durante el picking).</dd></dl>') +
      sec('Cómo se decide si un producto es A, B o C', '<p>La clase <b>no se carga a mano</b>: la calcula el Tablero Depósito con las ventas de Chess y la publica todos los días. LoToWarehouse la baja al abrir.</p>' +
        '<ul><li><b>Producto = familia</b> (unidad de negocio + marca + calibre + sabor). Los códigos que son el mismo producto físico suman juntos.</li>' +
        '<li>Se ordenan las familias de mayor a menor. Es <b>A</b> mientras el acumulado de las anteriores no llega al 85%, <b>B</b> hasta el 95% y <b>C</b> el resto (cortes ' + cortes + ').</li>' +
        '<li><b>Canchas de picking</b>: ABC por <b>bultos</b> de los últimos 3 meses cerrados.</li>' +
        '<li><b>Almacenamiento (pallets en piso, alero, racks)</b>: ABC por <b>pallets</b> de los últimos 6 meses cerrados.</li>' +
        '<li>Un código que no tuvo venta cuenta como C. Cada posición tiene su categoría A/B/C (la zona). La adherencia es el % de posiciones donde la clase del producto coincide con la categoría de la zona.</li></ul>' +
        (abcProd ? '<p class="nota">ABC vigente: ' + esc(abcProd.mes || '') + ' (' + Object.keys(abcProd.articulos || {}).length + ' códigos).</p>' : '<p class="nota">Todavía no se bajó el ABC.</p>')) +
      sec('Dónde va cada pallet que ingresa', '<p>La posición sugerida que aparece en Recepción, en el Ingreso del celular y en el frente se decide así, en este orden:</p><ol>' +
        '<li><b>El litro va solo al alero.</b> La cerveza de litro en vidrio solo se sugiere en los bloques de litro del alero (litro tipo A, B y C). El pulmón de lata solo recibe latas. Ningún otro producto va a esos bloques.</li>' +
        '<li><b>Todos los pallets de un SKU, juntos.</b> Si el SKU ya está en el depósito, el ingreso va al bloque donde tiene más pallets: primero a sus carriles y después a los carriles vacíos más cercanos.</li>' +
        '<li><b>De la pared hacia adelante.</b> La fila 1 es la que ve la calle del autoelevador y cada columna es un carril. Los carriles se llenan desde el fondo: solo se sugieren posiciones a las que el autoelevador llega (las vacías delante del primer pallet del carril, o arriba de ese pallet si la pila tiene lugar), y los pasos salen ordenados del fondo hacia la calle. No se mezclan SKUs en un carril.</li>' +
        '<li><b>FEFO sin mover pallets.</b> Lo que queda adelante se saca primero. Por eso un ingreso solo se pone delante de pallets del mismo SKU que vencen igual o después. Si trae fecha más nueva que lo que ya hay en el carril, va a un carril vacío (un carril por vencimiento). Los pallets sin vencimiento cargado no condicionan.</li>' +
        '<li><b>Si el SKU no está en el depósito</b>, se usan los lugares del <b>plan sugerido</b> para su familia (los de menos recorrido según su clase de estibas). Si no hay, se usa otra posición vacía de su categoría, agrupando todo alrededor de la primera.</li>' +
        '<li>Si no alcanza el lugar, se avisa cuántos pallets quedan sin posición.</li></ol>') +
      sec('Cómo se toma el ABC', '<ul><li><b>De dónde sale</b>: lo calcula el Tablero Depósito con las ventas de Chess y lo publica para LoToWarehouse. Por <b>familia</b> (marca + calibre + sabor): los códigos que son el mismo producto suman juntos.</li>' +
        '<li><b>Picking (canchas)</b>: ABC por <b>bultos</b> de los <b>últimos 3 meses cerrados</b>. <b>Estibas (zonas de piso)</b>: ABC por <b>pallets</b> de los <b>últimos 6 meses cerrados</b>. Cortes: A hasta el 85% acumulado, B hasta el 95%, el resto C.</li>' +
        '<li><b>Por qué a mes cerrado</b>: el layout necesita estabilidad. Si el ABC cambiara todos los días con el mes en curso, un pedido grande movería un producto de clase y el plan pediría reacomodar canchas todo el tiempo; además la adherencia se mediría contra algo que cambia solo. Por eso <b>el ABC del layout cambia una vez por mes</b>, cuando cierra el mes. Conviene volver a "Proponer categorías" y "Fijar posiciones" a principio de cada mes.</li>' +
        '<li><b>Alerta de tendencia (en vivo)</b>: con la base de ventas que se actualiza todos los días, el Tablero Depósito calcula también el ABC <b>solo del mes en curso</b>. En la pestaña ABC, "Tendencia del mes" muestra los productos que <b>vienen subiendo</b> (este mes rinden como una clase mejor) y los que <b>vienen bajando</b> (eran A y este mes vienen en C o sin venta). <b>No cambia el layout</b>: es un aviso. Con "Darle prioridad" el producto pasa a lanzamiento por 30 días y va primero en su sector.</li>' +
        '<li><b>Productos nuevos</b>: sin ventas en los meses del ABC cuentan como C, salvo que (1) se marquen como <b>lanzamiento</b> en la pestaña SKUs (van primero en su sector hasta la fecha elegida) o (2) sean el mismo producto que otro que ya está en el ABC (mismo calibre y descripción): en ese caso <b>heredan</b> su clase y van pegados.</li>' +
        '<li><b>Anulados</b>: los artículos anulados en Chess no entran a las canchas. La lista de vigentes la sube todas las noches la bajada de Chess.</li></ul>') +
      sec('Cómo se arma el plan sugerido', '<ul><li><b>Canchas por sector</b>: cada fila de cancha es de un sector. <b>Latas y latones</b>: Cancha 1 derecha e izquierda, fila 2 de Cancha 2 izquierda y derecha. <b>Single serve</b> (gaseosas y aguas de menos de 1,5 L): fila 1 de Cancha 2 izquierda y derecha, fila 2 de Cancha 3 izquierda y derecha. <b>Familiares</b> (1,5 L o más): fila 1 de Cancha 3 izquierda y derecha, fila 2 de Cancha 5 y de Cancha 4 C. <b>Cerveza litro</b> (1000/970/975): Línea superior, Cancha 4 A y B, fila 1 de Cancha 4 C; los <b>barriles</b> también van acá, en Cancha 4 C del lado oeste (lejos de la reposición). <b>Marketplace</b>: Cancha 5 estanterías. <b>Cajas, sidras, Corona y Patagonia</b> (vienen en caja): Cancha 5 cabecera y fila 1 de Cancha 5. Dentro de cada sector se arma por ABC: los productos se ordenan por su puesto en el ABC de picking; cada uno tiene al menos un frente y los frentes que sobran se reparten por volumen (primero los A). Los mejores frentes (el bloque más cerca de la reposición, a la derecha) son para los que más se pickean, y los frentes de un mismo producto quedan seguidos. En Cancha 1 derecha, Línea superior y Cancha 4 A y B la columna es un frente (mismo producto adelante y atrás).</li>' +
        '<li><b>Almacenamiento</b>: cada familia recibe una cantidad de lugares según su % de pallets. En orden de ranking, toma las posiciones con menos recorrido de autoelevador: desde el alero de carga y descarga hasta la posición, y de ahí a la punta derecha de cada cancha (pesada por lo que se pickea en ella). Cada familia arranca en su mejor lugar y se completa en el mismo bloque y la misma columna, así queda todo junto. El litro solo va al alero de litro y el pulmón solo recibe latas.</li>' +
        '<li>Es una sugerencia: no mueve nada. Se usa para decidir reacomodos y como respaldo de las posiciones sugeridas.</li></ul>') +
      sec('Frescura y bloqueo', '<ul><li><b>Bloqueo</b> = vencimiento − días de bloqueo del maestro de estibas. Desde esa fecha el producto no se despacha. Si el SKU no está en el maestro, se usa el vencimiento.</li>' +
        '<li>En la pestaña Frescura y en el mapa se marcan en rojo los bloqueados o vencidos y en ámbar los que se bloquean dentro del margen elegido (30 días por defecto).</li>' +
        '<li>Al escanear un frente, el celular avisa si ya hay pallets con fecha más vieja (FEFO) y si el pallet está bloqueado.</li></ul>') +
      sec('Rotar las grillas (fila 1 = calle)', '<p>En <b>Mapa → Editar layout</b>, tocá una posición del bloque y elegí de qué lado está la fila 1 (arriba, a la derecha, abajo o a la izquierda), o tocá "Rotar grilla 90°".</p><ul>' +
        '<li>El bloque no se mueve. Se renumeran las filas y las posiciones para que la fila 1 sea la que da a la calle, y los pallets cargados hoy quedan en su mismo lugar físico.</li>' +
        '<li>Los carteles QR de ese bloque hay que reimprimirlos, porque cambia el número de fila y posición.</li></ul>') +
      '</div>';
  }

  // ---------- vista SKUs ----------
  function vistaSkus() {
    var el = document.getElementById('v-skus'), ks = Object.keys(skus).sort(function (a, b) { return (skus[a].a || 0) - (skus[b].a || 0) || a - b; });
    el.innerHTML = '<div><div class="caja-b"><h2>Lista de SKUs (Chess)</h2>' +
      '<p class="nota">Viene cargada la lista del maestro de artículos de Chess del 27/11/2026 (con bultos por pallet). Para actualizarla, exportá los artículos desde Chess (Inventarios → Gestión → Artículos → Exportar) y subí el archivo (Excel o CSV). Se toman la columna de código y la de descripción. ' +
      (fb && fb.sesion() ? 'La lista se guarda en Firebase para todos.' : 'Sin sesión la lista queda solo en este navegador.') + '</p>' +
      '<div class="herr">' + (puede('skus') ? '<label class="btn prim chico">Subir exportación de Chess<input type="file" id="s-arch" accept=".xlsx,.xls,.csv,.txt" hidden></label>' : '') +
      '<input class="inp" id="s-busca" placeholder="Buscar código o descripción"><span class="sub">' + ks.length + ' artículos (' + ks.filter(function (k) { return !skus[k].a; }).length + ' activos)</span></div>' +
      '<div class="tabla-caja"><table><thead><tr><th>Código</th><th>Descripción</th><th class="n">Bultos por pallet</th><th>Estado</th></tr></thead><tbody id="s-tabla"></tbody></table></div></div>' +
      cardLanz() +
      '<div class="caja-b"><h2>Maestro de estibas (frente de estiba)</h2><p class="nota">Subí el Excel del frente de estiba (el que tiene la hoja "Maestro sku"). Se toman bultos por pallet, apilabilidad, pisos, bultos por piso, peso, vida útil, días de bloqueo y las condiciones específicas. Se usa para imprimir los frentes con QR y en el celular (bloqueo y FEFO).</p>' +
      '<p class="nota">' + (maestro ? 'Cargado: <b>' + Object.keys(maestro.sku || {}).length + ' SKUs</b> · ' + esc(maestro.archivo || '') + ' · ' + esc(new Date(maestro.cargado).toLocaleString('es-AR')) : 'Todavía no se cargó.') + '</p>' +
      (puede('skus') ? '<label class="btn prim chico">Subir Excel del frente de estiba<input type="file" id="s-maestro" accept=".xls,.xlsx,.xlsm" hidden></label>' : '') + '</div>' + cardMaestro() + datalist() + '</div>';
    var pintar = function (q) {
      q = (q || '').toLowerCase();
      var f = ks.filter(function (k) { return !q || k.toLowerCase().indexOf(q) >= 0 || (skus[k].d || '').toLowerCase().indexOf(q) >= 0; });
      document.getElementById('s-tabla').innerHTML = f.slice(0, 400).map(function (k) { return '<tr><td>' + esc(k) + '</td><td>' + esc(skus[k].d) + '</td><td class="n">' + esc(skus[k].bp || '') + '</td><td>' + (skus[k].a ? 'Anulado' : 'Activo') + '</td></tr>'; }).join('') +
        (f.length > 400 ? '<tr><td colspan="4" class="sub">… y ' + (f.length - 400) + ' más</td></tr>' : '') +
        (!ks.length ? '<tr><td colspan="4" class="sub">Todavía no hay SKUs cargados.</td></tr>' : '');
    };
    pintar('');
    document.getElementById('s-busca').oninput = function (e) { pintar(e.target.value); };
    var arch = document.getElementById('s-arch'); if (arch) arch.onchange = function (e) { var f = e.target.files[0]; if (f) importarSkus(f); };
    var am = document.getElementById('s-maestro'); if (am) am.onchange = function (e) { var f = e.target.files[0]; if (f) importarMaestro(f); };
    enlazarMaestro(); enlazarLanz();
  }
  // productos nuevos: con stock o en una cancha, sin historia en el ABC y no anulados en Chess
  function nuevosSinAbc() {
    var r = {};
    Object.keys(pos).forEach(function (k) { (pos[k] && pos[k].it || []).forEach(function (i) { var s = String(i.s || ''); if (!s || datoAbc(s) || anuladoChess(s)) return; r[s] = (r[s] || 0) + (+i.p || 0); }); });
    return Object.keys(r).map(function (s) { return { s: s, p: r[s], h: familiaHeredada(s) }; }).sort(function (a, b) { return b.p - a.p; });
  }
  function cardLanz() {
    var hoy = new Date(DIA + 'T12:00:00'); hoy.setDate(hoy.getDate() + 90); var def = hoy.toISOString().slice(0, 10);
    var L = Object.keys(lanz).sort(function (a, b) { return (lanz[b].hasta || '') < (lanz[a].hasta || '') ? -1 : 1; }), nv = nuevosSinAbc();
    return '<div class="caja-b"><h2>Lanzamientos e innovaciones</h2>' +
      '<p class="nota">Un producto marcado como lanzamiento va <b>primero en su sector</b> (como A, en los frentes más cerca de la reposición) hasta la fecha que elijas, aunque todavía no tenga ventas en el ABC. Cuando vence, manda el ABC real. Los códigos nuevos que son el mismo producto que otro que ya está en el ABC (mismo calibre y descripción) <b>heredan</b> su clase y van pegados a él solos.</p>' +
      (puede('skus') ? '<div class="herr"><input class="inp" id="l-cod" placeholder="Código del lanzamiento" list="dl-skus" style="max-width:220px"><label class="sub">Hasta <input class="inp" type="date" id="l-hasta" value="' + def + '" style="max-width:170px"></label><button type="button" class="btn prim chico" id="l-ok">Marcar lanzamiento</button></div>' : '') +
      (L.length ? '<div class="tabla-caja"><table><thead><tr><th>Código</th><th>Descripción</th><th>Hasta</th><th>Estado</th><th></th></tr></thead><tbody>' + L.map(function (c) { var v = lanzVigente(c); return '<tr><td>' + esc(c) + '</td><td>' + esc(descSku(c)) + '</td><td>' + esc(lanz[c].hasta ? fdia(lanz[c].hasta) : '–') + '</td><td>' + (v ? '<b style="color:#2ECC71">Vigente: va primero</b>' : 'Vencido: manda el ABC') + '</td><td>' + (puede('skus') ? '<button type="button" class="btn sec chico" data-lq="' + esc(c) + '">Quitar</button>' : '') + '</td></tr>'; }).join('') + '</tbody></table></div>' : '<p class="sub">Todavía no hay lanzamientos marcados.</p>') +
      '<h3 style="margin-top:14px">Productos nuevos sin historia en el ABC (' + nv.length + ')</h3><p class="nota">Tienen stock hoy pero no tienen ventas en los meses del ABC. Sin marcar, van como C (o con su familia si heredan).</p>' +
      (nv.length ? '<div class="tabla-caja"><table><thead><tr><th>Código</th><th>Descripción</th><th class="n">Pallets</th><th>Cómo entra al plan</th><th></th></tr></thead><tbody>' + nv.slice(0, 60).map(function (x) {
        return '<tr><td>' + esc(x.s) + '</td><td>' + esc(descSku(x.s)) + '</td><td class="n">' + x.p + '</td><td>' + (lanzVigente(x.s) ? '<b>Lanzamiento: primero</b>' : x.h ? 'Hereda de ' + esc(x.h.cod) + ' (' + esc(descSku(x.h.cod)).slice(0, 40) + ')' : 'Como C') + '</td><td>' + (puede('skus') && !lanz[x.s] ? '<button type="button" class="btn sec chico" data-lm="' + esc(x.s) + '">Marcar lanzamiento</button>' : '') + '</td></tr>';
      }).join('') + '</tbody></table></div>' : '<p class="sub">No hay productos nuevos con stock.</p>') + '</div>';
  }
  function enlazarLanz() {
    var hasta = function () { var h = document.getElementById('l-hasta'); return h && h.value ? h.value : ''; };
    var marcar = function (c) { c = String(c || '').trim(); if (!c) return aviso('Poné el código.'); guardarLanz(c, { hasta: hasta(), t: Date.now(), u: yo && yo.nombre ? yo.nombre : '' }); aviso('Lanzamiento marcado: ' + c + ' va primero en su sector hasta el ' + fdia(hasta()) + '. Revisá el Plan sugerido.'); vistaSkus(); };
    var ok = document.getElementById('l-ok'); if (ok) ok.onclick = function () { marcar(document.getElementById('l-cod').value); };
    document.querySelectorAll('[data-lm]').forEach(function (b) { b.onclick = function () { marcar(b.dataset.lm); }; });
    document.querySelectorAll('[data-lq]').forEach(function (b) { b.onclick = function () { guardarLanz(b.dataset.lq, null); vistaSkus(); }; });
  }
  function importarSkus(f) {
    var hecho = function (filas) {
      var enc = -1, cCod = -1, cDesc = -1;
      for (var i = 0; i < Math.min(15, filas.length) && enc < 0; i++) {
        (filas[i] || []).forEach(function (v, j) {
          v = String(v || '').toLowerCase();
          if (cCod < 0 && /^(c[oó]d|art[ií]culo$|id art|sku)/.test(v)) cCod = j;
          if (cDesc < 0 && /^(desc|nombre)/.test(v)) cDesc = j;
        });
        if (cCod >= 0 && cDesc >= 0) enc = i;
      }
      if (enc < 0) { enc = -1; cCod = 0; cDesc = 1; }
      var n = 0, nuevo = {};
      filas.slice(enc + 1).forEach(function (fl) {
        var cod = String(fl[cCod] == null ? '' : fl[cCod]).trim().replace(/\.0$/, ''), d = String(fl[cDesc] == null ? '' : fl[cDesc]).trim();
        if (cod && /[0-9A-Za-z]/.test(cod)) { nuevo[cod] = { d: d }; if (skus[cod] && skus[cod].bp) nuevo[cod].bp = skus[cod].bp; n++; }
      });
      if (!n) return aviso('No encontré códigos en ese archivo.');
      skus = nuevo; guardar('ldDepSkus', skus);
      subir('put', 'deposito/skus', skus);
      aviso(n + ' SKUs cargados.'); vistaSkus(); panel();
    };
    var r = new FileReader();
    if (/\.(xlsx|xls)$/i.test(f.name)) {
      cargarXlsx(function (XLSX) {
        r.onload = function () { var wb = XLSX.read(r.result, { type: 'array' }); hecho(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false })); };
        r.readAsArrayBuffer(f);
      });
    } else {
      r.onload = function () {
        var t = String(r.result), sep = (t.split('\n')[0].match(/;/g) || []).length > (t.split('\n')[0].match(/,/g) || []).length ? ';' : t.indexOf('\t') >= 0 ? '\t' : ',';
        hecho(t.split(/\r?\n/).map(function (l) { return l.split(sep).map(function (v) { return v.replace(/^"|"$/g, ''); }); }));
      };
      r.readAsText(f);
    }
  }
  function cargarXlsx(cb) {
    if (window.XLSX) return cb(window.XLSX);
    var s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
    s.onload = function () { cb(window.XLSX); }; s.onerror = function () { aviso('No se pudo cargar el lector de Excel. Probá exportando en CSV.'); };
    document.head.appendChild(s);
  }

  // ---------- Firebase ----------
  var $sync = document.getElementById('b-sync');
  function estadoSync(cls, txt) { $sync.className = 'sync ' + (cls || ''); document.getElementById('sync-txt').textContent = txt; }
  function subir(op, ruta, v) {
    if (!fb || !fb.sesion()) return;
    estadoSync('ocupada', 'Guardando…');
    fb.encolar(op, ruta, v).then(function (n) { estadoSync(n ? 'ocupada' : 'ok', n ? n + ' cambios sin enviar' : quienSoy()); });
  }
  var tLayoutVivo = null, tPausa = null, pausado = false;
  // Si la pestaña queda en segundo plano más de 30 s, suelta la conexión en vivo y la retoma al volver.
  document.addEventListener('visibilitychange', function () {
    if (!fb || !fb.sesion()) return;
    clearTimeout(tPausa);
    if (document.hidden) tPausa = setTimeout(function () { escuchas.forEach(function (e) { e.cerrar(); }); escuchas = []; pausado = true; estadoSync('ocupada', 'En pausa (pestaña en segundo plano)'); }, 30000);
    else if (pausado) { pausado = false; conectar(); }
  });
  // Una sola vez (la hace un usuario que puede editar el layout): antes la posición 1 quedaba a la derecha de quien
  // mira el bloque de frente desde la calle. Ahora va a su izquierda, en todas las grillas. Para que cada pallet
  // siga en su lugar físico, se renumeran las posiciones de esas grillas: categorías, posiciones apagadas,
  // lo cargado hoy y las asignaciones de las canchas.
  function numerarIzq() {
    if (layout.numIzq === 5 || !puede('layout') || !fb || !fb.sesion()) return;
    return fb.get('deposito/layout/numIzq').then(function (ya) {
      if (ya === 5) { layout.numIzq = 5; guardar('ldDepLayout', layout); return; }
      // el 17/12 hubo dos versiones previas por unos minutos (1: daba vuelta 180° y 270°; 2: 90° y 180°): se completa lo que falte
      // qué giros quedaron dados vuelta según la versión que ya corrió; objetivo (4): todos menos las canchas, que vuelven a su numeración original
      // versión 5: la 4 dejó las canchas al revés (sus categorías A/B/C quedaron espejadas, con las A al oeste). Si ya corrió la 4,
      // se vuelven a dar vuelta solo las canchas; si no, se hace todo el camino desde la versión que haya.
      var ids;
      if (ya === 4) ids = Object.keys(layout.bloques).filter(function (id) { return layout.bloques[id].tipo === 'cancha'; });
      else { var hecho = { 1: [180, 270], 2: [90, 180], 3: [0, 90, 180, 270] }[ya] || [];
        ids = Object.keys(layout.bloques).filter(function (id) { var b = layout.bloques[id], g = +b.giro || 0; return (hecho.indexOf(g) >= 0) !== (b.tipo !== 'cancha'); }); }
      var mapas = {}, cambiosPos = {}, n = 0;
      ids.forEach(function (id) {
        var b = layout.bloques[id], m = {};
        for (var f = 0; f < b.filas; f++) for (var c = 0; c < b.cols; c++) m[f + '-' + c] = f + '-' + (b.cols - 1 - c);
        mapas[id] = m;
        var re = function (o) { if (!o) return o; var r = {}; Object.keys(o).forEach(function (fc) { r[m[fc] || fc] = o[fc]; }); return r; };
        b.abc = re(b.abc); b.off = re(b.off);
        var pre = id + '|', viejos = Object.keys(pos).filter(function (k) { return k.indexOf(pre) === 0; }), nuevos = {};
        viejos.forEach(function (k) { nuevos[pre + m[k.slice(pre.length)]] = pos[k]; delete pos[k]; cambiosPos[k.replace('|', '~')] = null; });
        Object.keys(nuevos).forEach(function (k) { pos[k] = nuevos[k]; cambiosPos[k.replace('|', '~')] = limpiar(nuevos[k]); n++; });
      });
      layout.numIzq = 5;
      if (Object.keys(cambiosPos).length) { guardarDia(); subir('patch', 'deposito/dias/' + DIA + '/pos', cambiosPos); }
      if (ids.length) fb.get('deposito/asig').then(function (a) {
        if (!a) return; var ch = {};
        Object.keys(a).forEach(function (k) { var id = k.split('~')[0]; if (mapas[id]) ch[k] = null; });
        Object.keys(a).forEach(function (k) { var id = k.split('~')[0]; if (mapas[id]) ch[id + '~' + mapas[id][k.slice(id.length + 1)]] = a[k]; });
        if (Object.keys(ch).length) subir('patch', 'deposito/asig', ch);
      }).catch(function () {});
      layout.t = Date.now(); guardar('ldDepLayout', layout); subir('put', 'deposito/layout', layoutParaFb()); dibujar(); panel();
      if (ids.length) aviso('Numeración actualizada: almacenamiento de izquierda a derecha visto de frente; las canchas de picking, como siempre (reposición desde el este). Se renumeraron ' + ids.length + ' grillas' + (n ? ' y ' + n + ' posiciones cargadas hoy' : '') + '; los pallets siguen en el mismo lugar.');
    }).catch(function () {});
  }
  function conectar() {
    escuchas.forEach(function (e) { e.cerrar(); }); escuchas = [];
    if (!fb || !fb.sesion()) { estadoSync('', fb ? 'Solo en este navegador · Entrar' : 'Solo en este navegador'); return; }
    estadoSync('ocupada', 'Conectando…');
    if (!yo) { cargarYo().then(function (ok) { if (ok) conectar(); }); return; }
    var falla = function (e) { estadoSync('err', e.message || 'Error de Firebase'); };
    // Chrome deja abrir solo 6 conexiones a Firebase entre todas las pestañas, y cada escucha en vivo
    // ocupa una. Por eso se escucha en vivo solo el día; el layout se consulta al entrar y cada minuto.
    var traerLayout = function () {
      return fb.get('deposito/layout').then(function (v) {
        if (!v || !v.bloques) { subir('put', 'deposito/layout', layoutParaFb()); return; }
        if ((v.t || 0) > (layout.t || 0) || !layout.t) { layout = v; if (sumarAbcSemilla()) guardarLayout(); Object.keys(layout.bloques).forEach(function (id) { layout.bloques[id].off = layout.bloques[id].off || {}; }); guardar('ldDepLayout', layout); dibujar(); panel(); }
        estadoSync('ok', quienSoy());
      }).catch(falla);
    };
    traerLayout().then(numerarIzq);
    clearInterval(tLayoutVivo);
    tLayoutVivo = setInterval(function () {
      if (document.hidden || !fb.sesion()) return;
      fb.get('deposito/layout/t').then(function (t) { if ((t || 0) > (layout.t || 0)) traerLayout(); }).catch(function () {});
    }, 60000);
    escuchas.push(fb.escuchar('deposito/dias/' + DIA, function (v) {
      if (v && v.pos) {
        pos = {}; Object.keys(v.pos).forEach(function (k) { pos[k.replace('~', '|')] = v.pos[k]; });
        desde = v.desde || null; guardar(claveDia(DIA), { pos: pos, desde: desde }); restilar(); if (modo === 'pos') panelPos();
      } else if (!v) {
        // Día vacío en Firebase: se sube lo que hay (lo arrastrado del último día o lo local).
        var p = {}; Object.keys(pos).forEach(function (k) { var x = limpiar(pos[k]); if (x) p[k.replace('|', '~')] = x; });
        if (Object.keys(p).length) subir('put', 'deposito/dias/' + DIA, desde ? { pos: p, desde: desde } : { pos: p });
      }
    }, falla));
    fb.get('deposito/maestro').then(function (v) { if (v && v.sku) { maestro = v; guardar('ldDepMaestro', maestro); if (vista === 'recepcion') vistaRecepcion(); } else if (maestro) subir('put', 'deposito/maestro', maestro); }).catch(function () {});
    fb.get('deposito/lanzamientos').then(function (v) { if (v) { lanz = v; guardar('ldDepLanz', lanz); if (vista === 'skus') vistaSkus(); if (cfg.color === 'sug') restilar(); } else if (Object.keys(lanz).length) subir('put', 'deposito/lanzamientos', lanz); }).catch(function () {});
    fb.get('deposito/asig').then(function (v) { var a = {}; Object.keys(v || {}).forEach(function (k) { a[k.replace('~', '|')] = v[k]; }); asigOf = a; guardar('ldDepAsigWeb', asigOf); if (cfg.color === 'sug') restilar(); }).catch(function () {});
    fb.get('deposito/calles').then(function (v) { var a = {}; Object.keys(v || {}).forEach(function (k) { a[k.replace('~', '|')] = String(v[k]); }); calles = a; guardar('ldDepCalles', calles); if (cfg.color === 'carril') restilar(); if (modo === 'pos') panelPos(); }).catch(function () {});
    fb.get('deposito/skus').then(function (v) { if (v && Object.keys(v).length) { skus = v; guardar('ldDepSkus', skus); if (vista === 'skus') vistaSkus(); panel(); } else if (Object.keys(skus).length) subir('put', 'deposito/skus', skus); }).catch(function () {});
    fb.get('deposito/resumen').then(function (v) { if (v) { Object.assign(resumenes, v); guardar('ldDepResumen', resumenes); if (vista === 'ocupacion') vistaOcupacion(); } }).catch(function () {});
  }
  // Busca el rol del usuario en deposito/usuarios. Un modulador de LoToDeliver que todavía no está
  // dado de alta en el depósito entra como supervisor (así se arranca la gestión de usuarios).
  function quienSoy() { return 'Sincronizado · ' + (yo ? yo.nombre + ' (' + ROLES[yo.rol].nombre + ')' : fb.sesion().usuario); }
  function cargarYo() {
    var s = fb.sesion();
    return Promise.all([fb.get('deposito/usuarios/' + s.uid).catch(function () { return null; }), fb.get('usuarios/' + s.uid).catch(function () { return null; })]).then(function (r) {
      var dep = r[0], lt = r[1];
      if (dep && dep.activo !== false && ROLES[dep.rol]) {
        yo = { uid: s.uid, usuario: s.usuario, nombre: dep.nombre || s.usuario, rol: dep.rol, puesto: dep.puesto || '' };
        if (ROLES[yo.rol].cel && !ROLES[yo.rol].rec) { cartelSinWeb('operario'); fb.salir(); yo = null; estadoSync('', 'Solo en este navegador · Entrar'); aplicarPermisos(); return false; }
      }
      else if (!dep && lt && lt.rol === 'modulador') {
        yo = { uid: s.uid, usuario: s.usuario, nombre: lt.nombre || s.usuario, rol: 'supervisor' };
        fb.put('deposito/usuarios/' + s.uid, { nombre: yo.nombre, usuario: s.usuario, rol: 'supervisor', activo: true, alta: fb.AHORA }).catch(function () {});
      } else {
        cartelSinWeb(dep && dep.activo === false ? 'desactivado' : 'sinrol');
        fb.salir(); yo = null; estadoSync('', 'Solo en este navegador · Entrar'); aplicarPermisos(); return false;
      }
      aplicarPermisos(); return true;
    }, function (e) { estadoSync('err', e.message); return false; });
  }
  // Cartel a pantalla completa para quien entra a la web sin poder usarla: operarios (usan el celular),
  // usuarios sin rol en el depósito o desactivados. Se cierra la sesión y no se muestra nada del depósito.
  function cartelSinWeb(tipo) {
    var nom = yo && yo.nombre ? yo.nombre.split(' ')[0] : '', P = { autoelevador: 'Autoelevadorista', pickero: 'Pickero', verificador: 'Verificador' };
    var t = tipo === 'operario'
      ? ['Esta pantalla no es para tu puesto', (nom ? nom + ', tu' : 'Tu') + ' usuario es de <b>' + (yo && ROLES[yo.rol] && !ROLES[yo.rol].viejo ? ROLES[yo.rol].nombre : 'Operario' + (yo && P[yo.puesto] ? ' · ' + P[yo.puesto] : '')) + '</b>. LoToWarehouse en la computadora es para supervisores, líderes y analistas.<br><br>Lo tuyo está en la <b>app del celular</b>: entrá desde el teléfono con el mismo usuario y contraseña.']
      : tipo === 'desactivado' ? ['Tu usuario está desactivado', 'No tenés acceso al depósito. Si es un error, pedile a un supervisor que te reactive.']
      : ['Tu usuario no tiene acceso al depósito', 'Todavía no te dieron de alta en LoToWarehouse. Pedile a un supervisor que te cree el usuario con tu rol.'];
    var d = document.getElementById('cartel-sin-web') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'cartel-sin-web' }));
    d.setAttribute('style', 'position:fixed;inset:0;z-index:99999;background:#0F1722;display:flex;align-items:center;justify-content:center;padding:20px');
    d.innerHTML = '<div style="max-width:460px;background:#fff;color:#111;border-radius:14px;padding:26px 28px;font-family:inherit;box-shadow:0 10px 40px rgba(0,0,0,.4)">' +
      '<div style="font-size:40px;line-height:1">' + (tipo === 'operario' ? '📱' : '🔒') + '</div><h2 style="margin:10px 0 8px">' + t[0] + '</h2><p style="margin:0 0 18px;line-height:1.5">' + t[1] + '</p>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap">' + (tipo === 'operario' ? '<a class="btn prim" href="movil/" style="text-decoration:none">Abrir la app del celular</a>' : '') +
      '<button type="button" class="btn sec" id="cartel-otro">Entrar con otro usuario</button></div></div>';
    document.getElementById('cartel-otro').onclick = function () { d.remove(); $sync.click(); };
  }
  // verificador: en la web solo ve Recepción
  function soloRecepcion() { return !!(fb && fb.sesion() && yo && ROLES[yo.rol] && ROLES[yo.rol].rec); }
  function aplicarPermisos() {
    var sr = soloRecepcion();
    document.querySelectorAll('nav.tabs a').forEach(function (a) { if (a.dataset.v !== 'usuarios') a.hidden = sr && a.dataset.v !== 'recepcion'; });
    document.getElementById('kpis').hidden = sr;
    if (sr && vista !== 'recepcion') irVista('recepcion');
    document.querySelectorAll('.modos [data-m=edit], .modos [data-m=alin]').forEach(function (b) { b.hidden = !puede('layout'); });
    if (!puede('layout') && modo !== 'pos') { modo = 'pos'; marcar('.modos [data-m]', 'm', 'pos'); dibujar(); }
    document.querySelector('nav.tabs [data-v=usuarios]').hidden = !(fb && fb.sesion() && puede('usuarios'));
    if (vista === 'usuarios' && !puede('usuarios')) irVista('mapa'); else panel();
    if (vista === 'skus') vistaSkus();
  }
  function ultimoDiaFb(d) {
    // Si el día no tiene datos en ningún lado, toma el último día anterior de Firebase.
    if (!fb || !fb.sesion()) return Promise.resolve(null);
    return fb.get('deposito/resumen', '&shallow=true').then(function (v) {
      var prev = Object.keys(v || {}).filter(function (k) { return k < d; }).sort().pop();
      if (!prev) return null;
      return fb.get('deposito/dias/' + prev).then(function (x) { return x && x.pos ? { dia: prev, pos: x.pos } : null; });
    }).catch(function () { return null; });
  }
  $sync.onclick = function () {
    if (!fb) return aviso('Falta la configuración de Firebase.');
    if (fb.sesion()) {
      confirmar(document.getElementById('panel'), 'Cerrar la sesión de ' + fb.sesion().usuario + '? Los datos quedan en este navegador.', function () { fb.salir(); yo = null; conectar(); aplicarPermisos(); });
      return;
    }
    document.getElementById('modal').hidden = false; document.getElementById('l-u').focus();
  };
  document.getElementById('l-cerrar').onclick = function () { document.getElementById('modal').hidden = true; };
  document.getElementById('f-login').onsubmit = function (e) {
    e.preventDefault();
    var err = document.getElementById('l-err'); err.textContent = '';
    fb.entrar(document.getElementById('l-u').value, document.getElementById('l-c').value).then(function () {
      document.getElementById('modal').hidden = true; document.getElementById('l-c').value = ''; yo = null; abrirDia(DIA);
    }, function (x) { err.textContent = x.message; });
  };
  if (fb) fb.alVencer = function () { aviso('La sesión venció. Volvé a entrar para sincronizar.'); conectar(); };

  // ---------- día ----------
  function abrirDia(d) {
    DIA = d; document.getElementById('dia').value = d; sel = null;
    var tenia = cargarDiaLocal(d);
    dibujar(); panel();
    if (!fb || !fb.sesion()) { conectar(); if (!tenia) guardarDia(); return; }
    fb.get('deposito/dias/' + d).then(function (v) {
      if (v && v.pos) return conectar();
      if (tenia) return conectar();
      return ultimoDiaFb(d).then(function (u) {
        if (u) { pos = {}; Object.keys(u.pos).forEach(function (k) { pos[k.replace('~', '|')] = u.pos[k]; }); desde = u.dia; dibujar(); panel(); }
        guardarDia(); conectar();
      });
    }).catch(function () { conectar(); });
  }
  document.getElementById('dia').onchange = function (e) { if (e.target.value) abrirDia(e.target.value); };

  // ---------- vistas y controles ----------
  var vista = 'mapa';
  function irVista(v) {
    if (['info', 'kpi', 'mapa', 'ocupacion', 'abc', 'recepcion', 'frescura', 'skus', 'usuarios'].indexOf(v) < 0 || (v === 'usuarios' && !(fb && fb.sesion() && puede('usuarios')))) v = 'mapa';
    if (soloRecepcion()) v = 'recepcion';
    vista = v;
    document.querySelectorAll('nav.tabs a').forEach(function (a) { a.classList.toggle('act', a.dataset.v === v); });
    document.getElementById('v-mapa').hidden = v !== 'mapa';
    document.getElementById('v-ocupacion').hidden = v !== 'ocupacion';
    document.getElementById('v-skus').hidden = v !== 'skus';
    document.getElementById('v-abc').hidden = v !== 'abc';
    document.getElementById('v-recepcion').hidden = v !== 'recepcion';
    document.getElementById('v-frescura').hidden = v !== 'frescura';
    document.getElementById('v-info').hidden = v !== 'info';
    document.getElementById('v-kpi').hidden = v !== 'kpi';
    document.getElementById('v-usuarios').hidden = v !== 'usuarios';
    if (v === 'mapa') { mapa.invalidateSize(); panel(); restilar(); }
    if (v === 'ocupacion') vistaOcupacion();
    if (v === 'skus') vistaSkus();
    if (v === 'abc') vistaAbc();
    if (v === 'recepcion') vistaRecepcion();
    if (v === 'frescura') vistaFrescura();
    if (v === 'info') vistaInfo();
    if (v === 'kpi') vistaIndicadores();
    if (v === 'usuarios') vistaUsuarios();
  }

  // ---------- vista Usuarios (solo supervisor) ----------
  // Los usuarios son cuentas de Firebase (mismo sistema que LoToDeliver); el rol del depósito vive en
  // deposito/usuarios/{uid}. Desactivar corta el acceso al depósito sin borrar la cuenta.
  var usuarios = {}, ultMov = {};
  function vistaUsuarios() {
    var el = document.getElementById('v-usuarios');
    el.innerHTML = '<div><p class="sub">Cargando usuarios…</p></div>';
    var leerU = function (intento) {
      return fb.get('deposito/usuarios').catch(function (e) { if (intento < 1) return leerU(intento + 1); throw e; });
    };
    leerU(0).then(function (u) {
      usuarios = u || {}; ultMov = {};
      pintarUsuarios();
      // El último movimiento de cada uno llega después, sin frenar la lista.
      fb.get('deposito/movimientos', '&orderBy="$key"&limitToLast=7').then(function (m) {
        Object.keys(m || {}).sort().forEach(function (d) { Object.keys(m[d] || {}).forEach(function (id) { var x = m[d][id]; if (x && x.u && (!ultMov[x.u] || x.t > ultMov[x.u])) ultMov[x.u] = x.t; }); });
        if (vista === 'usuarios') pintarUsuarios();
      }).catch(function () {});
    }, function (e) {
      el.innerHTML = '<div><div class="caja-b"><h2>No se pudieron leer los usuarios</h2><p class="nota">' + esc(e.message) + '</p>' +
        (/a tiempo/.test(e.message) ? '<p class="nota">Suele pasar cuando hay muchas pestañas abiertas del Tablero de ruta, LoToDeliver o LoToWarehouse: Chrome deja solo 6 conexiones a Firebase entre todas. Cerrá las que no uses y probá de nuevo.</p>' : '') +
        '<button type="button" class="btn prim chico" id="u-reint">Probar de nuevo</button></div></div>';
      document.getElementById('u-reint').onclick = vistaUsuarios;
    });
  }
  function pintarUsuarios() {
    var el = document.getElementById('v-usuarios');
    var lista = Object.keys(usuarios).map(function (uid) { return Object.assign({ uid: uid }, usuarios[uid]); })
      .sort(function (a, b) { return (a.activo === false) - (b.activo === false) || Object.keys(ROLES).indexOf(a.rol) - Object.keys(ROLES).indexOf(b.rol) || String(a.nombre).localeCompare(b.nombre); });
    var cuenta = {}; lista.forEach(function (u) { if (u.activo !== false) cuenta[u.rol] = (cuenta[u.rol] || 0) + 1; });
    el.innerHTML = '<div>' +
      '<div class="cifras">' + Object.keys(ROLES).filter(function (r) { return !ROLES[r].viejo || cuenta[r]; }).map(function (r) { return '<div class="cifra"><b>' + (cuenta[r] || 0) + '</b><span>' + (cuenta[r] === 1 ? ROLES[r].nombre : ({ supervisor: 'Supervisores', lider: 'Líderes', analista: 'Analistas', autoelevador: 'Autoelevadoristas', pickero: 'Pickeros', verificador: 'Verificadores', operario: 'Operarios (viejo)' }[r])) + ' activos'.slice(0, cuenta[r] === 1 ? 0 : 8) + '</span></div>'; }).join('') + '</div>' +
      '<div class="cols2"><div class="caja-b"><h2>Usuarios del depósito</h2><div class="tabla-caja"><table class="stack"><thead><tr><th>Nombre</th><th>Usuario</th><th>Rol</th><th>Último movimiento</th><th>Estado</th></tr></thead><tbody>' +
      (lista.length ? lista.map(function (u) {
        var esYo = yo && u.uid === yo.uid;
        return '<tr' + (u.activo === false ? ' style="opacity:.55"' : '') + '><td><b>' + esc(u.nombre) + '</b>' + (esYo ? ' <span class="chip">vos</span>' : '') + '</td><td>' + esc(u.usuario) + '</td>' +
          '<td><select class="inp" data-rol="' + esc(u.uid) + '"' + (esYo ? ' disabled title="No podés cambiar tu propio rol"' : '') + '>' + Object.keys(ROLES).filter(function (r) { return !ROLES[r].viejo || u.rol === r; }).map(function (r) { return '<option value="' + r + '"' + (u.rol === r ? ' selected' : '') + '>' + ROLES[r].nombre + '</option>'; }).join('') + '</select></td>' +
          '<td>' + (ultMov[u.usuario] ? new Date(ultMov[u.usuario]).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '<span class="sub">—</span>') + '</td>' +
          '<td>' + (esYo ? 'Activo' : '<button type="button" class="btn ' + (u.activo === false ? 'sec' : 'malo') + ' chico" data-act="' + esc(u.uid) + '">' + (u.activo === false ? 'Reactivar' : 'Desactivar') + '</button>') + '</td></tr>';
      }).join('') : '<tr><td colspan="5" class="sub">Todavía no hay usuarios.</td></tr>') + '</tbody></table></div>' +
      '<p class="nota">Desactivar corta el acceso al depósito (web y celular) sin borrar la cuenta. Los movimientos que hizo quedan registrados.</p></div>' +
      '<div><form class="caja-b" id="u-form"><h2>Nuevo usuario</h2>' +
      '<label class="campo">Nombre y apellido<input id="u-nombre" required></label>' +
      '<div class="grid2"><label class="campo">Usuario<input id="u-usuario" required autocapitalize="none" autocomplete="off" placeholder="ej. jperez"></label>' +
      '<label class="campo">Contraseña inicial<input id="u-clave" required minlength="6" autocomplete="new-password" placeholder="6 caracteres o más"></label></div>' +
      '<label class="campo">Rol<select id="u-rol">' + Object.keys(ROLES).filter(function (r) { return !ROLES[r].viejo; }).map(function (r) { return '<option value="' + r + '"' + (r === 'pickero' ? ' selected' : '') + '>' + ROLES[r].nombre + '</option>'; }).join('') + '</select></label>' +
      '<p class="nota" id="u-desc">' + esc(ROLES.pickero.d) + '</p><p class="error" id="u-err" style="color:var(--rojo);font-weight:600"></p>' +
      '<button class="btn prim">Crear usuario</button>' +
      '<p class="nota">Si el usuario ya existe en LoToDeliver (por ejemplo un chofer), poné su contraseña actual y queda habilitado en el depósito con su misma cuenta.</p></form>' +
      '<div class="caja-b"><h2>Qué puede hacer cada rol</h2><table><thead><tr><th>Rol</th><th>Puede</th></tr></thead><tbody>' +
      Object.keys(ROLES).filter(function (r) { return !ROLES[r].viejo; }).map(function (r) { return '<tr><td><b>' + ROLES[r].nombre + '</b></td><td>' + esc(ROLES[r].d) + '</td></tr>'; }).join('') +
      '</tbody></table><p class="nota">Todos los roles usan la app del celular. Las contraseñas no se pueden ver ni cambiar desde acá: para una nueva, desactivá el usuario y creá otro.</p></div></div></div></div>';
    el.querySelectorAll('[data-rol]').forEach(function (s2) {
      s2.onchange = function () {
        var uid = s2.dataset.rol, antes = usuarios[uid].rol;
        fb.patch('deposito/usuarios/' + uid, { rol: s2.value }).then(function () { usuarios[uid].rol = s2.value; aviso(usuarios[uid].nombre + ' ahora es ' + ROLES[s2.value].nombre + '.'); pintarUsuarios(); },
          function (e) { s2.value = antes; aviso('No se pudo cambiar el rol: ' + e.message); });
      };
    });
    el.querySelectorAll('[data-act]').forEach(function (b) {
      b.onclick = function () {
        var uid = b.dataset.act, u = usuarios[uid], nuevo = u.activo === false;
        var hacer = function () {
          b.disabled = true;
          fb.patch('deposito/usuarios/' + uid, { activo: nuevo }).then(function () { u.activo = nuevo; aviso(u.nombre + (nuevo ? ' reactivado.' : ' desactivado.')); pintarUsuarios(); }, function (e) { b.disabled = false; aviso('No se pudo: ' + e.message); });
        };
        if (nuevo) hacer(); else confirmar(b.closest('td'), '¿Desactivar a ' + u.nombre + '? Deja de poder entrar al depósito.', hacer);
      };
    });
    document.getElementById('u-rol').onchange = function (e) { document.getElementById('u-desc').textContent = ROLES[e.target.value].d; };
    document.getElementById('u-form').onsubmit = function (e) {
      e.preventDefault();
      var nombre = document.getElementById('u-nombre').value.trim(), usuario = document.getElementById('u-usuario').value.trim().toLowerCase(),
        clave = document.getElementById('u-clave').value, rol = document.getElementById('u-rol').value, err = document.getElementById('u-err');
      err.textContent = '';
      if (!/^[a-z0-9._-]{3,}$/.test(usuario)) { err.textContent = 'El usuario va en minúsculas, sin espacios ni @ (al menos 3 letras).'; return; }
      var btn = e.target.querySelector('button.prim'); btn.disabled = true; btn.textContent = 'Creando…';
      fb.crearCuenta(usuario, clave).catch(function (x) {
        if (x.codigo === 'EMAIL_EXISTS' || /existe/.test(x.message)) return fb.uidDe(usuario, clave).catch(function () { throw new Error('Ese usuario ya existe y la contraseña no coincide. Poné su contraseña actual.'); });
        throw x;
      }).then(function (c) {
        var dato = { nombre: nombre, usuario: LTFirebase.usuarioDe(c.mail), rol: rol, activo: true, alta: fb.AHORA, altaPor: yo ? yo.usuario : '' };
        return fb.put('deposito/usuarios/' + c.uid, dato).then(function () { usuarios[c.uid] = Object.assign({}, dato, { alta: Date.now() }); });
      }).then(function () {
        aviso('Usuario ' + usuario + ' creado como ' + ROLES[rol].nombre + '. Entra con esa contraseña en la web o en el celular.');
        pintarUsuarios();
      }, function (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = 'Crear usuario'; });
    };
  }
  window.addEventListener('hashchange', function () { irVista(location.hash.slice(1)); });
  function marcar(sel2, attr, val) { document.querySelectorAll(sel2).forEach(function (b) { b.setAttribute('aria-pressed', b.dataset[attr] === val ? 'true' : 'false'); }); }
  document.querySelectorAll('.modos [data-m]').forEach(function (b) {
    b.onclick = function () { modo = b.dataset.m; marcar('.modos [data-m]', 'm', modo); if (modo !== 'edit') selB = null; if (modo === 'alin') sel = null; dibujar(); panel(); dibujarLeyenda(); };
  });
  document.querySelectorAll('.capas [data-b]').forEach(function (b) { b.onclick = function () { cfg.base = b.dataset.b; guardar('ldDepCfg', cfg); ponerBase(); }; });
  document.querySelectorAll('.capas [data-c]').forEach(function (b) { b.onclick = function () { cfg.color = b.dataset.c; guardar('ldDepCfg', cfg); marcar('.capas [data-c]', 'c', cfg.color); restilar(); dibujarLeyenda(); }; });

  var tAviso = null;
  function aviso(t) { var a = document.getElementById('aviso'); a.textContent = t; a.hidden = false; clearTimeout(tAviso); tAviso = setTimeout(function () { a.hidden = true; }, 3500); }

  // ---------- arranque ----------
  ponerBase(); marcar('.capas [data-c]', 'c', cfg.color);
  if (abcNuevo) guardarLayout();
  abrirDia(DIA);
  var b0 = L.latLngBounds(celdaPoly(layout.bloques[Object.keys(layout.bloques)[0]], 0, 0));
  Object.keys(layout.bloques).forEach(function (id) { var b = layout.bloques[id]; b0.extend(aLL(b.x, b.y)); b0.extend(aLL(b.x + U.ancho(b), b.y + U.alto(b))); });
  mapa.fitBounds(b0.pad(0.08));
  fetch('skus.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    if (j && Object.keys(j).length > Object.keys(skus).length) { skus = j; guardar('ldDepSkus', skus); panel(); }
  }).catch(function () {});
  irVista(location.hash.slice(1) || 'mapa');
  aplicarPermisos();
  cargarAbcProd(); cargarVigentes();
})();
