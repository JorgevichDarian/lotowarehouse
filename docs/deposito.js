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
    if (layout.abcV) return false;
    Object.keys(layout.bloques).forEach(function (id) { var s = SEM.bloques[id]; if (s && s.abc && !layout.bloques[id].abc) layout.bloques[id].abc = copia(s.abc); });
    layout.abcV = 1; return true;
  }
  var abcNuevo = sumarAbcSemilla();
  var skus = leer('ldDepSkus', {}); // { cod: { d: descripción } }
  var resumenes = leer('ldDepResumen', {}); // { día: { pal, cap, pos, posOc, skus } }
  var DIA = hoy();
  var pos = {}; // { "BLOQUE|f-c": { it: [{ s, p }], ap } }
  var desde = null; // día del que se arrastraron los datos
  var modo = 'pos', sel = null, selB = null, busca = '';
  var escuchas = [];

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
  function celdaPoly(b, f, c) {
    var pad = Math.min(b.cw, b.ch) * 0.08, x = b.x + c * b.cw + pad, y = b.y + f * b.ch + pad, w = b.cw - 2 * pad, h = b.ch - 2 * pad;
    return [aLL(x, y), aLL(x + w, y), aLL(x + w, y + h), aLL(x, y + h)];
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
    else if (cfg.color === 'sku' && p && p.it && p.it.length && p.it[0].s) { col = colorSku(p.it[0].s); fo = 0.75; }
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
    Object.keys(poligonos).forEach(function (k) { poligonos[k].setStyle(estilo(layout.bloques[k.split('|')[0]], k)); });
    dibujarEtiquetas(); dibujarKpis();
  }
  function dibujarEtiquetas() {
    capaEtq.clearLayers();
    var z = mapa.getZoom(), bnd = mapa.getBounds().pad(0.1);
    Object.keys(layout.bloques).forEach(function (id) {
      var b = layout.bloques[id];
      if (z >= 19) {
        var ll = aLL(b.x + b.cols * b.cw / 2, b.y - 0.9);
        if (bnd.contains(ll)) L.tooltip({ permanent: true, direction: 'center', className: 'etq etq-blq', interactive: false }).setLatLng(ll).setContent(esc(b.nombre)).addTo(capaEtq);
      }
      if (z < 21) return;
      celdas(b).forEach(function (x) {
        var p = pos[x.k]; if (!p || !p.it || !p.it.length) return;
        var ll = aLL(b.x + (x.c + 0.5) * b.cw, b.y + (x.f + 0.5) * b.ch);
        if (!bnd.contains(ll)) return;
        var t = p.it.map(function (i) { return i.s; }).join('/');
        L.tooltip({ permanent: true, direction: 'center', className: 'etq', interactive: false }).setLatLng(ll).setContent(esc(t)).addTo(capaEtq);
      });
    });
  }
  function dibujarLeyenda() {
    var h = cfg.color === 'abc'
      ? ['A', 'B', 'C'].map(function (k) { return '<span><i style="border-color:' + ABC[k] + ';background:' + ABC[k] + '"></i>Posición ' + k + '</span>'; }).join('') + '<span><i style="border-color:' + C.vacia + '"></i>Sin categoría</span><span class="sub" style="color:#A9AEB6">Relleno fuerte = con pallets</span>'
      : cfg.color === 'sku'
      ? '<span><i style="border-color:#1F6FD1;background:#1F6FD1"></i>Color = SKU principal de la posición</span><span><i style="border-color:' + C.vacia + '"></i>Vacía</span>'
      : '<span><i style="border-color:' + C.vacia + '"></i>Vacía</span><span><i style="border-color:' + C.parc + ';background:' + C.parc + '"></i>Con lugar</span><span><i style="border-color:' + C.llena + ';background:' + C.llena + '"></i>Completa</span><span><i style="border-color:' + C.exc + ';background:' + C.exc + '"></i>Más pallets que capacidad</span>';
    if (modo === 'edit') h += '<span><i style="border-color:' + C.off + ';border-style:dashed"></i>No es posición</span>';
    document.getElementById('ley').innerHTML = h;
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
        '<div class="items" id="p-items">' + it.map(function (i, n) {
          return '<div class="item" data-n="' + n + '"><input class="inp" list="dl-skus" placeholder="SKU" value="' + esc(i.s) + '" data-f="s" aria-label="SKU">' +
            '<input class="inp" type="number" min="0" step="1" value="' + (+i.p || 0) + '" data-f="p" aria-label="Pallets">' +
            '<button type="button" class="x" data-quitar="' + n + '" aria-label="Quitar">×</button>' +
            '<small>' + esc(descSku(i.s)) + (i.v ? ' · vence ' + esc(fdia(i.v)) + '/' + esc(String(i.v).slice(2, 4)) : '') + (i.l ? ' · lote ' + esc(i.l) : '') + '</small></div>';
        }).join('') + '</div>' +
        '<div class="fila-btn"><button type="button" class="btn sec chico" id="p-mas">+ Otro SKU (posición mixta)</button>' +
        '<button type="button" class="btn sec chico" id="p-lleno">Completar a ' + cap + '</button></div>' +
        '<div class="fila-btn"><button type="button" class="btn sec chico" id="p-fila">Copiar a toda la fila</button><button type="button" class="btn sec chico" id="p-col">Copiar a toda la columna</button>' +
        '<button type="button" class="btn malo chico" id="p-vaciar">Vaciar</button></div>' +
        '<p class="nota">Cada cambio se guarda solo. Al poner un SKU nuevo se completa la capacidad; corregí los pallets si no está llena.</p></div>';
    } else {
      h += '<div class="tarj"><h2>Posiciones</h2><p>Tocá un cuadrito del mapa para cargar SKU, pallets y apilabilidad. Acercá el mapa para ver los códigos.</p></div>';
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
    var b2 = document.getElementById('p-busca');
    b2.onchange = function () { busca = b2.value.trim(); panelPos(); restilar(); };
    $panel.querySelectorAll('[data-ir]').forEach(function (x) { x.onclick = function () { irA(x.dataset.ir); }; });
    if (!sel || !poligonos[sel]) return;
    var bl = layout.bloques[sel.split('|')[0]];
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
    mapa.setView(aLL(b.x + (+fc[1] + 0.5) * b.cw, b.y + (+fc[0] + 0.5) * b.ch), Math.max(mapa.getZoom(), 21));
    panel(); restilar();
  }
  function descSku(s) {
    if (!s) return '';
    var x = skus[s]; if (!x) return 'No está en la lista de artículos de Chess';
    return x.d + (x.bp ? ' · ' + x.bp + ' bultos/pallet' : '') + (x.a ? ' · anulado en Chess' : '');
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
    var tg = document.getElementById('b-toggle');
    if (tg) tg.onclick = function () { var fc = sel.split('|')[1]; b.off = b.off || {}; if (b.off[fc]) delete b.off[fc]; else b.off[fc] = 1; guardarLayout(); dibujar(); panelEdit(); };
    document.getElementById('b-dup').onclick = function () {
      var n = copia(b); n.id = 'Z' + Date.now().toString(36).toUpperCase(); n.nombre = b.nombre + ' (copia)'; n.y = b.y + b.filas * b.ch + 1;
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

  // ---------- vista SKUs ----------
  function vistaSkus() {
    var el = document.getElementById('v-skus'), ks = Object.keys(skus).sort(function (a, b) { return (skus[a].a || 0) - (skus[b].a || 0) || a - b; });
    el.innerHTML = '<div><div class="caja-b"><h2>Lista de SKUs (Chess)</h2>' +
      '<p class="nota">Viene cargada la lista del maestro de artículos de Chess del 27/11/2026 (con bultos por pallet). Para actualizarla, exportá los artículos desde Chess (Inventarios → Gestión → Artículos → Exportar) y subí el archivo (Excel o CSV). Se toman la columna de código y la de descripción. ' +
      (fb && fb.sesion() ? 'La lista se guarda en Firebase para todos.' : 'Sin sesión la lista queda solo en este navegador.') + '</p>' +
      '<div class="herr"><label class="btn prim chico">Subir exportación de Chess<input type="file" id="s-arch" accept=".xlsx,.xls,.csv,.txt" hidden></label>' +
      '<input class="inp" id="s-busca" placeholder="Buscar código o descripción"><span class="sub">' + ks.length + ' artículos (' + ks.filter(function (k) { return !skus[k].a; }).length + ' activos)</span></div>' +
      '<div class="tabla-caja"><table><thead><tr><th>Código</th><th>Descripción</th><th class="n">Bultos por pallet</th><th>Estado</th></tr></thead><tbody id="s-tabla"></tbody></table></div></div></div>';
    var pintar = function (q) {
      q = (q || '').toLowerCase();
      var f = ks.filter(function (k) { return !q || k.toLowerCase().indexOf(q) >= 0 || (skus[k].d || '').toLowerCase().indexOf(q) >= 0; });
      document.getElementById('s-tabla').innerHTML = f.slice(0, 400).map(function (k) { return '<tr><td>' + esc(k) + '</td><td>' + esc(skus[k].d) + '</td><td class="n">' + esc(skus[k].bp || '') + '</td><td>' + (skus[k].a ? 'Anulado' : 'Activo') + '</td></tr>'; }).join('') +
        (f.length > 400 ? '<tr><td colspan="4" class="sub">… y ' + (f.length - 400) + ' más</td></tr>' : '') +
        (!ks.length ? '<tr><td colspan="4" class="sub">Todavía no hay SKUs cargados.</td></tr>' : '');
    };
    pintar('');
    document.getElementById('s-busca').oninput = function (e) { pintar(e.target.value); };
    document.getElementById('s-arch').onchange = function (e) { var f = e.target.files[0]; if (f) importarSkus(f); };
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
    fb.encolar(op, ruta, v).then(function (n) { estadoSync(n ? 'ocupada' : 'ok', n ? n + ' cambios sin enviar' : 'Sincronizado · ' + fb.sesion().usuario); });
  }
  function conectar() {
    escuchas.forEach(function (e) { e.cerrar(); }); escuchas = [];
    if (!fb || !fb.sesion()) { estadoSync('', fb ? 'Solo en este navegador · Entrar' : 'Solo en este navegador'); return; }
    estadoSync('ocupada', 'Conectando…');
    var falla = function (e) { estadoSync('err', e.message || 'Error de Firebase'); };
    escuchas.push(fb.escuchar('deposito/layout', function (v) {
      if (!v || !v.bloques) { subir('put', 'deposito/layout', layoutParaFb()); return; }
      if ((v.t || 0) > (layout.t || 0) || !layout.t) { layout = v; if (sumarAbcSemilla()) guardarLayout(); Object.keys(layout.bloques).forEach(function (id) { layout.bloques[id].off = layout.bloques[id].off || {}; }); guardar('ldDepLayout', layout); dibujar(); panel(); }
      estadoSync('ok', 'Sincronizado · ' + fb.sesion().usuario);
    }, falla));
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
    fb.get('deposito/skus').then(function (v) { if (v && Object.keys(v).length) { skus = v; guardar('ldDepSkus', skus); if (vista === 'skus') vistaSkus(); panel(); } else if (Object.keys(skus).length) subir('put', 'deposito/skus', skus); }).catch(function () {});
    fb.get('deposito/resumen').then(function (v) { if (v) { Object.assign(resumenes, v); guardar('ldDepResumen', resumenes); if (vista === 'ocupacion') vistaOcupacion(); } }).catch(function () {});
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
      confirmar(document.getElementById('panel'), 'Cerrar la sesión de ' + fb.sesion().usuario + '? Los datos quedan en este navegador.', function () { fb.salir(); conectar(); });
      return;
    }
    document.getElementById('modal').hidden = false; document.getElementById('l-u').focus();
  };
  document.getElementById('l-cerrar').onclick = function () { document.getElementById('modal').hidden = true; };
  document.getElementById('f-login').onsubmit = function (e) {
    e.preventDefault();
    var err = document.getElementById('l-err'); err.textContent = '';
    fb.entrar(document.getElementById('l-u').value, document.getElementById('l-c').value).then(function () {
      document.getElementById('modal').hidden = true; document.getElementById('l-c').value = ''; abrirDia(DIA);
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
    if (['mapa', 'ocupacion', 'skus'].indexOf(v) < 0) v = 'mapa';
    vista = v;
    document.querySelectorAll('nav.tabs a').forEach(function (a) { a.classList.toggle('act', a.dataset.v === v); });
    document.getElementById('v-mapa').hidden = v !== 'mapa';
    document.getElementById('v-ocupacion').hidden = v !== 'ocupacion';
    document.getElementById('v-skus').hidden = v !== 'skus';
    if (v === 'mapa') { mapa.invalidateSize(); panel(); restilar(); }
    if (v === 'ocupacion') vistaOcupacion();
    if (v === 'skus') vistaSkus();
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
  Object.keys(layout.bloques).forEach(function (id) { var b = layout.bloques[id]; b0.extend(aLL(b.x, b.y)); b0.extend(aLL(b.x + b.cols * b.cw, b.y + b.filas * b.ch)); });
  mapa.fitBounds(b0.pad(0.08));
  fetch('skus.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    if (j && Object.keys(j).length > Object.keys(skus).length) { skus = j; guardar('ldDepSkus', skus); panel(); }
  }).catch(function () {});
  irVista(location.hash.slice(1) || 'mapa');
})();
