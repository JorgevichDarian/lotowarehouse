/* LoToWarehouse · app del celular para el depósito CD Neuquén.
   Secciones: ver depósito, buscar SKU, ingresos, rotación (mover pallets, rotación por vencimiento,
   inventario rotativo) y abastecimiento de canchas (de pallets en piso a los frentes de las canchas).
   Trabaja sobre los mismos datos que la web de escritorio (Firebase del proyecto LoToDeliver):
     deposito/layout                 bloques y posiciones (lo arma la web)
     deposito/dias/{día}/pos/{pos}   { it:[{ s:SKU, p:pallets, v:vencimiento, l:lote }], ap }
     deposito/movimientos/{día}/{id} registro de cada ingreso, movimiento, abastecimiento y conteo
     deposito/asig/{pos}             SKU asignado a cada frente de cancha (para saber qué reponer)
     deposito/conteos/{pos}          último conteo de cada posición
   Cada operación lee las posiciones en Firebase justo antes de escribir y manda todo junto en un
   solo cambio. Sin señal queda en la cola del teléfono y se envía sola al volver. */
/* global L, LTFirebase */
(function () {
  'use strict';
  var SEM = window.DEP_SEMILLA;
  var fb = window.LTFirebase && LTFirebase.crear(window.LT_FIREBASE, { prefijo: 'ldDep' });
  var M = 111320;
  var ABC = { A: '#2ECC71', B: '#F5D233', C: '#F58A1F' };
  var HOY = LTFirebase.dia();
  var $app = document.getElementById('app'), $hoja = document.getElementById('hoja'), $velo = document.getElementById('velo');

  function leer(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
  function guardar(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* lleno */ } }
  function copia(o) { return JSON.parse(JSON.stringify(o)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fdia(d) { if (!d) return ''; var p = String(d).split('-'); return p[2] + '/' + p[1] + (p[0] !== HOY.slice(0, 4) ? '/' + p[0].slice(2) : ''); }
  function hora(t) { var d = new Date(t); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function diasHasta(v) { return Math.round((new Date(v + 'T00:00:00') - new Date(HOY + 'T00:00:00')) / 864e5); }
  function aFb(k) { return k.replace('|', '~'); }
  function deFb(k) { return k.replace('~', '|'); }
  function usuario() { return fb && fb.sesion() ? fb.sesion().usuario : 'sin-sesion'; }

  // ---------- estado ----------
  var layout = leer('ldDepLayout', null) || copia(SEM); delete layout.pos; delete layout.dia;
  var skus = leer('ldDepSkus', {});
  var pos = {}, asig = leer('ldDepAsig', {}), conteos = leer('ldDepConteos', {}), movs = {};
  var listo = false, escuchas = [];

  // ---------- cálculos ----------
  var U = window.LTW_UBICAR;
  function usoSku(s) { var a = abcPub && abcPub.articulos && abcPub.articulos[String(s)]; return U.usoDe(a && a.f ? a.f : skus[s] ? skus[s].d || skus[s] : ''); }
  function bloques() { return Object.keys(layout.bloques).map(function (id) { return layout.bloques[id]; }); }
  function celdas(b) {
    var r = [];
    for (var f = 0; f < b.filas; f++) for (var c = 0; c < b.cols; c++) if (!(b.off && b.off[f + '-' + c])) r.push({ f: f, c: c, k: b.id + '|' + f + '-' + c });
    return r;
  }
  function todas() { var r = []; bloques().forEach(function (b) { celdas(b).forEach(function (x) { x.b = b; r.push(x); }); }); return r; }
  function bloqueDe(k) { return layout.bloques[k.split('|')[0]]; }
  function existe(k) { var b = bloqueDe(k); if (!b) return false; var fc = k.split('|')[1].split('-'); return +fc[0] < b.filas && +fc[1] < b.cols && !(b.off && b.off[k.split('|')[1]]); }
  function itemsDe(k) { return pos[k] && pos[k].it ? pos[k].it : []; }
  function capDe(k) { var b = bloqueDe(k), p = pos[k]; return ((p && p.ap) || b.apil) * (b.prof || 1); }
  function palDe(k) { return itemsDe(k).reduce(function (s, i) { return s + (+i.p || 0); }, 0); }
  function libre(k) { return Math.max(0, capDe(k) - palDe(k)); }
  function catDe(k) { var b = bloqueDe(k); return b && b.abc ? b.abc[k.split('|')[1]] || '' : ''; }
  function esCancha(k) { var b = bloqueDe(k); return b && b.tipo === 'cancha'; }
  function skuDeFrente(k) { var it = itemsDe(k); return it.length && it[0].s ? it[0].s : asig[k] || ''; }
  function nombre(k) {
    var b = bloqueDe(k), fc = k.split('|')[1].split('-');
    return (b ? b.nombre : k) + ' · F' + (+fc[0] + 1) + ' P' + (+fc[1] + 1);
  }
  function desc(s) { var x = skus[s]; return x ? x.d : 'No está en el maestro de Chess'; }
  function vtoHtml(v) {
    if (!v) return '';
    var d = diasHasta(v), cls = d < 0 ? 'venc' : d <= 30 ? 'pronto' : '';
    return '<span class="vto ' + cls + '">' + (d < 0 ? 'Vencido ' : 'Vto ') + esc(fdia(v)) + '</span>';
  }
  function resumen() {
    var r = { cap: 0, pal: 0, posT: 0, posOc: 0 };
    todas().forEach(function (x) { var p = palDe(x.k); r.cap += capDe(x.k); r.pal += p; r.posT++; if (p) r.posOc++; });
    return r;
  }
  function pct(a, b) { return b ? Math.round(a / b * 1000) / 10 : 0; }
  function stockSku(s) {
    var r = [];
    todas().forEach(function (x) { itemsDe(x.k).forEach(function (i) { if (i.s === s && +i.p > 0) r.push({ k: x.k, i: i }); }); });
    return r.sort(function (a, b) { return (a.i.v || '9999') < (b.i.v || '9999') ? -1 : (a.i.v || '9999') > (b.i.v || '9999') ? 1 : 0; });
  }
  function totalSku(s) { return stockSku(s).reduce(function (t, x) { return t + (+x.i.p || 0); }, 0); }

  // ---------- operaciones ----------
  function mismo(a, b) { return a.s === b.s && (a.v || '') === (b.v || '') && (a.l || '') === (b.l || ''); }
  function sumar(lista, item, n) {
    var x = lista.filter(function (i) { return mismo(i, item); })[0];
    if (x) x.p = (+x.p || 0) + n; else { var nuevo = { s: item.s, p: n }; if (item.v) nuevo.v = item.v; if (item.l) nuevo.l = item.l; lista.push(nuevo); }
  }
  function restar(lista, item, n) {
    var x = lista.filter(function (i) { return mismo(i, item); })[0];
    if (!x) x = lista.filter(function (i) { return i.s === item.s; })[0];
    if (!x) return false;
    x.p = Math.max(0, (+x.p || 0) - n);
    if (!x.p) lista.splice(lista.indexOf(x), 1);
    return true;
  }
  function limpio(p) {
    if (!p) return null;
    var it = (p.it || []).filter(function (i) { return i.s && +i.p > 0; });
    if (!it.length && !p.ap) return null;
    var o = { it: it }; if (p.ap) o.ap = p.ap; return o;
  }
  // Lee de Firebase las posiciones involucradas (por si otro las cambió recién) y aplica `cambiar`.
  function operar(claves, cambiar, mov) {
    // Si quedan cambios sin enviar (por ejemplo, el paso anterior de una tarea encadenada), lo local es lo más nuevo:
    // leer de Firebase traería el stock de antes de ese cambio y lo pisaría.
    var leerTodas = fb && fb.sesion() && navigator.onLine !== false && !fb.pendientes()
      ? Promise.all(claves.map(function (k) { return fb.get('deposito/dias/' + HOY + '/pos/' + aFb(k)).catch(function () { return undefined; }); }))
      : Promise.resolve(claves.map(function () { return undefined; }));
    return leerTodas.then(function (frescas) {
      var trabajo = {};
      claves.forEach(function (k, n) { trabajo[k] = copia(frescas[n] !== undefined ? frescas[n] || { it: [] } : pos[k] || { it: [] }); trabajo[k].it = trabajo[k].it || []; });
      var error = cambiar(trabajo);
      if (error) throw new Error(error);
      var upd = {};
      claves.forEach(function (k) { pos[k] = limpio(trabajo[k]) || { it: [] }; upd['dias/' + HOY + '/pos/' + aFb(k)] = limpio(trabajo[k]); });
      var id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      mov.t = Date.now(); mov.u = usuario();
      movs[id] = mov; upd['movimientos/' + HOY + '/' + id] = mov;
      var r = resumen(); upd['resumen/' + HOY + '/pal'] = r.pal; upd['resumen/' + HOY + '/cap'] = r.cap; upd['resumen/' + HOY + '/pos'] = r.posT; upd['resumen/' + HOY + '/posOc'] = r.posOc;
      (mov.asig || []).forEach(function (x) { asig[x[0]] = x[1]; upd['asig/' + aFb(x[0])] = x[1]; });
      delete mov.asig;
      if (mov.tipo === 'conteo') claves.forEach(function (k) { conteos[k] = { t: mov.t, u: mov.u }; upd['conteos/' + aFb(k)] = conteos[k]; });
      guardarLocal();
      if (fb && fb.sesion()) return fb.encolar('patch', 'deposito', upd).then(function () { estadoCola(); return mov; });
      return mov;
    });
  }
  function asignarSiFalta(k, s, lista) { if (esCancha(k) && s && !asig[k]) lista.push([k, s]); }
  function ingresar(destinos, item, extra) {
    var claves = destinos.map(function (d) { return d.k; }), a = [];
    destinos.forEach(function (d) { asignarSiFalta(d.k, item.s, a); });
    return operar(claves, function (w) { destinos.forEach(function (d) { sumar(w[d.k].it, item, d.n); }); },
      Object.assign({ tipo: 'ingreso', s: item.s, v: item.v || null, l: item.l || null, p: destinos.reduce(function (t, d) { return t + d.n; }, 0), a: destinos.map(function (d) { return [d.k, d.n]; }), asig: a }, extra || {}));
  }
  function mover(de, a, item, n, tipo) {
    if (de === a) return Promise.reject(new Error('El origen y el destino son la misma posición.'));
    var lista = []; asignarSiFalta(a, item.s, lista);
    return operar([de, a], function (w) {
      var hay = w[de].it.filter(function (i) { return i.s === item.s; }).reduce(function (t, i) { return t + (+i.p || 0); }, 0);
      if (hay < n) return 'En ' + nombre(de) + ' hay ' + hay + ' pallets de ' + item.s + ' (alguien lo cambió recién). Revisá y volvé a intentar.';
      restar(w[de].it, item, n); sumar(w[a].it, item, n);
    }, { tipo: tipo || 'mover', s: item.s, v: item.v || null, p: n, de: de, a: a, asig: lista });
  }
  function contar(k, contado) {
    var esperado = copia(itemsDe(k));
    var igual = JSON.stringify(esperado.map(function (i) { return [i.s, +i.p, i.v || '']; }).sort()) === JSON.stringify(contado.map(function (i) { return [i.s, +i.p, i.v || '']; }).sort());
    return operar([k], function (w) { w[k].it = copia(contado); }, { tipo: 'conteo', a: k, ok: igual, esp: esperado, cont: copia(contado) });
  }

  // ---------- datos: carga y escucha ----------
  function guardarLocal() { guardar('ldDepDia:' + HOY, { pos: pos }); guardar('ldDepAsig', asig); guardar('ldDepConteos', conteos); }
  function posDesdeFb(v) { var r = {}; Object.keys(v || {}).forEach(function (k) { r[deFb(k)] = v[k]; }); return r; }
  function iniciarDatos() {
    var loc = leer('ldDepDia:' + HOY, null);
    if (loc) pos = loc.pos || {};
    fetch('../skus.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (j && Object.keys(j).length > Object.keys(skus).length) { skus = j; guardar('ldDepSkus', skus); }
    }).catch(function () {});
    if (!fb || !fb.sesion()) { listo = true; render(); return; }
    escuchas.forEach(function (e) { e.cerrar(); }); escuchas = [];
    // Solo entran los usuarios dados de alta en el depósito (o un modulador de LoToDeliver).
    var s = fb.sesion();
    Promise.all([fb.get('deposito/usuarios/' + s.uid).catch(function () { return null; }), fb.get('usuarios/' + s.uid).catch(function () { return null; })]).then(function (r) {
      var dep = r[0], lt = r[1];
      if (dep && dep.activo !== false) { yo = dep; return cargarDeposito(); }
      if (!dep && lt && lt.rol === 'modulador') { yo = { nombre: lt.nombre || s.usuario, rol: 'supervisor' }; return cargarDeposito(); }
      fb.salir(); listo = false; render();
      var err = document.getElementById('l-err');
      if (err) err.textContent = dep ? 'Tu usuario está desactivado en el depósito.' : 'Tu usuario no tiene acceso al depósito. Pedile a un supervisor que te dé de alta.';
    });
  }
  var yo = null;
  var NOMBRE_ROL = { supervisor: 'Supervisor', lider: 'Líder', analista: 'Analista', autoelevador: 'Autoelevadorista', pickero: 'Pickero', verificador: 'Verificador', operario: 'Operario' };
  // carriles asignados (espacio de cada SKU en el almacén), se asignan en la web: calles['bloque|columna'] = SKU
  var calles = leer('ldDepCalles', {});
  function asignadoDe(k) { var p = k.split('|'); return calles[p[0] + '|' + p[1].split('-')[1]] || ''; }
  function cargarDeposito() {
    fb.get('deposito/maestro').then(function (v) { if (v && v.sku) { maestro = v; guardar('ldDepMaestro', v); } }).catch(function () {});
    fb.get('deposito/calles').then(function (v) { var a = {}; Object.keys(v || {}).forEach(function (k) { a[k.replace('~', '|')] = String(v[k]); }); calles = a; guardar('ldDepCalles', calles); }).catch(function () {});
    Promise.all([fb.get('deposito/layout'), fb.get('deposito/dias/' + HOY), fb.get('deposito/asig'), fb.get('deposito/skus', '&shallow=true')]).then(function (r) {
      if (r[0] && r[0].bloques) { layout = r[0]; guardar('ldDepLayout', layout); }
      var arranque = r[1] && r[1].pos ? Promise.resolve(null) : arrastrarDia();
      return arranque.then(function () {
        if (r[1] && r[1].pos) pos = posDesdeFb(r[1].pos);
        if (r[2]) asig = posDesdeFb(r[2]);
        else sembrarAsig();
        if (r[3]) fb.get('deposito/skus').then(function (v) { if (v) { skus = v; guardar('ldDepSkus', skus); } }).catch(function () {});
        guardarLocal(); listo = true; render(); escuchar();
      });
    }).catch(function (e) { aviso(e.message, 'err'); listo = true; render(); });
  }
  // Día sin datos: arranca con lo del último día cargado (igual que la web).
  function arrastrarDia() {
    return fb.get('deposito/resumen', '&shallow=true').then(function (v) {
      var prev = Object.keys(v || {}).filter(function (d) { return d < HOY; }).sort().pop();
      if (!prev) { pos = posDesdeFb(Object.keys(SEM.pos).reduce(function (o, k) { o[aFb(k)] = SEM.pos[k]; return o; }, {})); return null; }
      return fb.get('deposito/dias/' + prev).then(function (x) {
        pos = posDesdeFb(x && x.pos);
        var p = {}; Object.keys(pos).forEach(function (k) { var c = limpio(pos[k]); if (c) p[aFb(k)] = c; });
        return fb.patch('deposito/dias/' + HOY, { pos: p, desde: prev });
      });
    });
  }
  function sembrarAsig() {
    var upd = {};
    todas().forEach(function (x) { if (x.b.tipo === 'cancha') { var it = itemsDe(x.k); if (it.length && it[0].s) { asig[x.k] = it[0].s; upd[aFb(x.k)] = it[0].s; } } });
    if (Object.keys(upd).length) fb.encolar('patch', 'deposito/asig', upd);
  }
  var tSondeo = null, tPausa = null, pausado = false;
  function traerMovs() { fb.get('deposito/movimientos/' + HOY).then(function (v) { movs = Object.assign(v || {}, movsLocales()); if (pantalla === 'inicio') render(); }).catch(function () {}); }
  function movsLocales() { var r = {}; Object.keys(movs).forEach(function (id) { if (Date.now() - movs[id].t < 60000) r[id] = movs[id]; }); return r; }
  document.addEventListener('visibilitychange', function () {
    if (!fb || !fb.sesion() || !listo) return;
    clearTimeout(tPausa);
    if (document.hidden) tPausa = setTimeout(function () { escuchas.forEach(function (e) { e.cerrar(); }); escuchas = []; pausado = true; }, 30000);
    else if (pausado) { pausado = false; escuchar(); }
  });
  function escuchar() {
    escuchas.forEach(function (e) { e.cerrar(); }); escuchas = [];
    var falla = function (e) { estado.err = e.message; pintarEstado(); };
    escuchas.push(fb.escuchar('deposito/dias/' + HOY + '/pos', function (v) { pos = posDesdeFb(v); guardarLocal(); refrescar(); }, falla));
    // Una sola escucha en vivo (las posiciones): Chrome deja 6 conexiones a Firebase entre todas las
    // pestañas. Los movimientos y el layout se consultan cada tanto.
    traerMovs();
    clearInterval(tSondeo);
    tSondeo = setInterval(function () {
      if (document.hidden || !fb.sesion()) return;
      if (pantalla === 'inicio') traerMovs();
      fb.get('deposito/layout/t').then(function (t) { if ((t || 0) > (layout.t || 0)) fb.get('deposito/layout').then(function (v) { if (v && v.bloques) { layout = v; guardar('ldDepLayout', layout); refrescar(); } }); }).catch(function () {});
    }, 30000);
    fb.get('deposito/conteos').then(function (v) { if (v) { conteos = posDesdeFb(v); guardarLocal(); } }).catch(function () {});
    vigilarPedidos();
  }
  var estado = { err: null };
  function estadoCola() { pintarEstado(); }
  function pintarEstado() {
    var el = document.getElementById('estado'); if (!el) return;
    var n = fb ? fb.pendientes() : 0;
    el.innerHTML = n ? '<span class="luz no"></span>' + n + ' sin enviar' : estado.err ? '<span class="luz no"></span>Sin conexión' : '<span class="luz"></span>' + esc(yo && yo.nombre ? yo.nombre.split(' ')[0] : usuario()) + (yo && NOMBRE_ROL[yo.rol] ? '<br>' + ({ autoelevador: 'Autoelevadorista', pickero: 'Pickero', verificador: 'Verificador' }[puesto()] || NOMBRE_ROL[yo.rol]) : '');
  }
  if (fb) { fb.alCambiarCola = pintarEstado; fb.alVencer = function () { aviso('La sesión venció. Volvé a entrar.', 'err'); render(); }; }
  // Refresca la pantalla actual sin perder lo que se está escribiendo.
  function refrescar() {
    if (pantalla === 'mapa') { restilar(); pintarKpiMapa(); }
    else if (pantalla === 'inicio') render();
    else if (pantalla === 'buscar' && ctx.sku && !document.activeElement.matches('input')) render();
  }

  // ---------- interfaz: piezas ----------
  var pantalla = 'inicio', ctx = {};
  var ICON = {
    mapa: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9M15 21V9"/></svg>',
    buscar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    ingreso: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12m0 0-4-4m4 4 4-4"/><path d="M4 17v3h16v-3"/></svg>',
    rot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 12a8 8 0 0 1 14-5.3L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-14 5.3L4 15"/><path d="M4 20v-5h5"/></svg>',
    scan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><rect x="8" y="8" width="8" height="8"/></svg>',
    abast: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="12" width="7" height="8"/><rect x="14" y="4" width="7" height="16"/><path d="M6 9V6h8M11 3l3 3-3 3"/></svg>'
  };
  function barra(titulo, conVolver, destino) {
    return '<header class="barra">' + (conVolver ? '<button class="volver" data-ir="' + (destino || 'inicio') + '" aria-label="Volver">‹</button>' : '') +
      '<h1><small>LoToWarehouse</small>' + esc(titulo) + '</h1><div class="estado" id="estado"></div></header>';
  }
  function campoSku(id, valor, ph) {
    if (valor) return '<div class="sku-elegido"><div><b>' + esc(valor) + '</b><span>' + esc(desc(valor)) + (skus[valor] && skus[valor].bp ? ' · ' + skus[valor].bp + ' bultos/pallet' : '') + '</span></div><button class="btn sec peq" data-skuborra="' + id + '">Cambiar</button></div>';
    return '<div class="sku-caja"><input class="inp" id="' + id + '" inputmode="search" autocomplete="off" placeholder="' + esc(ph || 'Código o descripción') + '" data-sku="' + id + '"><ul class="sugs" id="' + id + '-s" hidden></ul></div>';
  }
  function sugerir(texto) {
    texto = texto.trim().toLowerCase(); if (!texto) return [];
    var enDep = {}; todas().forEach(function (x) { itemsDe(x.k).forEach(function (i) { enDep[i.s] = 1; }); });
    var r = Object.keys(skus).filter(function (k) {
      return (!skus[k].a || enDep[k]) && (k.indexOf(texto) === 0 || (skus[k].d || '').toLowerCase().indexOf(texto) >= 0);
    });
    if (!skus[texto] && /^\d+$/.test(texto) && r.indexOf(texto) < 0 && enDep[texto]) r.unshift(texto);
    return r.sort(function (a, b) { return (enDep[b] || 0) - (enDep[a] || 0) || (a.indexOf(texto) === 0 ? -1 : 0) - (b.indexOf(texto) === 0 ? -1 : 0) || a - b; }).slice(0, 25)
      .map(function (k) { return { k: k, d: skus[k] ? skus[k].d : '', en: enDep[k] }; });
  }
  function filaPos(k, extra, acc) {
    var it = itemsDe(k), cat = catDe(k);
    return '<div class="pos' + (acc ? ' btnable' : '') + '"' + (acc || '') + '><span class="cat ' + cat + '"></span><div><b>' + esc(nombre(k)) + '</b><div class="sub">' +
      (it.length ? (function () { var b = bloqueDe(k), ap = (pos[k] && pos[k].ap) || b.apil, rn = U.rangoNiveles(it, ap, b.prof || 1), av = U.fefoPila(it, ap, b.prof || 1);
        return it.map(function (i, n) { return (it.length > 1 && rn[n] ? '<i>' + esc(rn[n].replace('Niveles ', 'N').replace('Nivel ', 'N')) + '</i> ' : '') + esc(i.s) + ' ×' + i.p + ' ' + vtoHtml(i.v); }).join(' · ') +
          (av.length ? '<br><span style="color:#E8A33D">⚠ FEFO: vto más corto tapado (' + esc(av.map(function (a) { return a.s + ' ' + a.v.slice(8) + '/' + a.v.slice(5, 7); }).join(', ')) + ')</span>' : ''); })() : 'Vacía' + (asig[k] ? ' · frente de ' + esc(asig[k]) : '')) +
      (extra || '') + '</div></div><div class="n">' + palDe(k) + '/' + capDe(k) + '<small>pallets</small></div></div>';
  }
  function abrirHoja(html) { $hoja.innerHTML = html; $hoja.hidden = false; $velo.hidden = false; $hoja.scrollTop = 0; }
  function cerrarHoja() { $hoja.hidden = true; $velo.hidden = true; $hoja.innerHTML = ''; }
  $velo.onclick = cerrarHoja;
  var tAviso;
  function aviso(t, tipo) { var a = document.getElementById('aviso'); a.textContent = t; a.className = 'aviso ' + (tipo || ''); a.hidden = false; clearTimeout(tAviso); tAviso = setTimeout(function () { a.hidden = true; }, 3200); }

  // Selector de posición: elige un bloque y toca la posición en su grilla en miniatura.
  function elegirPosicion(titulo, opciones, alElegir) {
    var b0 = opciones.bloque || (opciones.sugeridas && opciones.sugeridas[0] ? opciones.sugeridas[0].split('|')[0] : bloques()[0].id);
    var pintar = function (bid) {
      var b = layout.bloques[bid];
      var h = '<h2>' + esc(titulo) + '</h2>';
      if (opciones.sugeridas && opciones.sugeridas.length) {
        h += '<p class="sub">Sugeridas</p><div>' + opciones.sugeridas.slice(0, 5).map(function (k) { return filaPos(k, '', ' data-pick="' + esc(k) + '"'); }).join('') + '</div><p class="sub" style="margin-top:10px">O elegí en el plano</p>';
      }
      h += '<label class="campo">Cancha / zona<select id="pick-b">' + bloques().map(function (x) { return '<option value="' + esc(x.id) + '"' + (x.id === bid ? ' selected' : '') + '>' + esc(x.nombre) + '</option>'; }).join('') + '</select></label>';
      h += '<div class="mini" style="grid-template-columns:repeat(' + b.cols + ',minmax(40px,1fr))">';
      for (var f = 0; f < b.filas; f++) for (var c = 0; c < b.cols; c++) {
        var k = b.id + '|' + f + '-' + c, off = b.off && b.off[f + '-' + c];
        if (off) { h += '<button disabled aria-hidden="true"></button>'; continue; }
        var pal = palDe(k), cap = capDe(k), cat = catDe(k), tiene = opciones.sku && itemsDe(k).some(function (i) { return i.s === opciones.sku; });
        var ok = !opciones.filtro || opciones.filtro(k);
        h += '<button data-pick="' + esc(k) + '" class="' + (pal >= cap ? 'llena' : pal ? 'oc' : '') + (tiene ? ' sku' : '') + '"' + (cat ? ' style="--c:' + ABC[cat] + '"' : '') + (ok ? '' : ' disabled') + ' aria-label="' + esc(nombre(k)) + ', ' + pal + ' de ' + cap + '">' + pal + '/' + cap + '</button>';
      }
      h += '</div><p class="sub chico">Cada cuadro es una posición (pallets/capacidad). Borde naranja: ya tiene el SKU. El punto de color es la categoría A/B/C.</p><button class="btn sec" data-cerrar>Cancelar</button>';
      abrirHoja(h);
      document.getElementById('pick-b').onchange = function (e) { pintar(e.target.value); };
      $hoja.querySelectorAll('[data-pick]').forEach(function (el) { el.onclick = function () { cerrarHoja(); alElegir(el.dataset.pick); }; });
      $hoja.querySelector('[data-cerrar]').onclick = cerrarHoja;
    };
    pintar(b0);
  }
  // Destinos sugeridos para guardar un SKU: donde ya está con lugar, sus frentes, posiciones de piso vacías, resto.
  function destinosPara(s, excluir) {
    var uso = usoSku(s), xs = todas().filter(function (x) { return x.k !== excluir && libre(x.k) > 0 && (x.b.tipo === 'cancha' || U.permitido(x.b, uso)); });
    var puntaje = function (x) {
      var it = itemsDe(x.k), tiene = it.some(function (i) { return i.s === s; }), otro = it.some(function (i) { return i.s !== s; }), du = x.b.tipo === 'cancha' ? '' : asignadoDe(x.k);
      if (du && du !== String(s)) return 9; // carril de otro SKU
      if (tiene && !otro) return 0;
      if (!it.length && du) return 0.5;
      if (!it.length && asig[x.k] === s) return 1;
      if (!it.length && x.b.tipo !== 'cancha') return 2;
      if (!it.length && !asig[x.k]) return 3;
      return 9;
    };
    return xs.map(function (x) { return { k: x.k, p: puntaje(x) }; }).filter(function (x) { return x.p < 9; })
      .sort(function (a, b) { return a.p - b.p || libre(b.k) - libre(a.k); }).map(function (x) { return x.k; });
  }

  // ---------- escanear QR (frentes de estiba y carteles de posición) ----------
  // Frente de estiba: LTW1|E|<estiba>|<pallet>|<de N>|<SKU>|<vto>|<lote>   ·   Posición: LTW1|P|<bloque>|<fila-col>
  // Usa el lector nativo del celular (Chrome en Android) y, si no está, jsQR.
  var JSQR = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';
  var maestro = leer('ldDepMaestro', null);
  function bloqueoDe(s, v) {
    var m = maestro && maestro.sku && maestro.sku[String(s)];
    if (!v || !m || m[7] == null) return '';
    var d = new Date(v + 'T12:00:00'); d.setDate(d.getDate() - m[7]); return d.toISOString().slice(0, 10);
  }
  function leerCodigo(t) {
    t = String(t || '').trim(); var p = t.split('|');
    if (p[0] === 'LTW1' && p[1] === 'P' && p.length >= 4) return { tipo: 'pos', k: p[2] + '|' + p[3] };
    if (p[0] === 'LTW1' && p[1] === 'E' && p.length >= 6) return { tipo: 'estiba', id: p[2], n: +p[3], N: +p[4], s: p[5], v: p[6] || '', l: p[7] || '' };
    if (/^\d{2,7}$/.test(t)) return { tipo: 'sku', s: t };
    return null;
  }
  function cargarJsQR(cb) {
    if (window.jsQR) return cb();
    var s = document.createElement('script'); s.src = JSQR; s.onload = cb;
    s.onerror = function () { aviso('No se pudo cargar el lector de QR (sin internet). Usá "Escribir el código".', 'err'); };
    document.head.appendChild(s);
  }
  function escanear(titulo, alLeer, opc) {
    opc = opc || {};
    cerrarHoja();
    var cap = document.createElement('div'); cap.className = 'scan';
    cap.innerHTML = '<div class="scan-top"><b>' + esc(titulo) + '</b><button class="btn sec peq" data-x>Cancelar</button></div>' +
      '<video playsinline muted autoplay></video><div class="scan-marco"></div>' +
      '<div class="scan-pie">' + (opc.plano ? '<button class="btn sec peq" data-plano>' + esc(opc.planoTxt || 'Elegir en el plano') + '</button>' : '') + '<button class="btn sec peq" data-man>Escribir el código</button></div>';
    document.body.appendChild(cap);
    var video = cap.querySelector('video'), stream = null, vivo = true, det = null;
    var cv = document.createElement('canvas'), c2 = cv.getContext('2d', { willReadFrequently: true });
    var cerrar = function () { vivo = false; if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); cap.remove(); };
    var listo = function (txt) { if (!vivo) return; cerrar(); if (navigator.vibrate) navigator.vibrate(60); alLeer(txt); };
    cap.querySelector('[data-x]').onclick = cerrar;
    cap.querySelector('[data-man]').onclick = function () { var t = prompt('Escribí el código de la posición, del frente o el SKU'); if (t) listo(t.trim()); };
    var bp = cap.querySelector('[data-plano]'); if (bp) bp.onclick = function () { cerrar(); opc.plano(); };
    var nativo = function () {
      if (!vivo) return;
      det.detect(video).then(function (r) { if (r && r.length) listo(r[0].rawValue); else setTimeout(nativo, 120); }).catch(function () { setTimeout(nativo, 300); });
    };
    var conJs = function () {
      if (!vivo) return;
      if (video.readyState >= 2 && video.videoWidth) {
        var w = Math.min(960, video.videoWidth), h = Math.round(video.videoHeight * w / video.videoWidth);
        cv.width = w; cv.height = h; c2.drawImage(video, 0, 0, w, h);
        var d = c2.getImageData(0, 0, w, h), r = window.jsQR(d.data, w, h, { inversionAttempts: 'dontInvert' });
        if (r && r.data) return listo(r.data);
      }
      setTimeout(conJs, 180);
    };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { aviso('Este navegador no deja usar la cámara. Usá "Escribir el código".', 'err'); return; }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false }).then(function (s) {
      if (!vivo) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
      stream = s; video.srcObject = s; var pl = video.play(); if (pl && pl.catch) pl.catch(function () {});
      if ('BarcodeDetector' in window) {
        try { det = new window.BarcodeDetector({ formats: ['qr_code'] }); return nativo(); } catch (e) { /* sigue con jsQR */ }
      }
      cargarJsQR(conJs);
    }, function (e) { aviso('No pude abrir la cámara: ' + e.message + '. Revisá el permiso de cámara del navegador.', 'err'); });
  }
  // escanear una posición (con la opción de elegirla en el plano)
  function pedirPosicion(titulo, opciones, alElegir) {
    escanear(titulo, function (t) {
      var c = leerCodigo(t);
      if (!c || c.tipo !== 'pos' || !existe(c.k)) { aviso('Escaneá el cartel QR de una posición.', 'err'); return; }
      alElegir(c.k, true); // true: se escaneó el cartel (no se eligió en el plano)
    }, { plano: function () { elegirPosicion(titulo, opciones, alElegir); } });
  }
  function escanearAlgo() {
    escanear('Escaneá un frente de estiba o una posición', function (t) {
      var c = leerCodigo(t);
      if (!c) return aviso('Ese QR no es de LoToWarehouse.', 'err');
      if (c.tipo === 'pos') { if (!existe(c.k)) return aviso('Esa posición no está en el layout.', 'err'); return hojaPosicion(c.k, true); }
      if (c.tipo === 'estiba') return hojaEstiba(c);
      ir('buscar', { sku: c.s });
    });
  }
  // dónde está hoy ese pallet: lo registrado al escanearlo o, si no, las posiciones con ese SKU y vencimiento
  function hojaEstiba(e) {
    var item = { s: e.s, v: e.v, l: e.l };
    var pintar = function (reg) {
      reg = reg || {};
      var ing = reg.ing && reg.ing[e.n] ? deFb(reg.ing[e.n]) : '';
      var donde = todas().filter(function (x) { return itemsDe(x.k).some(function (i) { return i.s === e.s && (i.v || '') === (e.v || '') && +i.p > 0; }); }).map(function (x) { return x.k; });
      if (ing && donde.indexOf(ing) < 0) ing = '';
      var bloq = bloqueoDe(e.s, e.v), dB = bloq ? diasHasta(bloq) : null, peds = (ing || donde.length) ? pendientesPara(e.s) : [];
      var sugK = (reg.sug || []).map(deFb).filter(existe)[(e.n || 1) - 1] || '';
      var viejos = stockSku(e.s).filter(function (x) { return x.i.v && e.v && x.i.v < e.v; });
      var h = '<h2>' + esc(e.s) + ' · pallet ' + e.n + (e.N ? ' de ' + e.N : '') + '</h2><p class="sub">' + esc(desc(e.s)) + '</p>' +
        '<div style="margin:6px 0 4px"><div><b>' + vtoHtml(e.v) + '</b>' + (e.l ? ' · lote ' + esc(e.l) : '') +
        (bloq ? '<div class="sub">Bloqueo ' + esc(fdia(bloq)) + (dB < 0 ? ' · <b style="color:var(--rojo)">YA BLOQUEADO para despacho</b>' : dB <= 30 ? ' · <b style="color:var(--rojo)">en ' + dB + ' días</b>' : ' · en ' + dB + ' días') + '</div>' : '') +
        (reg.tr ? '<div class="sub">TR ' + esc(reg.tr) + (reg.planta ? ' · ' + esc(reg.planta) : '') + '</div>' : '') + '</div></div>' +
        (viejos.length ? '<div class="alerta"><b>FEFO:</b> hay ' + viejos.reduce(function (t, x) { return t + (+x.i.p || 0); }, 0) + ' pallets más viejos de este SKU (vto ' + esc(fdia(viejos[0].i.v)) + ' en ' + esc(nombre(viejos[0].k)) + '). Esos salen primero.</div>' : '') +
        (ing ? '<p class="sub">Este pallet está en <b>' + esc(nombre(ing)) + '</b>.</p>' : donde.length ? '<p class="sub">Hay pallets de este SKU y vencimiento en: ' + donde.slice(0, 4).map(function (k) { return '<b>' + esc(nombre(k)) + '</b>'; }).join(', ') + '</p>' : '<p class="sub">Todavía no está ubicado en el depósito.</p>') +
        '<p class="sub" style="margin:12px 0 6px"><b>¿Qué querés hacer con este pallet?</b></p><div class="acciones">' +
        (!ing && permite('guardar') ? '<button class="btn prim" data-a="guardar">Guardarlo en una posición' + (sugK ? '<small>Sugerida: ' + esc(nombre(sugK)) + '</small>' : '') + '</button>' : '') +
        (permite('tareas') ? peds : []).map(function (p) { return '<button class="btn ' + (ing ? 'prim' : 'sec') + '" data-ped="' + p.id + '">Llevarlo a ' + esc(nombre(deFb(p.k))) + '<small>Pedido de ' + esc(p.nom || p.u) + ' · ' + haceMin(p.t) + '</small></button>'; }).join('') +
        ((ing || donde.length) && permite('mover') ? '<button class="btn ' + (ing && !peds.length ? 'prim' : 'sec') + '" data-a="mover">Moverlo a otra posición<small>Rotar o reubicar: escaneás el destino</small></button>' : '') +
        ((ing || donde.length) && !peds.length && permite('abast') ? '<button class="btn sec" data-a="cancha">Llevarlo a una cancha<small>Reponer un frente de picking</small></button>' : '') +
        ((ing || donde.length) ? '<button class="btn sec" data-a="mapa">Ver en el plano</button>' : '') + '<button class="btn sec" data-a="cerrar">Cerrar</button></div>';
      abrirHoja(h);
      var sug = (reg.sug || []).map(deFb).filter(existe);
      var opc = { sku: e.s, sugeridas: sug.length ? sug.concat(destinosPara(e.s)) : destinosPara(e.s) };
      var g = $hoja.querySelector('[data-a=guardar]');
      if (g) g.onclick = function () {
        pedirPosicion('¿Dónde dejás el pallet ' + e.n + '?', opc, function (k) {
          ingresar([{ k: k, n: 1 }], item, { estiba: e.id, pal: e.n }).then(function () {
            marcarEstiba(e, k);
            aviso('Pallet ' + e.n + (e.N ? '/' + e.N : '') + ' (' + e.s + ') guardado en ' + nombre(k) + (catDe(k) && catDe(k) !== claseEst(e.s) && claseEst(e.s) ? ' (es clase ' + claseEst(e.s) + ' y la posición es ' + catDe(k) + ')' : ''), 'ok');
          }, function (x) { aviso(x.message, 'err'); });
        });
      };
      var mv = $hoja.querySelector('[data-a=mover]');
      if (mv) mv.onclick = function () {
        var de = ing || donde[0];
        pedirPosicion('¿A dónde movés el pallet ' + e.n + '?', opc, function (a) {
          mover(de, a, item, 1).then(function () { marcarEstiba(e, a); aviso('Movido de ' + nombre(de) + ' a ' + nombre(a) + '.', 'ok'); }, function (x) { aviso(x.message, 'err'); });
        });
      };
      var mp = $hoja.querySelector('[data-a=mapa]'); if (mp) mp.onclick = function () { ir('mapa', { ver: ing || donde[0], marcar: e.s }); };
      $hoja.querySelectorAll('[data-ped]').forEach(function (b) { b.onclick = function () { cerrarHoja(); cumplirPedido(pedidos[b.dataset.ped], { de: ing || donde[0], item: { s: e.s, v: e.v, l: e.l, estiba: e.id, pal: e.n } }); }; });
      var ca = $hoja.querySelector('[data-a=cancha]');
      if (ca) ca.onclick = function () {
        var de = ing || donde[0];
        pedirPosicion('Escaneá el cartel del frente de la cancha', { sku: e.s, filtro: function (k) { return esCancha(k); } }, function (a) {
          if (!esCancha(a)) return aviso('Ese cartel no es de una cancha.', 'err');
          mover(de, a, item, 1, 'abast').then(function () { marcarEstiba(e, a); aviso('Pallet llevado a ' + nombre(a) + '.', 'ok'); }, function (x) { aviso(x.message, 'err'); });
        });
      };
      $hoja.querySelector('[data-a=cerrar]').onclick = cerrarHoja;
    };
    pintar(estibasLoc[e.id]);
    if (fb && fb.sesion()) fb.get('deposito/estibas/' + e.id).then(function (r) { if (r) { var loc = estibasLoc[e.id] || {}; r.ing = Object.assign({}, r.ing || {}, loc.ing || {}); estibasLoc[e.id] = r; if (!$hoja.hidden) pintar(r); } }).catch(function () {});
  }
  var estibasLoc = {};
  function claseEst(s) { var a = abcPub && abcPub.articulos[String(s)]; return a ? a.e || '' : ''; }
  function marcarEstiba(e, k) {
    var r = estibasLoc[e.id] || (estibasLoc[e.id] = {}); r.ing = r.ing || {}; r.ing[e.n] = aFb(k);
    if (fb && fb.sesion()) { var u = {}; u[e.n] = aFb(k); fb.encolar('patch', 'deposito/estibas/' + e.id + '/ing', u); }
  }
  // clase ABC de estibas (la publica el Tablero Depósito), para avisar si se guarda en una zona que no le corresponde
  var abcPub = leer('ldDepAbcProd', null);
  fetch('https://firestore.googleapis.com/v1/projects/planificador-logistica-total/databases/(default)/documents/deposito_publico/abc_vigente', { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { if (j && j.fields && j.fields.json) { abcPub = JSON.parse(j.fields.json.stringValue); guardar('ldDepAbcProd', { mes: abcPub.mes, generado: abcPub.generado, articulos: abcPub.articulos }); } }).catch(function () {});

  // ---------- Reposición de canchas: el pickero pide, el autoelevador lleva ----------
  // deposito/pedidos/{día}/{id} = { id, k (frente, con ~), s, n, t, u, nom, est: pend|curso|hecho|cancel, uk, tk, th, de, v }
  var pedidos = {}, pedVistos = leer('ldDepPedVistos', {}), tPedidos = null, antesFirma = '';
  function listaPedidos(est) { return Object.keys(pedidos).map(function (id) { return pedidos[id]; }).filter(function (p) { return !est || est.indexOf(p.est) >= 0; }).sort(function (a, b) { return a.t - b.t; }); }
  function pendientesPara(s) { return listaPedidos(['pend', 'curso']).filter(function (p) { return !s || p.s === s; }); }
  function traerPedidos(avisar) {
    if (!fb || !fb.sesion()) return;
    fb.get('deposito/pedidos/' + HOY).then(function (v) {
      var antes = pedidos; pedidos = v || {};
      Object.keys(antes).forEach(function (id) { var a = antes[id]; if (a.local || (a._m && Date.now() - a._m < 90000)) pedidos[id] = Object.assign({}, pedidos[id] || {}, a); });
      var nuevos = listaPedidos(['pend']).filter(function (p) { return !pedVistos[p.id] && p.u !== usuario(); });
      var llegaron = listaPedidos(['llego']).filter(function (p) { return p.u === usuario() && !pedVistos[p.id + 'L']; });
      if (avisar && nuevos.length) {
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        var p = nuevos[nuevos.length - 1];
        aviso('Te pidieron ' + p.s + ' (' + desc(p.s) + ') para ' + nombre(deFb(p.k)) + '. Mirá Tareas del autoelevador.', 'ok');
      } else if (avisar && llegaron.length) {
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        var q = llegaron[llegaron.length - 1];
        aviso('Llegó ' + q.s + ' a ' + nombre(deFb(q.k)) + '. Confirmalo escaneando el cartel y el pallet.', 'ok');
      }
      nuevos.forEach(function (p) { pedVistos[p.id] = 1; }); llegaron.forEach(function (p) { pedVistos[p.id + 'L'] = 1; }); guardar('ldDepPedVistos', pedVistos);
      var firma = JSON.stringify(listaPedidos().map(function (p) { return [p.id, p.est, p.uk || '']; }));
      if (pantalla === 'inicio') pintarBadge();
      else if ((pantalla === 'abastecer' || pantalla === 'tareas') && firma !== antesFirma && $hoja.hidden && !document.activeElement.matches('input')) render();
      antesFirma = firma;
    }).catch(function () {});
  }
  function vigilarPedidos() { clearInterval(tPedidos); traerPedidos(false); tPedidos = setInterval(function () { if (!document.hidden) traerPedidos(true); }, 12000); }
  // ingresos de planta con pallets sin ubicar: se revisan cada 30 s (y al abrir Inicio o Tareas) para que al
  // autoelevadorista le aparezcan solos, sin tener que salir y volver a entrar a la pantalla.
  var ingPend = 0, firmaIng = '';
  function revisarIngresos() {
    if (!fb || !fb.sesion() || !listo) return;
    estibasPendientes(function (lista) {
      lista = lista.filter(function (r) { return tareasDe(r).length; });
      var firma = lista.map(function (r) { return r.id + ':' + tareasDe(r).length; }).join(',');
      ingPend = lista.length; pintarBadge();
      if (firma !== firmaIng) { var antes = firmaIng; firmaIng = firma; if (antes && pantalla === 'tareas' && $hoja.hidden) render(); }
    });
  }
  setInterval(function () { if (!document.hidden && (pantalla === 'inicio' || pantalla === 'tareas')) revisarIngresos(); }, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && (pantalla === 'inicio' || pantalla === 'tareas')) revisarIngresos(); });
  function pintarBadge() {
    var b = document.getElementById('bdg-ped'), n = pendientesPara().length + ingPend; if (b) { b.textContent = n; b.hidden = !n; }
    var c = document.getElementById('bdg-conf'), m = aConfirmar().length; if (c) { c.textContent = m; c.hidden = !m; }
  }
  // pedidos del pickero que ya llevó el autoelevador (o están en camino) y falta confirmar con el escaneo
  function aConfirmar() { return listaPedidos(['curso', 'llego']).filter(function (p) { return p.u === usuario(); }); }
  // origen FEFO para un pedido: el pallet que vence primero fuera de las canchas, descontando lo que ya reservaron otros pedidos
  function origenPedido(p) {
    var res = {};
    listaPedidos(['curso', 'llego']).forEach(function (q) { if (q.id !== p.id && q.de) { var kk = deFb(q.de) + '#' + q.s + '#' + (q.v || ''); res[kk] = (res[kk] || 0) + (+q.n || 1); } });
    return mejorOrigen(p.s, res);
  }
  // Pallets que el autoelevador saca sin mover nada: en piso, el de arriba de la primera posición ocupada de cada
  // carril (desde la calle); en rack, el de arriba de cada posición. Ordenados por vencimiento (FEFO).
  function accesibles(s) {
    var r = [];
    bloques().forEach(function (b) {
      if (b.tipo === 'cancha') return;
      var cols = {}; celdas(b).forEach(function (x) { (cols[x.c] = cols[x.c] || []).push(x); });
      Object.keys(cols).forEach(function (c) {
        var carril = cols[c].sort(function (p, q) { return p.f - q.f; }).filter(function (x) { return palDe(x.k) > 0; });
        (b.tipo === 'rack' ? carril : carril.slice(0, 1)).forEach(function (x) {
          var it = itemsDe(x.k).filter(function (i) { return +i.p > 0; }), arriba = it[it.length - 1];
          if (arriba && arriba.s === s) r.push({ k: x.k, i: arriba });
        });
      });
    });
    return r.sort(function (a, b) { return (a.i.v || '9999') < (b.i.v || '9999') ? -1 : (a.i.v || '9999') > (b.i.v || '9999') ? 1 : 0; });
  }
  // de dónde sacar un SKU: el accesible que vence primero (descontando lo reservado por otros pedidos). Solo si no
  // hay ninguno accesible se cae al que vence primero aunque esté tapado (y la tarea avisa qué bajar antes).
  function mejorOrigen(s, res) {
    res = res || {};
    var hay = function (o) { return (+o.i.p || 0) - (res[o.k + '#' + s + '#' + (o.i.v || '')] || 0) > 0; };
    return accesibles(s).filter(hay)[0] || origenesDe(s).filter(hay)[0] || null;
  }
  // aviso FEFO: hay pallets más viejos que el elegido pero tapados (quedaron mal estibados)
  function tapadosMasViejos(s, o) {
    if (!o || !o.i.v) return null;
    return origenesDe(s).filter(function (x) { return x.i.v && x.i.v < o.i.v; })[0] || null;
  }
  function guardarPedido(p) { p._m = Date.now(); pedidos[p.id] = p; if (fb && fb.sesion()) fb.encolar('put', 'deposito/pedidos/' + HOY + '/' + p.id, p); else p.local = 1; }
  function cambiarPedido(p, cambios) { Object.assign(p, cambios); p._m = Date.now(); pedidos[p.id] = p; if (fb && fb.sesion()) fb.encolar('patch', 'deposito/pedidos/' + HOY + '/' + p.id, cambios); }
  // en qué nivel de la pila está el pallet a sacar (el más alto de ese SKU y vencimiento) y cuántos tiene encima
  function nivelTxt(k, s, v) {
    var b = bloqueDe(k); if (!b) return '';
    var nv = U.niveles(itemsDe(k), (pos[k] && pos[k].ap) || b.apil, b.prof || 1), i = -1;
    nv.forEach(function (x, j) { if (x.s === s && (x.v || '') === (v || '')) i = j; });
    if (i < 0) return '';
    var x = nv[i], encima = nv.filter(function (y, j) { return j > i && y.pila === x.pila; }).length;
    return ' (<b>' + esc(x.txt.toLowerCase()) + '</b>' + (encima ? ', <b style="color:var(--rojo)">tiene ' + encima + ' encima: bajalos primero</b>' : '') + ')';
  }
  function origenesDe(s) { return stockSku(s).filter(function (o) { return !esCancha(o.k); }); }
  function haceMin(t) { var m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'recién' : m < 60 ? 'hace ' + m + ' min' : 'hace ' + Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; }
  // pickero: escanea el frente vacío y dice qué SKU necesita
  function hojaPedir(k, escaneado) {
    var s0 = asig[k] || skuDeFrente(k) || '', yaPedido = pendientesPara().filter(function (p) { return deFb(p.k) === k; })[0];
    var llegando = listaPedidos(['curso', 'llego']).filter(function (p) { return deFb(p.k) === k; }).sort(function (a, b) { return a.est === 'llego' ? -1 : 1; })[0];
    abrirHoja('<h2>Pedir reposición</h2><p class="sub">' + esc(nombre(k)) + ' · tiene ' + palDe(k) + ' de ' + capDe(k) + ' pallets</p>' +
      (yaPedido ? '<div class="alerta">Ya hay un pedido de ' + esc(yaPedido.s) + ' para este frente (' + haceMin(yaPedido.t) + ', ' + (yaPedido.est === 'curso' ? 'lo está llevando ' + esc(yaPedido.uk) : 'pendiente') + ').</div>' : '') +
      (llegando ? '<div class="tarj"><b>' + (llegando.est === 'llego' ? 'Ya te dejaron ' : 'Está en camino ') + esc(llegando.s) + '</b> · ' + esc(desc(llegando.s)) +
        '<button class="btn prim" id="pd-conf" style="margin-top:8px">Confirmar llegada<small>Paso 2 de 2: escaneá el QR del pallet</small></button>' +
        '<button class="btn sec peq" id="pd-otro" style="margin-top:8px">Pedir otro SKU para este frente</button></div><div id="pd-form" hidden>' : '<div id="pd-form">') +
      '<label class="campo">¿Qué SKU necesitás?<input id="pd-s" inputmode="numeric" value="' + esc(s0) + '" list="pd-dl"></label><datalist id="pd-dl">' + (s0 ? '<option value="' + esc(s0) + '">' + esc(desc(s0)) + '</option>' : '') + '</datalist>' +
      '<p class="sub chico" id="pd-d">' + esc(s0 ? desc(s0) : '') + '</p>' +
      '<label class="campo">Pallets<input id="pd-n" type="number" inputmode="numeric" min="1" value="1"></label>' +
      '<p class="sub chico" id="pd-o"></p>' +
      '<button class="btn prim" id="pd-ok">Enviar pedido al autoelevador</button></div><button class="btn sec" id="pd-x" style="margin-top:8px">Cancelar</button>');
    var po = document.getElementById('pd-otro'); if (po) po.onclick = function () { document.getElementById('pd-form').hidden = false; po.hidden = true; };
    var inp = document.getElementById('pd-s'), info = function () {
      var s = inp.value.trim(), o = s ? origenesDe(s) : [];
      document.getElementById('pd-d').textContent = s ? desc(s) || 'SKU sin descripción' : '';
      document.getElementById('pd-o').innerHTML = !s ? '' : o.length ? 'Hay ' + o.reduce(function (t, x) { return t + (+x.i.p || 0); }, 0) + ' pallets en el depósito. El autoelevador va a sacar el de ' + esc(nombre(mejorOrigen(s).k)) + ' (' + vtoHtml(mejorOrigen(s).i.v) + ').' : '<b style="color:var(--rojo)">No hay stock de este SKU en el depósito.</b> El pedido igual queda registrado.';
    };
    inp.oninput = info; info();
    var pc = document.getElementById('pd-conf'); if (pc) pc.onclick = function () { cerrarHoja(); confirmarLlegada(llegando, escaneado ? k : null); };
    document.getElementById('pd-x').onclick = cerrarHoja;
    document.getElementById('pd-ok').onclick = function () {
      var s = inp.value.trim(); if (!s) return aviso('Poné el SKU.', 'err');
      var p = { id: 'P' + Date.now().toString(36).toUpperCase(), k: aFb(k), s: s, n: Math.max(1, Math.round(+document.getElementById('pd-n').value || 1)), t: Date.now(), u: usuario(), nom: yo && yo.nombre ? yo.nombre : usuario(), est: 'pend' };
      guardarPedido(p); pedVistos[p.id] = 1; guardar('ldDepPedVistos', pedVistos); cerrarHoja();
      aviso('Pedido enviado: ' + s + ' para ' + nombre(k) + '. Le llega al autoelevador.', 'ok');
      if (pantalla === 'abastecer') render(); else ir('abastecer');
    };
  }
  // autoelevador: no escanea nada. El sistema le dice de dónde sacar (FEFO) y a qué frente llevarlo; él solo avisa "lo dejé".
  function tomarPedido(p) {
    var o = origenPedido(p);
    cambiarPedido(p, { est: 'curso', uk: usuario(), tk: Date.now(), de: o ? aFb(o.k) : '', v: o ? o.i.v || '' : '', l: o ? o.i.l || '' : '' });
  }
  function otroOrigen(p) {
    elegirPosicion('¿De dónde sacás el ' + p.s + '?', { sku: p.s, sugeridas: origenesDe(p.s).map(function (o) { return o.k; }), filtro: function (k) { return !esCancha(k) && itemsDe(k).some(function (i) { return i.s === p.s && +i.p > 0; }); } }, function (k) {
      var it = itemsDe(k).filter(function (i) { return i.s === p.s && +i.p > 0; }).sort(function (a, b) { return (a.v || '9') < (b.v || '9') ? -1 : 1; })[0];
      cambiarPedido(p, { est: 'curso', uk: usuario(), tk: p.tk || Date.now(), de: aFb(k), v: it.v || '', l: it.l || '' }); render();
    });
  }
  // pickero, siempre en el mismo orden: paso 1, el cartel QR del frente (obligatorio); paso 2, el QR del pallet que
  // llegó. Si el pallet es stock viejo sin frente con QR, en el paso 2 confirma mirando la etiqueta (solo si ese
  // pallet no tiene un frente con QR registrado). Recién ahí se mueve el stock y se libera la posición de origen.
  function confirmarLlegada(p, yaK) {
    var destino = deFb(p.k), n = +p.n || 1;
    var conPallet = function (item, reg) {
      var ing = reg && reg.ing && reg.ing[item.pal] ? deFb(reg.ing[item.pal]) : '';
      var tiene = function (k) { return k && itemsDe(k).some(function (i) { return i.s === item.s && (!item.v || (i.v || '') === item.v) && +i.p > 0; }); };
      var de = [ing, p.de ? deFb(p.de) : ''].filter(function (k) { return k !== destino && tiene(k); })[0] ||
        (origenesDe(item.s).filter(function (o) { return !item.v || (o.i.v || '') === item.v; })[0] || {}).k || (p.de ? deFb(p.de) : '');
      if (!de) return aviso('No encuentro de qué posición salió ese pallet. Avisale al autoelevador.', 'err');
      if (!item.v) { var it0 = itemsDe(de).filter(function (i) { return i.s === item.s; }).sort(function (a, b) { return (a.v || '9') < (b.v || '9') ? -1 : 1; })[0]; if (it0) { item.v = it0.v; item.l = it0.l; } }
      var hay = itemsDe(de).filter(function (i) { return i.s === item.s && (i.v || '') === (item.v || ''); }).reduce(function (t, i) { return t + (+i.p || 0); }, 0);
      mover(de, destino, item, Math.max(1, Math.min(n, hay || 1)), 'abast').then(function () {
        cambiarPedido(p, { est: 'hecho', th: Date.now(), de: aFb(de), v: item.v || '', a: aFb(destino), uc: usuario(), qr: item.estiba ? 1 : 0 });
        if (item.estiba) marcarEstiba({ id: item.estiba, n: item.pal }, destino);
        aviso('Confirmado: ' + p.s + ' en ' + nombre(destino) + '. Se liberó ' + nombre(de) + '.', 'ok'); render();
      }, function (x) { aviso(x.message, 'err'); });
    };
    // ¿el pallet que salió tiene frente con QR? (una estiba registrada con ese SKU y vencimiento guardada en el origen)
    var conQR = !!p.de && Object.keys(estibasLoc).some(function (id) {
      var e = estibasLoc[id]; if (!e || e.s !== p.s || (p.v && (e.v || '') !== p.v)) return false;
      return Object.keys(e.ing || {}).some(function (j) { return e.ing[j] === p.de; });
    });
    var sinQR = function () {
      abrirHoja('<h2>Paso 2 de 2 · Pallet sin QR</h2><p class="sub">Stock viejo, sin frente de estiba.</p><p>Mirá la etiqueta del pallet. ¿Es <b>' + esc(p.s) + '</b> · ' + esc(desc(p.s)) + (p.v ? ' con ' + vtoHtml(p.v) : '') + '?</p>' +
        '<p class="sub chico">Llega a <b>' + esc(nombre(destino)) + '</b>' + (p.de ? ', sacado de <b>' + esc(nombre(deFb(p.de))) + '</b>' : '') + '.</p>' +
        '<button class="btn prim" id="cl-si">Sí, es ese producto</button><button class="btn sec" id="cl-no" style="margin-top:8px">No, es otro (cancelar)</button>');
      document.getElementById('cl-si').onclick = function () { cerrarHoja(); conPallet({ s: p.s, v: p.v || '', l: p.l || '' }, null); };
      document.getElementById('cl-no').onclick = function () { cerrarHoja(); aviso('No se confirmó. Avisale al autoelevador que trajo otro producto.', 'err'); };
    };
    var pallet = function () {
      escanear('Paso 2 de 2 · Escaneá el QR del pallet que llegó (' + p.s + ')', function (t) {
        var c = leerCodigo(t);
        if (!c || c.tipo !== 'estiba') return aviso('Eso no es el QR de un pallet. Escaneá el frente de estiba pegado en el pallet.', 'err');
        if (c.s !== p.s) return aviso('Ese pallet es ' + c.s + ' (' + desc(c.s) + ') y pediste ' + p.s + '. No se confirma.', 'err');
        var item = { s: c.s, v: c.v, l: c.l, estiba: c.id, pal: c.n };
        if (estibasLoc[c.id] || !fb || !fb.sesion()) return conPallet(item, estibasLoc[c.id]);
        fb.get('deposito/estibas/' + c.id).then(function (r) { if (r) estibasLoc[c.id] = r; conPallet(item, r); }, function () { conPallet(item, null); });
      }, conQR ? {} : { plano: sinQR, planoTxt: 'Este pallet no tiene QR (stock viejo)' });
    };
    if (yaK) { if (yaK !== destino) return aviso('Ese cartel es ' + nombre(yaK) + ' y el pedido es para ' + nombre(destino) + '.', 'err'); return pallet(); }
    escanear('Paso 1 de 2 · Escaneá el cartel QR de ' + nombre(destino), function (t) {
      var c = leerCodigo(t);
      if (!c || c.tipo !== 'pos') return aviso('Primero el cartel QR de la posición (' + nombre(destino) + '), después el pallet.', 'err');
      if (c.k !== destino) return aviso('Ese cartel es ' + nombre(c.k) + ' y el pedido es para ' + nombre(destino) + '. Escaneá el frente correcto.', 'err');
      pallet();
    });
  }
  // compatibilidad: desde el frente de un pallet escaneado (hojaEstiba) se cumple el pedido moviendo ese pallet
  function cumplirPedido(p, pre) {
    if (!pre || !pre.de) return tomarPedido(p);
    cambiarPedido(p, { est: 'curso', uk: usuario(), tk: Date.now(), de: aFb(pre.de), v: pre.item.v || '', l: pre.item.l || '' });
    aviso('Llevalo a ' + nombre(deFb(p.k)) + '. El pickero lo confirma al recibirlo.', 'ok');
  }

  // ---------- Tareas del autoelevador: reposiciones pedidas + ingresos de planta (sin escanear) ----------
  function pTareas() {
    var pend = listaPedidos(['pend', 'curso', 'llego']);
    var tarjPed = function (p) {
      var k = deFb(p.k), mio = p.uk === usuario();
      var o = p.est === 'pend' ? origenPedido(p) : p.de ? { k: deFb(p.de), i: { v: p.v } } : null;
      var tap = o && p.est === 'pend' ? tapadosMasViejos(p.s, o) : null;
      var paso = o ? 'Sacá de <b>' + esc(nombre(o.k)) + '</b> el pallet ' + (o.i.v ? 'que vence ' + vtoHtml(o.i.v) : '') + nivelTxt(o.k, p.s, o.i.v) + ' y llevalo a <b>' + esc(nombre(k)) + '</b>' +
        (tap ? '<div class="sub chico" style="color:#B7791F">Ojo: en ' + esc(nombre(tap.k)) + ' hay pallets más viejos (' + vtoHtml(tap.i.v) + ') tapados. Avisale al líder para reacomodar ese carril.</div>' : '') : '<b style="color:var(--rojo)">Sin stock de este SKU fuera de las canchas.</b>';
      var est = p.est === 'llego' ? '<b>Lo dejaste: falta que el pickero confirme</b>' : p.est === 'curso' ? '<b>' + (mio ? 'Lo estás llevando' : 'Lo lleva ' + esc(p.uk)) + '</b>' : 'Pendiente · pidió ' + esc(p.nom || p.u) + ' ' + haceMin(p.t);
      return '<div class="pend"><div><b>' + esc(p.s) + '</b> · ' + esc(desc(p.s)) + (p.n > 1 ? ' · <b>' + p.n + ' pallets</b>' : '') + '<br><span class="sub chico">' + est + '</span><div class="paso-t">' + paso + '</div></div>' +
        '<div class="fila" style="margin-top:6px">' +
        (p.est === 'pend' ? '<button class="btn prim peq" data-tomar="' + p.id + '">Lo llevo</button>' : '') +
        (p.est === 'curso' && (mio || !p.uk) ? '<button class="btn prim peq" data-dejado="' + p.id + '">Listo, lo dejé</button><button class="btn sec peq" data-otro="' + p.id + '">Otro origen</button><button class="btn sec peq" data-soltar="' + p.id + '">Soltar</button>' : '') +
        '</div></div>';
    };
    var h = barra('Tareas del autoelevador', true) + '<div class="cuerpo">' +
      '<div class="tarj"><h2>Reposición de canchas</h2><p class="sub chico">No hace falta escanear: el sistema te dice qué pallet sacar (el que vence primero) y a qué frente llevarlo. El pickero confirma al recibirlo y ahí se libera la posición.</p>' +
      (pend.length ? pend.map(tarjPed).join('') : '<p class="vacio">No hay pedidos de reposición.</p>') + '</div>' +
      '<div class="tarj"><h2>Ingresos de planta para ubicar</h2><p class="sub chico">Cada pallet se guarda del fondo hacia la calle. Si hace falta reacomodar un carril para cumplir FEFO, aparece como una sola tarea con los pasos en orden. Tocá "Hecho" en cada tarea o "Hacer todo".</p><div id="t-ing"><p class="sub">Cargando…</p></div></div>' +
      '</div>';
    $app.innerHTML = h;
    $app.querySelectorAll('[data-tomar]').forEach(function (b) { b.onclick = function () { tomarPedido(pedidos[b.dataset.tomar]); render(); }; });
    $app.querySelectorAll('[data-dejado]').forEach(function (b) { b.onclick = function () { cambiarPedido(pedidos[b.dataset.dejado], { est: 'llego', tl: Date.now(), uk: usuario() }); aviso('Avisado: el pickero tiene que confirmar la llegada.', 'ok'); render(); }; });
    $app.querySelectorAll('[data-otro]').forEach(function (b) { b.onclick = function () { otroOrigen(pedidos[b.dataset.otro]); }; });
    $app.querySelectorAll('[data-soltar]').forEach(function (b) { b.onclick = function () { cambiarPedido(pedidos[b.dataset.soltar], { est: 'pend', uk: '', de: '', v: '', l: '' }); render(); }; });
    estibasPendientes(function (lista) {
      var caja = document.getElementById('t-ing'); if (!caja) return;
      lista = lista.filter(function (r) { return tareasDe(r).length; });
      if (!lista.length) { caja.innerHTML = '<p class="vacio">No hay ingresos para ubicar.</p>'; return; }
      caja.innerHTML = lista.map(function (r) {
        var ts = tareasDe(r);
        return '<div class="pend"><div><b>' + esc(r.s) + '</b> · ' + esc(desc(r.s)) + '<br><span class="sub chico">' + r.n + ' pallets · ' + vtoHtml(r.v) + (r.tr ? ' · TR ' + esc(r.tr) : '') + (r.verif ? ' · verificó ' + esc(r.verif) : '') + '</span></div>' +
          '<ol class="tareas">' + ts.map(function (t, j) {
            return '<li><span>' + t.txt + '</span><span class="fila"><button class="btn prim peq" data-hecho="' + esc(r.id) + '|' + j + '">Hecho</button>' + (t.tipo === 'ubicar' ? '<button class="btn sec peq" data-cambia="' + esc(r.id) + '|' + j + '">Otra posición</button>' : '') + '</span></li>';
          }).join('') + '</ol>' +
          (ts.length > 1 ? '<button class="btn sec peq" data-todo="' + esc(r.id) + '">Hacer todo (' + ts.length + ' pasos)</button>' : '') + '</div>';
      }).join('');
      var paso = function (b, attr) { var x = b.dataset[attr].split('|'), r = estibasLoc[x[0]]; return { r: r, t: tareasDe(r)[+x[1]] }; };
      caja.querySelectorAll('[data-hecho]').forEach(function (b) { b.onclick = function () { var q = paso(b, 'hecho'); b.disabled = true; hacerTarea(q.r, q.t).then(function () { render(); }, function (x) { b.disabled = false; aviso(x.message, 'err'); }); }; });
      caja.querySelectorAll('[data-cambia]').forEach(function (b) { b.onclick = function () {
        var q = paso(b, 'cambia');
        elegirPosicion('¿Dónde dejás el pallet ' + q.t.pal + '?', { sku: q.r.s, sugeridas: destinosPara(q.r.s) }, function (k) { q.t.a = k; hacerTarea(q.r, q.t).then(function () { render(); }, function (x) { aviso(x.message, 'err'); }); });
      }; });
      caja.querySelectorAll('[data-todo]').forEach(function (b) { b.onclick = function () {
        var r = estibasLoc[b.dataset.todo], ts = tareasDe(r), i = 0; b.disabled = true;
        var sig = function () { if (i >= ts.length) { aviso('Ingreso ' + r.s + ' completo.', 'ok'); return render(); } hacerTarea(r, ts[i++]).then(sig, function (x) { aviso(x.message, 'err'); render(); }); };
        sig();
      }; });
    });
  }
  // pasos pendientes de una estiba: reacomodo FEFO (una sola tarea con sus pasos en orden), movimientos FEFO sueltos
  // (estibas viejas) y pallets sin ubicar (con su posición sugerida, del fondo a la calle)
  function tareasDe(r) {
    if (!r) return [];
    var ts = [], ok = r.movOk || {}, sug = (r.sug || []).map(deFb), faltan = faltanDe(r);
    var reac = U.reacConv(r.reac, deFb);
    if (reac.length) {
      // los pallets nuevos que van a los carriles reacomodados se guardan dentro de la misma tarea
      var cupo = {}; reac.forEach(function (x) { x.poner.forEach(function (z) { if (z.nuevo) cupo[z.k] = (cupo[z.k] || 0) + z.n; }); });
      var pals = []; faltan = faltan.filter(function (n) { var k = sug[n - 1]; if (k && cupo[k] > 0) { cupo[k]--; pals.push({ pal: n, a: k }); return false; } return true; });
      var movs = (r.mov || []).map(function (m, i) { return { i: i, de: deFb(m.de), a: deFb(m.a), n: +m.n || 1, v: m.v || '', l: m.l || '' }; }).filter(function (m) { return !ok[m.i]; });
      if (movs.length || pals.length) {
        var pasos = []; reac.forEach(function (x) { pasos = pasos.concat(U.pasosReac(layout.bloques, x)); });
        ts.push({ tipo: 'reac', movs: movs, pals: pals, txt: '<b>Reacomodar el carril para cumplir FEFO</b> (lo nuevo al fondo, lo viejo adelante). Hacelo en este orden y tocá "Hecho" al terminar:' +
          '<ol class="pasos-reac">' + pasos.map(function (p) { return '<li class="p-' + p.t + '">' + esc(p.txt) + '</li>'; }).join('') + '</ol>' });
      }
    } else (r.mov || []).forEach(function (m, i) {
      if (ok[i]) return;
      ts.push({ tipo: 'mov', i: i, de: deFb(m.de), a: deFb(m.a), n: +m.n || 1, v: m.v || '', txt: 'Mover ' + (+m.n || 1) + ' pallet' + ((+m.n || 1) > 1 ? 's' : '') + ' de ' + esc(r.s) + (m.v ? ' (' + vtoHtml(m.v) + ')' : '') + ' de <b>' + esc(nombre(deFb(m.de))) + '</b> a <b>' + esc(nombre(deFb(m.a))) + '</b>' });
    });
    var encima = {}; // pallets que ya van a esa posición en esta misma lista, para saber en qué nivel queda cada uno
    faltan.forEach(function (n) {
      var k = sug[n - 1] && existe(sug[n - 1]) ? sug[n - 1] : (destinosPara(r.s)[0] || '');
      var niv = k ? nivelNuevo(k, encima[k] || 0) : '';
      if (k) encima[k] = (encima[k] || 0) + 1;
      ts.push({ tipo: 'ubicar', pal: n, a: k, txt: 'Guardar el pallet <b>' + n + '/' + r.n + '</b> en <b>' + (k ? esc(nombre(k)) : 'elegí una posición') + '</b>' + (niv ? ' · <b>' + niv + '</b>' : '') });
    });
    return ts;
  }
  function movOk(r, i) {
    r.movOk = r.movOk || {}; r.movOk[i] = usuario();
    if (fb && fb.sesion()) { var u = {}; u[i] = usuario(); fb.encolar('patch', 'deposito/estibas/' + r.id + '/movOk', u); }
  }
  function hacerTarea(r, t) {
    if (t.tipo === 'mov') return mover(t.de, t.a, { s: r.s, v: t.v }, t.n, 'mover').then(function () { movOk(r, t.i); });
    if (t.tipo === 'reac') {
      // el stock se actualiza recién cuando terminó todo el reacomodo; cada paso queda marcado por si se corta
      var cola = t.movs.map(function (m) { return function () { return mover(m.de, m.a, { s: r.s, v: m.v, l: m.l }, m.n, 'mover').then(function () { movOk(r, m.i); }); }; })
        .concat(t.pals.map(function (x) { return function () { return ingresar([{ k: x.a, n: 1 }], { s: r.s, v: r.v || '', l: r.l || '' }, { estiba: r.id, pal: x.pal }).then(function () { marcarEstiba({ id: r.id, n: x.pal }, x.a); }); }; }));
      return cola.reduce(function (pr, f) { return pr.then(f); }, Promise.resolve());
    }
    if (!t.a) return Promise.reject(new Error('Elegí dónde dejás el pallet ' + t.pal + ' ("Otra posición").'));
    return ingresar([{ k: t.a, n: 1 }], { s: r.s, v: r.v || '', l: r.l || '' }, { estiba: r.id, pal: t.pal }).then(function () { marcarEstiba({ id: r.id, n: t.pal }, t.a); });
  }
  // pickero: pide reposición escaneando el cartel del frente y confirma la llegada escaneando cartel + pallet
  function pReposicion() {
    if (ctx.tab === 'llevar') return ir('tareas');
    var mios = listaPedidos().filter(function (p) { return p.u === usuario(); }).reverse(), conf = aConfirmar();
    var est = { pend: 'Pendiente (todavía nadie lo tomó)', curso: 'En camino', llego: 'Lo dejaron en el frente', hecho: 'Confirmado', cancel: 'Cancelado' };
    var h = barra('Reposición de canchas', true) + '<div class="cuerpo">' +
      '<button class="mbtn ancho prim" id="rp-scan">' + ICON.scan + '<div><b>Escanear el frente a reponer</b><span>Cartel QR de la posición y después el SKU que necesitás</span></div></button>' +
      (conf.length ? '<div class="tarj"><h2>Para confirmar</h2><p class="sub chico">Cuando el pallet esté en el frente, escaneá el cartel y el frente del pallet. Recién ahí se mueve el stock y se libera la posición de donde salió.</p>' +
        conf.map(function (p) {
          return '<div class="pend"><div><b>' + esc(p.s) + '</b> · ' + esc(desc(p.s)) + ' → <b>' + esc(nombre(deFb(p.k))) + '</b><br><span class="sub chico">' + est[p.est] + (p.uk ? ' · ' + esc(p.uk) : '') + (p.de ? ' · sale de ' + esc(nombre(deFb(p.de))) : '') + '</span></div>' +
            '<div class="fila" style="margin-top:6px"><button class="btn ' + (p.est === 'llego' ? 'prim' : 'sec') + ' peq" data-conf="' + p.id + '">Confirmar llegada</button></div></div>';
        }).join('') + '</div>' : '') +
      '<div class="tarj"><h2>Mis pedidos de hoy</h2>' + (mios.length ? mios.map(function (p) {
        return '<div class="pend"><div><b>' + esc(p.s) + '</b> → ' + esc(nombre(deFb(p.k))) + '<br><span class="sub chico">' + est[p.est] + ' · ' + hora(p.t) + (p.est === 'hecho' ? ' · llegó en ' + Math.max(1, Math.round((p.th - p.t) / 60000)) + ' min' : '') + '</span></div>' +
          (p.est === 'pend' ? '<div class="fila" style="margin-top:6px"><button class="btn sec peq" data-cancelar="' + p.id + '">Cancelar pedido</button></div>' : '') + '</div>';
      }).join('') : '<p class="sub">Todavía no pediste nada hoy.</p>') + '</div>' +
      '<button class="btn sec" id="rp-sug">Ver frentes con lugar (sin pedido)</button></div>';
    $app.innerHTML = h;
    document.getElementById('rp-scan').onclick = function () { pedirPosicion('Escaneá el frente a reponer', { filtro: function (k) { return esCancha(k); } }, function (k, escaneado) { if (!esCancha(k)) return aviso('Ese cartel no es de una cancha.', 'err'); hojaPedir(k, escaneado); }); };
    document.getElementById('rp-sug').onclick = function () { ir('abastecer_sug'); };
    $app.querySelectorAll('[data-conf]').forEach(function (b) { b.onclick = function () { confirmarLlegada(pedidos[b.dataset.conf]); }; });
    $app.querySelectorAll('[data-cancelar]').forEach(function (b) { b.onclick = function () { cambiarPedido(pedidos[b.dataset.cancelar], { est: 'cancel', th: Date.now() }); render(); }; });
  }


  // ---------- Ingreso con frentes de estiba (lo mismo que Recepción en la web) ----------
  // Registrar la estiba e imprimir los frentes NO suma stock: cada pallet entra al depósito cuando se escanea su frente
  // y la posición donde queda. Hasta entonces figura en "Pendientes de ubicar".
  var QR_LIB = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
  var LOGOS = window.LTW_LOGOS || {};
  var recDef = leer('ldDepRecMov', { planta: 'QUILMES' });
  function maestroDe(s) { var m = maestro && maestro.sku && maestro.sku[String(s)]; return m ? { neg: m[0], bp: m[1], ap: m[2], pi: m[3], bpiso: m[4], kg: m[5], vu: m[6], bd: m[7] } : null; }
  function bultosPallet(s) { var m = maestroDe(s); return (m && m.bp) || (skus[s] && +skus[s].bp) || 0; }
  function fLarga(d) { if (!d) return '–'; var p = d.split('-'), m = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic']; return +p[2] + '-' + m[+p[1] - 1] + '-' + p[0].slice(2); }
  function semanaIso(d) { var x = new Date(d + 'T12:00:00'), dia = (x.getDay() + 6) % 7; x.setDate(x.getDate() - dia + 3); var p = new Date(x.getFullYear(), 0, 4); return 1 + Math.round(((x - p) / 864e5 - 3 + (p.getDay() + 6) % 7) / 7); }
  function registrarEstibaMov(c) {
    var n = Math.max(1, Math.round(+c.n || 0)), m = maestroDe(c.sku), id = 'E' + Date.now().toString(36).toUpperCase(), sug = [];
    var rp = repartir(c.sku, n, c.v); rp.forEach(function (d) { for (var i = 0; i < d.n; i++) sug.push(d.k); });
    var e = { id: id, s: c.sku, d: desc(c.sku), v: c.v || '', l: c.l || '', n: n, b: +c.b || bultosPallet(c.sku) * n || 0, remito: c.r || '',
      planta: c.planta || '', tr: c.tr || '', chofer: c.chofer || '', verif: c.verif || '', recib: c.recib || '', com: c.com || '',
      t: Date.now(), dia: HOY, u: usuario(), bloq: bloqueoDe(c.sku, c.v), cl: claseEst(c.sku),
      neg: m ? m.neg : '', ap: m ? m.ap : '', bp: bultosPallet(c.sku) || '', pi: m ? m.pi : '', bpiso: m ? m.bpiso : '', kg: m ? m.kg : '',
      cond: maestro && maestro.cond ? maestro.cond[c.sku] || '' : '', sug: sug.map(aFb), mov: (rp.mov || []).map(function (m) { return { n: m.n, v: m.v, l: m.l || '', de: aFb(m.de), a: aFb(m.a) }; }), reac: U.reacConv(rp.reac, aFb) };
    if (sug.length) { var b0 = bloqueDe(sug[0]), apPos = b0 ? ((pos[sug[0]] && pos[sug[0]].ap) || b0.apil) : 0;
      if (apPos && (!+e.ap || apPos < +e.ap)) { if (+e.ap) e.apProd = +e.ap; e.ap = apPos; } }
    fb.encolar('put', 'deposito/estibas/' + id, e);
    estibasLoc[id] = copia(e);
    recDef = { planta: c.planta || '', verif: c.verif || '', recib: c.recib || '' }; guardar('ldDepRecMov', recDef);
    imprimirFrentesMov(e);
    return e;
  }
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
  function frenteHtml(e, i, svg) {
    var sk = e.sug && e.sug[i - 1] ? deFb(e.sug[i - 1]) : '', sug = sk && existe(sk) ? nombre(sk) : '';
    var dB = e.bloq ? diasHasta(e.bloq) : null;
    var cel = function (cls, k, v) { return '<div class="cel ' + cls + '"><small>' + k + '</small><b>' + v + '</b></div>'; };
    return '<div class="fr' + (e.fres ? ' fres' : '') + '">' +
      '<div class="top">' + cel('w2', e.fres ? 'PLANILLA SKU FRESCURA' : 'FRENTE DE ESTIBA', esc(e.neg || '')) + cel('w2', e.fres ? 'EMITIDA' : 'INGRESO AL CD', esc(new Date(e.t).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }))) +
        cel('', 'PL. ORIGEN', esc(e.planta || '–')) + cel('', 'VERIFICÓ', esc(e.verif || '')) + cel('', 'RECIBIÓ', esc(e.recib || '')) + cel('', 'TR', esc(e.tr || '–')) + cel('w2', 'ESTIBA', esc(e.id)) + '</div>' +
      '<div class="r2">' + cel('prod', 'PRODUCTO', esc(e.d || '')) + cel('sku', 'SKU', esc(e.s)) + cel('alm', 'ALMACENAMIENTO', esc(e.cl || '–')) + '</div>' +
      '<div class="r3">' + cel('', 'VENCIMIENTO', esc(fLarga(e.v))) + cel('pre', 'PREBLOQUEO', e.prebloq ? esc(fLarga(e.prebloq)) : '(a definir)') +
        cel(dB != null && (dB < 0 || e.fres) ? 'bloqueado' : '', 'BLOQUEO', esc(e.bloq ? fLarga(e.bloq) : '–')) + cel('sem', 'SEMANA BLOQUEO', e.bloq ? semanaIso(e.bloq) : '–') + '</div>' +
      '<div class="r4"><div class="pal"><small>PALLET</small><b>' + i + '/' + e.n + '</b></div><div class="lat"><div class="qr">' + (svg || '') + '</div>' + (LOGOS.lt ? '<img src="' + LOGOS.lt + '" alt="Logística Total">' : '') + '</div></div>' +
      '<div class="r5"><div class="datos">' + cel('', 'APILABILIDAD', esc(e.ap || '–') + (e.apProd && +e.apProd !== +e.ap ? ' <span style="font-size:2.3mm;font-weight:400">(prod. ' + esc(e.apProd) + ')</span>' : '')) + cel('', 'BUL x PALLET', esc(e.bp || '–')) + cel('', 'PISOS', esc(e.pi || '–')) +
        cel('', 'BUL x PISO', esc(e.bpiso || '–')) + cel('', 'PESO', e.kg ? esc(Number(e.kg).toLocaleString('es-AR')) + ' kg' : '–') + cel('', 'BULTOS ESTIBA', esc(e.b || '–')) + '</div>' +
        '<div class="pos"><small>' + (e.fres ? 'POSICIÓN' : 'POSICIÓN SUGERIDA') + '</small><span class="sug">' + esc(sug || 'a definir') + '</span>' + ([e.l ? 'Lote ' + esc(e.l) : '', e.chofer ? 'Chofer ' + esc(e.chofer) : ''].filter(Boolean).join(' · ')) +
        (e.reac && e.reac.length ? '<div class="mov">Reacomodar carril (FEFO): ' + esc(U.textoReac(layout.bloques, e.reac)) + '</div>' : e.mov && e.mov.length ? '<div class="mov">Antes de guardar, mover (FEFO): ' + esc(U.textoMov(layout.bloques, e.mov)) + '</div>' : '') + (e.cond ? '<div class="cond">' + esc(e.cond) + '</div>' : '') +
        (e.com ? '<div class="com' + (e.fres ? ' alerta' : '') + '">' + esc(e.com) + '</div>' : '') + '</div>' +
        '<div class="dpo">' + (LOGOS.dpo ? '<img src="' + LOGOS.dpo + '" alt="DPO">' : '') + '</div></div></div>';
  }
  function imprimirFrentesMov(e, soloFaltan) {
    var w = window.open('', '_blank');
    if (!w) { aviso('El navegador bloqueó la hoja para imprimir: permití ventanas emergentes.', 'err'); return; }
    w.document.write('<p style="font-family:sans-serif">Armando los frentes…</p>');
    var armar = function () {
      var cuerpo = '';
      for (var i = 1; i <= e.n; i++) {
        if (soloFaltan && e.ing && e.ing[i]) continue;
        var q = window.qrcode(0, 'M'); q.addData(['LTW1', 'E', e.id, i, e.n, e.s, e.v || '', e.l || ''].join('|')); q.make();
        var svg = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }), f = frenteHtml(e, i, svg);
        cuerpo += '<div class="hoja">' + f + '<div class="corte"></div>' + f + '</div>';
      }
      w.document.open();
      w.document.write('<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Frentes ' + esc(e.s) + ' ' + esc(e.id) + '</title><style>' + CSS_FRENTE + '</style></head><body>' + cuerpo +
        '<script>setTimeout(function(){window.print();},400);<\/script></body></html>');
      w.document.close();
    };
    if (window.qrcode) return armar();
    var sc = document.createElement('script'); sc.src = QR_LIB; sc.onload = armar;
    sc.onerror = function () { w.close(); aviso('Sin internet para armar los QR. Probá de nuevo con señal.', 'err'); };
    document.head.appendChild(sc);
  }
  // estibas de los últimos 15 días con pallets que todavía no se escanearon en una posición
  function estibasPendientes(cb) {
    var base = fb && fb.sesion() ? fb.get('deposito/estibas', '&shallow=true') : Promise.resolve({});
    base.then(function (ids) {
      ids = Object.keys(ids || {}).filter(function (id) { return Date.now() - parseInt(id.slice(1), 36) < 15 * 864e5; })
        .sort(function (a, b) { return parseInt(b.slice(1), 36) - parseInt(a.slice(1), 36); }).slice(0, 15);
      return Promise.all(ids.map(function (id) {
        return fb.get('deposito/estibas/' + id).then(function (r) {
          if (!r) return null;
          r.id = r.id || id; var loc = estibasLoc[id]; if (loc && loc.ing) r.ing = Object.assign({}, r.ing || {}, loc.ing);
          estibasLoc[id] = r; return r;
        });
      }));
    }).catch(function () { return []; }).then(function (rs) {
      var vistos = {}; rs = (rs || []).filter(function (r) { if (r) vistos[r.id] = 1; return r; });
      Object.keys(estibasLoc).forEach(function (id) { if (!vistos[id] && estibasLoc[id].n && Date.now() - (estibasLoc[id].t || 0) < 15 * 864e5) rs.unshift(estibasLoc[id]); });
      cb(rs.filter(function (r) { return +r.n > Object.keys(r.ing || {}).length; }));
    });
  }
  // nivel en el que queda un pallet nuevo en la posición k: va arriba de lo que ya hay (y de los que se guardan antes en la misma tarea)
  function nivelNuevo(k, antes) {
    var b = bloqueDe(k); if (!b) return '';
    var ap = Math.max(1, (pos[k] && pos[k].ap) || b.apil || 1), prof = Math.max(1, b.prof || 1), i = palDe(k) + (antes || 0);
    if (i >= ap * prof) return '<span style="color:var(--rojo)">la posición ya está llena: elegí otra</span>';
    var nv = i % ap + 1, nombreNv = nv === 1 ? 'nivel 1 (piso)' : nv === ap ? 'nivel ' + nv + ' (arriba)' : 'nivel ' + nv + ' (medio)';
    return (prof > 1 ? 'pila ' + (Math.floor(i / ap) + 1) + ', ' : '') + nombreNv;
  }
  function faltanDe(r) { var f = []; for (var i = 1; i <= +r.n; i++) if (!(r.ing && r.ing[i])) f.push(i); return f; }
  function pintarPendientes() {
    var caja = document.getElementById('i-pend'); if (!caja) return;
    estibasPendientes(function (lista) {
      if (!document.getElementById('i-pend')) return;
      if (!lista.length) { caja.innerHTML = '<p class="sub chico">No hay estibas con pallets sin ubicar.</p>'; return; }
      caja.innerHTML = lista.map(function (r) {
        var f = faltanDe(r);
        return '<div class="pend"><div><b>' + esc(r.s) + '</b> · ' + esc(desc(r.s)) + '<br><span class="sub chico">' + f.length + ' de ' + r.n + ' pallets sin ubicar · ' + vtoHtml(r.v) + (r.tr ? ' · TR ' + esc(r.tr) : '') + '</span></div>' +
          '<div class="fila" style="margin-top:6px">' + (permite('guardar') ? '<button class="btn prim peq" data-ubicar="' + esc(r.id) + '">Ubicar pallet ' + f[0] + '</button>' : '<span class="sub chico">Lo ubica el autoelevador desde sus tareas.</span>') + '<button class="btn sec peq" data-reimp="' + esc(r.id) + '">Reimprimir frentes</button></div></div>';
      }).join('');
      caja.querySelectorAll('[data-ubicar]').forEach(function (b) {
        b.onclick = function () { var r = estibasLoc[b.dataset.ubicar], f = faltanDe(r); hojaEstiba({ tipo: 'estiba', id: r.id, n: f[0], N: +r.n, s: r.s, v: r.v || '', l: r.l || '' }); };
      });
      caja.querySelectorAll('[data-reimp]').forEach(function (b) { b.onclick = function () { imprimirFrentesMov(estibasLoc[b.dataset.reimp], true); }; });
    });
  }

  // ---------- pantallas ----------
  function render() {
    cerrarHoja();
    if (!fb) { $app.innerHTML = barra('Depósito') + '<div class="cuerpo"><div class="tarj">Falta la configuración de Firebase.</div></div>'; return; }
    if (!fb.sesion()) return pLogin();
    if (!listo) { $app.innerHTML = barra('Depósito') + '<div class="cuerpo"><div class="tarj vacio">Cargando el depósito…</div></div>'; return; }
    if (PERMISO_PANTALLA[pantalla] && !permite(PERMISO_PANTALLA[pantalla]) && !(pantalla === 'mover' && ctx.tipo === 'abast' && permite('abast'))) { aviso('Tu puesto no tiene acceso a esa pantalla.', 'err'); pantalla = 'inicio'; ctx = {}; }
    ({ inicio: pInicio, mapa: pMapa, indicadores: pIndicadores, buscar: pBuscar, ingreso: pIngreso, rotacion: pRotacion, mover: pMover, vencimientos: pVenc, inventario: pInventario, abastecer: pReposicion, abastecer_sug: pAbastecer, tareas: pTareas }[pantalla] || pInicio)();
    pintarEstado();
    window.scrollTo(0, 0);
  }
  // Cada pantalla entra al historial: el botón "atrás" del celular vuelve a la anterior.
  function ir(p, c, sinHistorial) {
    if (pantallaMapa) { pantallaMapa.remove(); pantallaMapa = null; }
    if (!sinHistorial && p !== pantalla) history.pushState({ p: p }, '', '#' + p);
    pantalla = p; ctx = c || {}; render();
  }
  window.addEventListener('popstate', function () { var p = location.hash.slice(1) || 'inicio'; if ($hoja.hidden === false) cerrarHoja(); ir(p, {}, true); });

  function pLogin() {
    $app.innerHTML = '<form class="login" id="f-login"><img src="icono-192.png" alt=""><h1>LoToWarehouse</h1><p>Depósito CD Neuquén. Entrá con tu usuario de LoToDeliver.</p>' +
      '<label class="campo">Usuario<input class="inp" id="l-u" autocomplete="username" autocapitalize="none" required></label>' +
      '<label class="campo">Contraseña<input class="inp" id="l-c" type="password" autocomplete="current-password" required></label>' +
      '<p class="error" id="l-err"></p><button class="btn prim">Entrar</button></form>';
    document.getElementById('f-login').onsubmit = function (e) {
      e.preventDefault();
      var err = document.getElementById('l-err'); err.textContent = 'Entrando…';
      fb.entrar(document.getElementById('l-u').value, document.getElementById('l-c').value).then(function () { listo = false; render(); iniciarDatos(); }, function (x) { err.textContent = x.message; });
    };
  }

  // Qué ve cada uno en el celular: un operario con puesto ve solo lo suyo; supervisores, líderes, analistas
  // y operarios sin puesto ven todo. El puesto se elige en la web (Usuarios).
  // el rol ya es el puesto (autoelevador, pickero, verificador); los usuarios viejos "operario" usan su campo puesto
  function puesto() { if (!yo) return ''; if (yo.rol === 'autoelevador' || yo.rol === 'pickero' || yo.rol === 'verificador') return yo.rol; return yo.rol === 'operario' && yo.puesto ? yo.puesto : ''; }
  // Qué puede hacer cada puesto en el celular (supervisor, líder y analista: todo).
  //  pickero: ver el depósito y buscar SKU, pedir reposición y confirmar la llegada. No modifica stock por su cuenta.
  //  autoelevador: ver, sus tareas (FEFO, ingresos y reposiciones), mover pallets por su cuenta y abastecer canchas.
  //  verificador: ver, ingreso de mercadería con frentes QR (no ubica: eso lo hace el autoelevador).
  var PERMISOS = {
    pickero: { ver: 1, pedir: 1 },
    autoelevador: { ver: 1, scan: 1, tareas: 1, mover: 1, abast: 1, guardar: 1 },
    verificador: { ver: 1, scan: 1, ingreso: 1 }
  };
  function permite(a) {
    var p = puesto();
    if (a === 'kpi') return !!yo && ['supervisor', 'lider', 'analista'].indexOf(yo.rol) >= 0;
    if (!p) return true;
    return !!(PERMISOS[p] || {})[a];
  }
  var PERMISO_PANTALLA = { mapa: 'ver', buscar: 'ver', ingreso: 'ingreso', rotacion: 'mover', mover: 'mover', vencimientos: 'venc', inventario: 'contar', abastecer: 'pedir', abastecer_sug: 'abast', tareas: 'tareas', indicadores: 'kpi' };
  function menuInicio() {
    var B = {
      scan: '<button class="mbtn ancho prim" id="b-scan">' + ICON.scan + '<div><b>Escanear QR</b><span>Frente de estiba o cartel de posición</span></div></button>',
      mapa: '<button class="mbtn" data-ir="mapa">' + ICON.mapa + '<div><b>Ver depósito</b><span>Plano con ocupación y ABC</span></div></button>',
      buscar: '<button class="mbtn" data-ir="buscar">' + ICON.buscar + '<div><b>Buscar SKU</b><span>Dónde está y cuánto hay</span></div></button>',
      ingreso: '<button class="mbtn prim" data-ir="ingreso">' + ICON.ingreso + '<div><b>Ingreso</b><span>Recibir pallets y ubicarlos</span></div></button>',
      abastecer: '<button class="mbtn" data-ir="abastecer">' + ICON.abast + '<div><b>Reposición de canchas <i class="badge" id="bdg-conf" hidden></i></b><span>Pickero: pedir y confirmar llegada</span></div></button>',
      tareas: '<button class="mbtn" data-ir="tareas">' + ICON.rot + '<div><b>Tareas autoelevador <i class="badge" id="bdg-ped" hidden></i></b><span>Reposiciones e ingresos, sin escanear</span></div></button>',
      mover: '<button class="mbtn" data-ir="mover">' + ICON.rot + '<div><b>Mover pallets</b><span>Qué llevás, de dónde y a dónde</span></div></button>',
      kpi: '<button class="mbtn" data-ir="indicadores">' + ICON.mapa + '<div><b>Indicadores</b><span>Ocupación, adherencia ABC, reposiciones</span></div></button>'
    };
    var orden = { autoelevador: ['tareas', 'scan', 'mover', 'mapa', 'buscar'], pickero: ['abastecer', 'buscar', 'mapa'], verificador: ['ingreso', 'scan', 'mapa', 'buscar'] }[puesto()] || ['scan', 'mapa', 'buscar', 'ingreso', 'abastecer', 'tareas'];
    if (permite('kpi')) orden = orden.concat('kpi');
    var h = orden.map(function (k) { return B[k]; });
    if (puesto() && orden[0] !== 'scan') h[0] = h[0].replace('class="mbtn"', 'class="mbtn ancho prim"').replace('class="mbtn prim"', 'class="mbtn ancho prim"');
    return '<div class="menu">' + h.join('') + '</div>';
  }
  function pInicio() {
    var r = resumen(), p = pct(r.pal, r.cap);
    var lista = Object.keys(movs).map(function (id) { return movs[id]; }).sort(function (a, b) { return b.t - a.t; }).slice(0, 12);
    var nom = { ingreso: 'Ingreso', mover: 'Mov.', abast: 'Abast.', conteo: 'Conteo' };
    $app.innerHTML = barra('Depósito CD Neuquén') + '<div class="cuerpo">' +
      '<div class="ocup"><div class="big">' + p.toLocaleString('es-AR') + '%</div><div class="med"><i style="width:' + Math.min(100, p) + '%"></i></div><span>' + r.pal + ' de ' + r.cap + ' pallets · ' + r.posOc + ' de ' + r.posT + ' posiciones</span></div>' +
      menuInicio() +
      '<div class="tarj"><h2>Movimientos de hoy</h2>' + (lista.length ? '<ul class="movs">' + lista.map(function (m) {
        var txt = m.tipo === 'conteo' ? esc(nombre(m.a)) + (m.ok ? ' · coincide' : ' · <b>con diferencias</b>')
          : m.tipo === 'ingreso' ? esc(m.s) + ' ×' + m.p + ' → ' + (m.a || []).map(function (x) { return esc(nombre(x[0])); }).join(', ')
            : esc(m.s) + ' ×' + m.p + ' · ' + esc(nombre(m.de)) + ' → ' + esc(nombre(m.a));
        return '<li><span class="tipo ' + m.tipo + '">' + (nom[m.tipo] || m.tipo) + '</span><span>' + txt + '</span><span class="hora">' + hora(m.t) + '<br>' + esc(m.u) + '</span></li>';
      }).join('') + '</ul>' : '<p class="sub">Todavía no hay movimientos hoy.</p>') + '</div>' +
      (function () {
        var hs = (permite('venc') ? '<button class="btn sec peq" data-ir="vencimientos">Vencimientos (FEFO)</button>' : '') + (permite('contar') ? '<button class="btn sec peq" data-ir="inventario">Inventario rotativo</button>' : '') +
          (permite('mover') && !puesto() ? '<button class="btn sec peq" data-ir="mover">Mover a mano</button>' : '');
        return hs ? '<div class="tarj"><h3>Otras herramientas</h3><div class="fila">' + hs + '</div></div>' : '';
      })() +
      '<button class="btn sec" id="salir">Salir (' + esc(usuario()) + ')</button></div>';
    pintarBadge(); revisarIngresos();
    var bsc = document.getElementById('b-scan'); if (bsc) bsc.onclick = escanearAlgo;
    document.getElementById('salir').onclick = function () { escuchas.forEach(function (e) { e.cerrar(); }); fb.salir(); yo = null; render(); };
  }

  // ----- Indicadores (supervisor, líder y analista) -----
  function pIndicadores() {
    var r = resumen(), grupos = {}, adh = { n: 0, ok: 0, subir: 0, bajar: 0, sincat: 0 };
    var clase = function (s, b) { var a = abcPub && (abcPub.articulos[String(s)] || abcPub.articulos[String(+s)]); var cl = a ? (b.tipo === 'cancha' ? a.p : a.e) : ''; return cl || 'C'; };
    todas().forEach(function (x) {
      var g = grupos[x.b.grupo || x.b.nombre] || (grupos[x.b.grupo || x.b.nombre] = { pal: 0, cap: 0, pos: 0, oc: 0 }), p = palDe(x.k);
      g.pal += p; g.cap += capDe(x.k); g.pos++; if (p) g.oc++;
      var its = itemsDe(x.k).filter(function (i) { return i.s && +i.p > 0; });
      if (!its.length || !abcPub) return;
      var zona = catDe(x.k); if (!zona) { adh.sincat++; return; }
      var cls = its.map(function (i) { return clase(i.s, x.b); });
      adh.n++; if (cls.some(function (c) { return c < zona; })) adh.subir++; else if (cls.some(function (c) { return c > zona; })) adh.bajar++; else adh.ok++;
    });
    var peds = listaPedidos(), hechos = peds.filter(function (p) { return p.est === 'hecho' && p.th; });
    var tProm = hechos.length ? Math.round(hechos.reduce(function (t, p) { return t + (p.th - p.t); }, 0) / hechos.length / 60000) : null;
    var porTipo = {}; Object.keys(movs).forEach(function (id) { var m = movs[id]; porTipo[m.tipo] = (porTipo[m.tipo] || 0) + 1; });
    var bloq = 0; todas().forEach(function (x) { if (esCancha(x.k)) return; itemsDe(x.k).forEach(function (i) { var bq = bloqueoDe(i.s, i.v); if (bq && diasHasta(bq) <= 30) bloq += +i.p || 0; }); });
    var cifra = function (v, t) { return '<div class="cifra"><b>' + v + '</b><span>' + t + '</span></div>'; };
    var h = barra('Indicadores', true) + '<div class="cuerpo">' +
      '<div class="tarj"><h2>Ocupación</h2><div class="ocup"><div class="big">' + pct(r.pal, r.cap).toLocaleString('es-AR') + '%</div><div class="med"><i style="width:' + Math.min(100, pct(r.pal, r.cap)) + '%"></i></div><span>' + r.pal + ' de ' + r.cap + ' pallets · ' + r.posOc + ' de ' + r.posT + ' posiciones</span></div>' +
        '<table class="tabla-kpi"><tr><th>Zona</th><th>Pallets</th><th>Ocup.</th></tr>' + Object.keys(grupos).sort().map(function (g) { var x = grupos[g]; return '<tr><td>' + esc(g) + '</td><td>' + x.pal + '/' + x.cap + '</td><td><b>' + pct(x.pal, x.cap).toLocaleString('es-AR') + '%</b></td></tr>'; }).join('') + '</table></div>' +
      '<div class="tarj"><h2>Adherencia al ABC</h2>' + (abcPub ? '<div class="cifras">' + cifra(pct(adh.ok, adh.n).toLocaleString('es-AR') + '%', 'posiciones donde la clase del producto coincide con la zona') + cifra(adh.subir, 'con producto más rápido que la zona (subir)') + cifra(adh.bajar, 'con producto más lento (bajar)') + '</div>' +
        '<p class="sub chico">' + adh.n + ' posiciones ocupadas con categoría' + (adh.sincat ? ' · ' + adh.sincat + ' sin categoría' : '') + '. ABC ' + esc(abcPub.mes || '') + '.</p>' : '<p class="sub">Todavía no se bajó el ABC.</p>') + '</div>' +
      '<div class="tarj"><h2>Hoy</h2><div class="cifras">' + cifra(peds.length, 'pedidos de reposición') + cifra(hechos.length, 'cumplidos') + cifra(tProm == null ? '–' : tProm + ' min', 'tiempo promedio pedido → llegada') +
        cifra(ingPend, 'ingresos con pallets sin ubicar') + cifra((porTipo.ingreso || 0) + (porTipo.mover || 0) + (porTipo.abast || 0), 'movimientos de autoelevador') + cifra(bloq, 'pallets que se bloquean en 30 días o menos') + '</div></div>' +
      '<p class="sub chico">El detalle (historial, gráficos y reportes) está en la web.</p></div>';
    $app.innerHTML = h;
    revisarIngresos();
  }

  // ----- Ver depósito -----
  var pantallaMapa = null, poligonos = {}, colorMapa = leer('ldDepMovilColor', 'ocup');
  function aLL(x, y) {
    var t = layout.trans, W = layout.croquis.ancho, H = layout.croquis.alto;
    var dx = (x - W / 2) * t.esc, dy = (y - H / 2) * t.esc, a = t.ang * Math.PI / 180;
    var rx = dx * Math.cos(a) - dy * Math.sin(a), ry = dx * Math.sin(a) + dy * Math.cos(a);
    return L.latLng(t.lat - ry / M, t.lng + rx / (M * Math.cos(t.lat * Math.PI / 180)));
  }
  function poly(b, f, c) {
    var r = U.rect(b, f, c, Math.min(b.cw, b.ch) * 0.08);
    return [aLL(r.x, r.y), aLL(r.x + r.w, r.y), aLL(r.x + r.w, r.y + r.h), aLL(r.x, r.y + r.h)];
  }
  function estilo(k) {
    var pal = palDe(k), cap = capDe(k), cat = catDe(k), col, fo;
    if (colorMapa === 'abc') { col = cat ? ABC[cat] : '#8EC5E8'; fo = cat ? (pal ? 0.8 : 0.3) : (pal ? 0.35 : 0.06); }
    else if (!pal) { col = '#8EC5E8'; fo = 0.08; }
    else { col = pal > cap ? '#FF5A5A' : pal >= cap ? '#2ECC71' : '#F2B33D'; fo = 0.65; }
    if (ctx.marcar && itemsDe(k).some(function (i) { return i.s === ctx.marcar; })) return { color: '#fff', weight: 3, fillColor: col, fillOpacity: 0.9 };
    return { color: col, fillColor: col, fillOpacity: ctx.marcar ? fo * 0.3 : fo, weight: 1.2, opacity: ctx.marcar ? 0.4 : 0.95 };
  }
  function restilar() { Object.keys(poligonos).forEach(function (k) { poligonos[k].setStyle(estilo(k)); }); }
  function pintarKpiMapa() { var el = document.getElementById('kpi-mapa'); if (el) { var r = resumen(); el.textContent = pct(r.pal, r.cap).toLocaleString('es-AR') + '% · ' + r.pal + '/' + r.cap + ' pallets'; } }
  function pMapa() {
    $app.innerHTML = barra('Ver depósito', true) + '<div class="mapa-v gris"><div class="mapa-top">' +
      '<button class="chip" data-color="ocup" aria-pressed="' + (colorMapa === 'ocup') + '">Ocupación</button><button class="chip" data-color="abc" aria-pressed="' + (colorMapa === 'abc') + '">ABC</button>' +
      (ctx.marcar ? '<button class="chip" aria-pressed="true" id="quitar">SKU ' + esc(ctx.marcar) + ' ✕</button>' : '') +
      '<span class="chip" id="kpi-mapa" style="border:0;background:none"></span></div><div id="lienzo"></div><div class="ley" id="ley"></div></div>';
    var ley = colorMapa === 'abc' ? ['A', 'B', 'C'].map(function (k) { return '<span><i style="border-color:' + ABC[k] + ';background:' + ABC[k] + '"></i>' + k + '</span>'; }).join('') + '<span>Relleno fuerte = con pallets</span>'
      : '<span><i style="border-color:#8EC5E8"></i>Vacía</span><span><i style="border-color:#F2B33D;background:#F2B33D"></i>Con lugar</span><span><i style="border-color:#2ECC71;background:#2ECC71"></i>Completa</span><span><i style="border-color:#FF5A5A;background:#FF5A5A"></i>Excedida</span>';
    document.getElementById('ley').innerHTML = ley + '<span>Tocá una posición para ver qué tiene</span>';
    var alto = window.innerHeight - document.querySelector('.barra').offsetHeight - document.querySelector('.mapa-top').offsetHeight - document.getElementById('ley').offsetHeight;
    document.getElementById('lienzo').style.height = Math.max(340, alto) + 'px';
    var mapa = L.map('lienzo', { preferCanvas: true, zoomSnap: 0.25, maxZoom: 23, attributionControl: true, zoomControl: false });
    pantallaMapa = mapa;
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 19, maxZoom: 23, attribution: 'Esri, Maxar' }).addTo(mapa);
    var render2 = L.canvas({ padding: 0.3, tolerance: 4 }), bnd = null, etq = L.layerGroup().addTo(mapa);
    poligonos = {};
    bloques().forEach(function (b) {
      celdas(b).forEach(function (x) {
        var pg = L.polygon(poly(b, x.f, x.c), Object.assign({ renderer: render2 }, estilo(x.k))).addTo(mapa);
        pg.on('click', function () { hojaPosicion(x.k); });
        poligonos[x.k] = pg; bnd = bnd ? bnd.extend(pg.getBounds()) : pg.getBounds();
      });
    });
    var etiquetas = function () {
      etq.clearLayers(); if (mapa.getZoom() < 19.5) return;
      bloques().forEach(function (b) { L.tooltip({ permanent: true, direction: 'center', className: 'etq', interactive: false }).setLatLng(aLL(b.x + U.ancho(b) / 2, b.y - 0.9)).setContent(esc(b.nombre)).addTo(etq); });
    };
    mapa.on('zoomend', etiquetas);
    if (ctx.ver && poligonos[ctx.ver]) mapa.setView(poligonos[ctx.ver].getBounds().getCenter(), 21.5); else mapa.fitBounds(bnd, { padding: [6, 6] });
    etiquetas(); pintarKpiMapa();
    $app.querySelectorAll('[data-color]').forEach(function (b) { b.onclick = function () { colorMapa = b.dataset.color; guardar('ldDepMovilColor', colorMapa); ir('mapa', ctx); }; });
    var q = document.getElementById('quitar'); if (q) q.onclick = function () { ir('mapa', {}); };
    if (ctx.ver) setTimeout(function () { hojaPosicion(ctx.ver); }, 200);
  }
  function hojaPosicion(k, escaneado) {
    var it = itemsDe(k), c = conteos[k];
    abrirHoja('<h2>' + esc(nombre(k)) + '</h2><p class="sub">' + (catDe(k) ? 'Categoría ' + catDe(k) + ' · ' : '') + palDe(k) + ' de ' + capDe(k) + ' pallets' +
      (asig[k] ? ' · frente de ' + esc(asig[k]) : '') + (c ? ' · contada el ' + new Date(c.t).toLocaleDateString('es-AR') : '') + '</p>' +
      (it.length ? it.map(function (i) { return '<div class="pos"><span class="cat ' + catDe(k) + '"></span><div><b>' + esc(i.s) + '</b> ' + vtoHtml(i.v) + '<div class="sub">' + esc(desc(i.s)) + (i.l ? ' · lote ' + esc(i.l) : '') + '</div></div><div class="n">' + i.p + '<small>pallets</small></div></div>'; }).join('') : '<p class="vacio">Posición vacía</p>') +
      '<div class="fila" style="margin-top:10px">' + (permite('directo') ? '<button class="btn prim" data-a="ing">Ingresar acá</button>' : '') + (it.length && permite('mover') ? '<button class="btn sec" data-a="mov">Mover desde acá</button>' : '') + '</div>' +
      (esCancha(k) && permite('pedir') ? listaPedidos(['curso', 'llego']).filter(function (p) { return deFb(p.k) === k; }).slice(0, 1).map(function (p) { return '<button class="btn prim" data-a="conf" data-p="' + p.id + '" style="margin-top:10px">Confirmar llegada de ' + esc(p.s) + '</button>'; }).join('') : '') +
      (esCancha(k) && (permite('pedir') || permite('abast')) ? '<div class="fila" style="margin-top:8px">' + (permite('pedir') ? '<button class="btn prim" data-a="pedir">Pedir reposición</button>' : '') + (permite('abast') ? '<button class="btn sec" data-a="abast">Abastecer ya</button>' : '') + '</div>' : '') +
      '<div class="fila" style="margin-top:8px">' + (permite('contar') ? '<button class="btn sec" data-a="cont">Contar</button>' : '') + '<button class="btn sec" data-a="cerrar">Cerrar</button></div>');
    var pdr = $hoja.querySelector('[data-a=pedir]'); if (pdr) pdr.onclick = function () { hojaPedir(k, escaneado); };
    var cf = $hoja.querySelector('[data-a=conf]'); if (cf) cf.onclick = function () { cerrarHoja(); confirmarLlegada(pedidos[cf.dataset.p], escaneado ? k : null); };
    var ab = $hoja.querySelector('[data-a=abast]'); if (ab) ab.onclick = function () { ir('mover', { a: k, tipo: 'abast', volver: 'abastecer' }); };
    var ig = $hoja.querySelector('[data-a=ing]'); if (ig) ig.onclick = function () { ir('ingreso', { destinos: [{ k: k, n: 1 }], fijo: true }); };
    var mv = $hoja.querySelector('[data-a=mov]'); if (mv) mv.onclick = function () { ir('mover', { de: k }); };
    var ct = $hoja.querySelector('[data-a=cont]'); if (ct) ct.onclick = function () { ir('inventario', { cola: [k], i: 0, suelto: true }); };
    $hoja.querySelector('[data-a=cerrar]').onclick = cerrarHoja;
  }

  // ----- Buscar SKU -----
  function pBuscar() {
    var s = ctx.sku, h = barra('Buscar SKU', true) + '<div class="cuerpo"><div class="tarj">' + campoSku('b-sku', s, 'Código o descripción del SKU') + '</div>';
    if (s) {
      var st = stockSku(s), tot = totalSku(s), bp = skus[s] && skus[s].bp;
      h += '<div class="tarj"><h2>' + tot + ' pallets en ' + st.length + ' ' + (st.length === 1 ? 'posición' : 'posiciones') + '</h2>' +
        (bp ? '<p class="sub">≈ ' + (tot * bp).toLocaleString('es-AR') + ' bultos (' + bp + ' por pallet)</p>' : '') +
        (st.length ? '<p class="sub chico">Ordenado por vencimiento: lo primero es lo que sale primero.</p>' + st.map(function (x) { return filaPos(x.k, '', ' data-ver="' + esc(x.k) + '"'); }).join('') : '<p class="vacio">No hay pallets de este SKU en el depósito.</p>') +
        '<div class="fila" style="margin-top:10px"><button class="btn sec" id="b-mapa">Ver en el plano</button>' + (permite('ingreso') ? '<button class="btn prim" id="b-ing">Ingresar</button>' : '') + '</div></div>';
    }
    $app.innerHTML = h + '</div>';
    enlazarSku(function (v) { ir('buscar', { sku: v }); }, function () { ir('buscar', {}); });
    if (s) {
      document.getElementById('b-mapa').onclick = function () { ir('mapa', { marcar: s }); };
      var bi = document.getElementById('b-ing'); if (bi) bi.onclick = function () { ir('ingreso', { sku: s }); };
      $app.querySelectorAll('[data-ver]').forEach(function (el) { el.onclick = function () { ir('mapa', { ver: el.dataset.ver, marcar: s }); }; });
    } else document.getElementById('b-sku').focus();
  }
  function enlazarSku(alElegir, alBorrar) {
    $app.querySelectorAll('[data-skuborra]').forEach(function (b) { b.onclick = alBorrar; });
    $app.querySelectorAll('[data-sku]').forEach(function (inp) {
      var ul = document.getElementById(inp.id + '-s');
      var pintar = function () {
        var r = sugerir(inp.value);
        ul.hidden = !r.length;
        ul.innerHTML = r.map(function (x) { return '<li><button type="button" data-v="' + esc(x.k) + '"><b>' + esc(x.k) + '</b>' + (x.en ? ' · en depósito' : '') + '<span>' + esc(x.d) + '</span></button></li>'; }).join('');
        ul.querySelectorAll('[data-v]').forEach(function (b) { b.onclick = function () { alElegir(b.dataset.v); }; });
      };
      inp.oninput = pintar;
      inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); var v = inp.value.trim(); var r = sugerir(v); if (skus[v] || totalSku(v)) alElegir(v); else if (r.length === 1) alElegir(r[0].k); } };
    });
  }

  // ----- Ingreso -----
  function pIngreso() {
    var c = ctx;
    c.n = c.n || ''; c.destinos = c.destinos || null; if (c.fijo) c.modo = 'directo';
    ['planta', 'verif', 'recib'].forEach(function (f) { if (c[f] == null) c[f] = recDef[f] || ''; });
    var h = barra('Ingreso', true) + '<div class="cuerpo">' +
      (!c.sku ? '<div class="tarj"><div class="paso"><i>!</i>Pendientes de ubicar</div><div id="i-pend"><p class="sub chico">Buscando estibas…</p></div></div>' : '') +
      '<div class="tarj"><div class="paso"><i>1</i>¿Qué entra?</div>' + campoSku('i-sku', c.sku) +
      (c.sku ? '<div class="dos" style="margin-top:10px"><label class="campo">Pallets<input id="i-n" type="number" inputmode="numeric" min="1" value="' + esc(c.n) + '" placeholder="0"></label>' +
        '<label class="campo">Vencimiento<input id="i-v" type="date" value="' + esc(c.v || '') + '"></label></div>' +
        '<div class="dos"><label class="campo">Lote (opcional)<input id="i-l" value="' + esc(c.l || '') + '"></label><label class="campo">Remito (opcional)<input id="i-r" value="' + esc(c.r || '') + '" inputmode="numeric"></label></div>' : '') + '</div>';
    if (c.sku) {
      var mm = maestroDe(c.sku), bq = bloqueoDe(c.sku, c.v), dq = bq ? diasHasta(bq) : null, cl = claseEst(c.sku), bpp = bultosPallet(c.sku);
      var viejos = stockSku(c.sku).filter(function (x) { return x.i.v && c.v && x.i.v < c.v; });
      h += '<div class="tarj"><div class="paso"><i>2</i>Datos del frente de estiba</div>' +
        '<p class="sub chico">' + (cl ? 'Almacenamiento <b>' + cl + '</b> · ' : '') + (mm ? 'apilabilidad ' + esc(mm.ap) + ' · ' + esc(mm.bp) + ' bultos/pallet · ' + esc(mm.pi) + ' pisos' : 'No está en el maestro de estibas') +
        (bq ? '<br>Bloqueo ' + esc(fdia(bq)) + (dq < 0 ? ' · <b style="color:var(--rojo)">YA BLOQUEADO</b>' : dq <= 30 ? ' · <b style="color:var(--rojo)">en ' + dq + ' días</b>' : '') : '') + '</p>' +
        (maestro && maestro.cond && maestro.cond[c.sku] ? '<div class="alerta">' + esc(maestro.cond[c.sku]) + '</div>' : '') +
        (viejos.length ? '<div class="alerta"><b>FEFO:</b> ya hay pallets con vencimiento más viejo (' + esc(fdia(viejos[0].i.v)) + ' en ' + esc(nombre(viejos[0].k)) + ').</div>' : '') +
        (+c.n > 0 && c.modo !== 'directo' ? (function () { var rp = repartir(c.sku, +c.n, c.v); return '<p class="sub chico"><b>Posición sugerida:</b> ' + esc(rp.map(function (d) { return U.corto(layout.bloques, d.k) + (d.n > 1 ? ' ×' + d.n : ''); }).join(' · ') || 'sin lugar libre') + '</p>' +
          (rp.reac.length ? '<div class="alerta"><b>Hay que reacomodar el carril (FEFO):</b> ' + esc(U.textoReac(layout.bloques, rp.reac)) + '</div>' : rp.mov.length ? '<div class="alerta"><b>Antes, mover (FEFO):</b> ' + esc(U.textoMov(layout.bloques, rp.mov)) + '</div>' : ''); })() : '') +
        '<div class="dos"><label class="campo">Bultos<input id="i-b" type="number" inputmode="numeric" value="' + esc(c.b || (bpp && +c.n ? bpp * c.n : '')) + '"></label><label class="campo">Planta origen<input id="i-planta" value="' + esc(c.planta || '') + '"></label></div>' +
        '<div class="dos"><label class="campo">TR<input id="i-tr" inputmode="numeric" value="' + esc(c.tr || '') + '"></label><label class="campo">Chofer<input id="i-chofer" value="' + esc(c.chofer || '') + '"></label></div>' +
        '<div class="dos"><label class="campo">Verificó<input id="i-verif" value="' + esc(c.verif || '') + '"></label><label class="campo">Recibió<input id="i-recib" value="' + esc(c.recib || '') + '"></label></div>' +
        '<label class="campo">Comentario (sale grande en el frente)<input id="i-com" maxlength="120" value="' + esc(c.com || '') + '"></label></div>';
      if (c.modo !== 'directo') {
        h += '<button class="btn prim" id="i-frentes"' + (+c.n > 0 && c.v ? '' : ' disabled') + '>Registrar e imprimir frentes con QR</button>' +
          '<p class="sub chico" style="margin:6px 2px 10px">' + (+c.n > 0 && c.v ? 'El stock se suma cuando escaneás cada frente y la posición donde lo dejás.' : 'Completá pallets y vencimiento.') + '</p>' +
          (permite('directo') ? '<button class="btn sec peq" id="i-directo">Ingresar directo, sin frentes</button>' : '');
      }
    }
    if (c.sku && +c.n > 0 && c.modo === 'directo') {
      if (!c.destinos) c.destinos = repartir(c.sku, +c.n, c.v);
      var asignados = c.destinos.reduce(function (t, d) { return t + (+d.n || 0); }, 0);
      h += '<div class="tarj"><div class="paso"><i>3</i>¿Dónde va?</div><p class="sub chico">Sugerido: donde ya está el SKU con lugar, sus frentes y después pallets en piso vacías. Tocá una posición para cambiarla.</p><div class="reparto">' +
        c.destinos.map(function (d, i) {
          return '<div class="rep"><button class="lugar" data-cambiar="' + i + '"><b>' + esc(nombre(d.k)) + '</b><span>' + palDe(d.k) + '/' + capDe(d.k) + ' · ' + (itemsDe(d.k).length ? itemsDe(d.k).map(function (x) { return esc(x.s); }).join(', ') : 'vacía') + '</span></button>' +
            '<input class="inp" type="number" inputmode="numeric" min="1" value="' + d.n + '" data-cant="' + i + '" aria-label="Pallets"><button class="x" data-quitar="' + i + '" aria-label="Quitar">×</button></div>';
        }).join('') + '</div><button class="btn sec peq" id="i-otra">+ Otra posición</button>' +
        '<p class="sub" style="margin-top:8px">' + (asignados === +c.n ? 'Ubicados los ' + c.n + ' pallets.' : '<b style="color:var(--rojo)">Ubicados ' + asignados + ' de ' + c.n + ' pallets.</b>') + '</p></div>' +
        '<button class="btn prim" id="i-ok"' + (asignados !== +c.n ? ' disabled' : '') + '>Confirmar ingreso</button>';
    }
    $app.innerHTML = h + '</div>';
    enlazarSku(function (v) { c.sku = v; c.destinos = null; c.b = ''; render(); }, function () { c.sku = null; c.destinos = null; render(); });
    if (!c.sku) { pintarPendientes(); document.getElementById('i-sku').focus(); return; }
    ['b', 'planta', 'tr', 'chofer', 'verif', 'recib', 'com'].forEach(function (f) { document.getElementById('i-' + f).onchange = function (e) { c[f] = e.target.value.trim(); }; });
    var bf = document.getElementById('i-frentes');
    if (bf) bf.onclick = function () {
      bf.disabled = true;
      var e = registrarEstibaMov(c);
      aviso('Estiba ' + e.id + ' registrada: ' + e.n + ' pallets de ' + e.s + '. Ahora escaneá cada frente y la posición donde queda.', 'ok');
      ir('ingreso', { sku: null, planta: c.planta, verif: c.verif, recib: c.recib });
    };
    var bd = document.getElementById('i-directo'); if (bd) bd.onclick = function () { c.modo = 'directo'; render(); };
    var nInp = document.getElementById('i-n');
    nInp.onchange = function () { c.n = Math.max(0, Math.round(+nInp.value || 0)); c.b = ''; c.destinos = c.destinos && c.destinos.length === 1 && c.fijo ? [{ k: c.destinos[0].k, n: c.n }] : null; render(); };
    ['v', 'l', 'r'].forEach(function (f) { document.getElementById('i-' + f).onchange = function (e) { c[f] = e.target.value.trim(); if (f === 'v') { c.destinos = null; render(); } }; });
    if (!c.n || c.modo !== 'directo') { if (!c.n) nInp.focus(); return; }
    $app.querySelectorAll('[data-cant]').forEach(function (inp) { inp.onchange = function () { c.destinos[+inp.dataset.cant].n = Math.max(1, Math.round(+inp.value || 1)); render(); }; });
    $app.querySelectorAll('[data-quitar]').forEach(function (b) { b.onclick = function () { c.destinos.splice(+b.dataset.quitar, 1); render(); }; });
    $app.querySelectorAll('[data-cambiar]').forEach(function (b) {
      b.onclick = function () { var i = +b.dataset.cambiar; elegirPosicion('Cambiar destino', { sku: c.sku, sugeridas: destinosPara(c.sku), bloque: c.destinos[i].k.split('|')[0] }, function (k) { c.destinos[i].k = k; render(); }); };
    });
    document.getElementById('i-otra').onclick = function () {
      var falta = +c.n - c.destinos.reduce(function (t, d) { return t + (+d.n || 0); }, 0);
      elegirPosicion('Agregar destino', { sku: c.sku, sugeridas: destinosPara(c.sku).filter(function (k) { return !c.destinos.some(function (d) { return d.k === k; }); }) }, function (k) { c.destinos.push({ k: k, n: Math.max(1, Math.min(falta, libre(k)) || 1) }); render(); });
    };
    document.getElementById('i-ok').onclick = function (e) {
      e.target.disabled = true;
      var sobre = c.destinos.filter(function (d) { return d.n > libre(d.k); });
      var item = { s: c.sku, v: c.v || '', l: c.l || '' };
      ingresar(c.destinos.map(function (d) { return { k: d.k, n: +d.n }; }), item, c.r ? { remito: c.r } : null).then(function () {
        aviso('Ingreso registrado: ' + c.n + ' pallets de ' + c.sku + (sobre.length ? ' (quedó más que la capacidad en ' + sobre.length + ' posición)' : ''), 'ok');
        ir('ingreso', { sku: null, v: c.v, r: c.r });
      }, function (x) { aviso(x.message, 'err'); e.target.disabled = false; });
    };
  }
  // mismo criterio que la web (ubicar.js): litro solo al alero, todo el SKU junto y FEFO desde la fila 1
  function repartir(s, n, v) {
    var u = U.ubicar({ bloques: layout.bloques, celdas: celdas, items: itemsDe, cap: capDe, s: s, n: n, v: v || '', uso: usoSku(s), asignado: asignadoDe,
      respaldo: destinosPara(s).filter(function (k) { return bloqueDe(k).tipo !== 'cancha'; }) });
    var r = u.dest.slice();
    if (u.falta > 0 && r.length) r[r.length - 1].n += u.falta;
    r.mov = u.mov; r.reac = u.reac || []; r.falta = u.falta;
    return r;
  }

  // ----- Rotación -----
  function pRotacion() {
    var conV = todas().some(function (x) { return itemsDe(x.k).some(function (i) { return i.v; }); });
    $app.innerHTML = barra('Rotación', true) + '<div class="cuerpo"><div class="menu">' +
      '<button class="mbtn ancho" data-ir="mover">' + ICON.rot + '<div><b>Mover pallets</b><span>Reubicar de una posición a otra</span></div></button>' +
      '<button class="mbtn ancho" data-ir="vencimientos">' + ICON.buscar + '<div><b>Rotación por vencimiento</b><span>' + (conV ? 'Próximos a vencer y qué adelantar (FEFO)' : 'Cargá vencimientos en los ingresos para usarla') + '</span></div></button>' +
      '<button class="mbtn ancho" data-ir="inventario">' + ICON.mapa + '<div><b>Inventario rotativo</b><span>Contar posición por posición, una zona por vez</span></div></button>' +
      '</div></div>';
  }

  function pMover() {
    var c = ctx;
    var h = barra('Mover pallets', true, 'inicio') + '<div class="cuerpo"><div class="tarj"><div class="paso"><i>1</i>Desde</div>' +
      (c.de ? filaPos(c.de) + '<button class="btn sec peq" id="m-de">Cambiar origen</button>' : '<button class="btn sec" id="m-de">Elegir posición de origen</button>') + '</div>';
    if (c.de) {
      var it = itemsDe(c.de);
      if (!it.length) h += '<div class="tarj vacio">Esa posición está vacía.</div>';
      else {
        if (c.idx == null || !it[c.idx]) c.idx = 0;
        var item = it[c.idx];
        c.n = Math.min(c.n || item.p, item.p);
        h += '<div class="tarj"><div class="paso"><i>2</i>Qué y cuánto</div>' +
          (it.length > 1 ? '<div class="chips" style="margin-bottom:8px">' + it.map(function (i, n) { return '<button class="chip" data-idx="' + n + '" aria-pressed="' + (n === c.idx) + '">' + esc(i.s) + (i.v ? ' · ' + fdia(i.v) : '') + ' ×' + i.p + '</button>'; }).join('') + '</div>' : '') +
          '<p><b>' + esc(item.s) + '</b> ' + vtoHtml(item.v) + '<br><span class="sub">' + esc(desc(item.s)) + '</span></p>' +
          '<label class="campo">Pallets a mover (hay ' + item.p + ')<input id="m-n" type="number" inputmode="numeric" min="1" max="' + item.p + '" value="' + c.n + '"></label></div>' +
          '<div class="tarj"><div class="paso"><i>3</i>Hacia</div>' +
          (c.a ? filaPos(c.a) + '<button class="btn sec peq" id="m-a">Cambiar destino</button>' : '<button class="btn sec" id="m-a">Elegir posición de destino</button>') + '</div>';
        if (c.a) h += '<div class="tarj"><div class="paso"><i>✓</i>Revisá antes de confirmar</div><p style="margin:4px 0">Llevás <b>' + c.n + ' pallet' + (c.n > 1 ? 's' : '') + ' de ' + esc(item.s) + '</b> · ' + esc(desc(item.s)) + (item.v ? ' · ' + vtoHtml(item.v) : '') + '</p>' +
          '<div class="resumen-mov"><div><small>Sacás de</small><br><b>' + esc(nombre(c.de)) + '</b>' + nivelTxt(c.de, item.s, item.v) + '</div><div class="fl">→</div><div><small>Lo dejás en</small><br><b>' + esc(nombre(c.a)) + '</b>' + (bloqueDe(c.a).tipo !== 'cancha' ? '<br><span class="sub chico">' + nivelNuevo(c.a, 0) + '</span>' : '') + '</div></div></div>' +
          (c.n > libre(c.a) ? '<p class="sub" style="color:var(--rojo)">En el destino entran ' + libre(c.a) + ' pallets; va a quedar excedida.</p>' : '') +
          '<button class="btn prim" id="m-ok">Mover ' + c.n + ' pallet' + (c.n > 1 ? 's' : '') + '</button>';
      }
    }
    $app.innerHTML = h + '</div>';
    document.getElementById('m-de').onclick = function () {
      elegirPosicion('Origen', { filtro: function (k) { return palDe(k) > 0; }, bloque: c.de && c.de.split('|')[0] }, function (k) { c.de = k; c.idx = 0; c.n = 0; render(); });
    };
    if (!c.de || !itemsDe(c.de).length) return;
    var item2 = itemsDe(c.de)[c.idx];
    $app.querySelectorAll('[data-idx]').forEach(function (b) { b.onclick = function () { c.idx = +b.dataset.idx; c.n = 0; render(); }; });
    document.getElementById('m-n').onchange = function (e) { c.n = Math.max(1, Math.min(item2.p, Math.round(+e.target.value || 1))); render(); };
    document.getElementById('m-a').onclick = function () {
      elegirPosicion('Destino', { sku: item2.s, sugeridas: destinosPara(item2.s, c.de), bloque: c.a && c.a.split('|')[0], filtro: function (k) { return k !== c.de; } }, function (k) { c.a = k; render(); });
    };
    var ok = document.getElementById('m-ok');
    if (ok) ok.onclick = function () {
      ok.disabled = true;
      mover(c.de, c.a, item2, c.n, c.tipo).then(function () { aviso('Movido: ' + c.n + ' de ' + item2.s + ' a ' + nombre(c.a), 'ok'); ir(c.volver || 'mover', {}); }, function (x) { aviso(x.message, 'err'); ok.disabled = false; });
    };
  }

  function pVenc() {
    var todo = [];
    todas().forEach(function (x) { itemsDe(x.k).forEach(function (i) { if (i.v) todo.push({ k: x.k, i: i, d: diasHasta(i.v) }); }); });
    todo.sort(function (a, b) { return a.d - b.d; });
    // FEFO: en cancha (picking) tiene que estar lo que vence antes. Si en piso hay del mismo SKU con
    // vencimiento anterior al de la cancha, conviene adelantarlo.
    var sug = [];
    var porSku = {}; todo.forEach(function (x) { (porSku[x.i.s] = porSku[x.i.s] || []).push(x); });
    Object.keys(porSku).forEach(function (s) {
      var enC = porSku[s].filter(function (x) { return esCancha(x.k); }), enP = porSku[s].filter(function (x) { return !esCancha(x.k); });
      if (!enC.length || !enP.length) return;
      var peorC = enC.reduce(function (m, x) { return x.i.v > m.i.v ? x : m; }), mejorP = enP[0];
      if (mejorP.i.v < peorC.i.v) sug.push({ s: s, de: mejorP, cancha: peorC });
    });
    var h = barra('Rotación por vencimiento', true, 'inicio') + '<div class="cuerpo">';
    if (!todo.length) h += '<div class="tarj"><h2>Sin vencimientos cargados</h2><p>Para ordenar por vencimiento, cargá la fecha en cada ingreso (o al corregir un conteo). Los pallets sin fecha no entran en esta vista.</p><button class="btn prim" data-ir="ingreso">Ir a ingresos</button></div>';
    else {
      h += '<div class="tarj"><h2>Adelantar a cancha</h2>' + (sug.length ? '<p class="sub chico">En pallets en piso hay del mismo SKU que vence antes que lo que está en la cancha.</p>' + sug.map(function (x, n) {
        return '<div class="pos btnable" data-sug="' + n + '"><span class="cat ' + catDe(x.cancha.k) + '"></span><div><b>' + esc(x.s) + '</b> · ' + esc(desc(x.s)) + '<div class="sub">Piso: ' + esc(nombre(x.de.k)) + ' ' + vtoHtml(x.de.i.v) + '<br>Cancha: ' + esc(nombre(x.cancha.k)) + ' ' + vtoHtml(x.cancha.i.v) + '</div></div><div class="n">›</div></div>';
      }).join('') : '<p class="sub">Todo en orden: en las canchas está lo que vence primero.</p>') + '</div>';
      h += '<div class="tarj"><h2>Próximos a vencer</h2>' + todo.slice(0, 60).map(function (x) {
        return '<div class="pos btnable" data-ver="' + esc(x.k) + '"><span class="cat ' + catDe(x.k) + '"></span><div><b>' + esc(x.i.s) + '</b> ' + vtoHtml(x.i.v) + '<div class="sub">' + esc(nombre(x.k)) + ' · ' + (x.d < 0 ? 'vencido hace ' + (-x.d) + ' días' : x.d === 0 ? 'vence hoy' : 'faltan ' + x.d + ' días') + '</div></div><div class="n">' + x.i.p + '<small>pallets</small></div></div>';
      }).join('') + '</div>';
    }
    $app.innerHTML = h + '</div>';
    $app.querySelectorAll('[data-sug]').forEach(function (el) {
      el.onclick = function () {
        var x = sug[+el.dataset.sug], it = itemsDe(x.de.k), idx = it.indexOf(x.de.i);
        var dest = libre(x.cancha.k) > 0 ? x.cancha.k : null;
        ir('mover', { de: x.de.k, idx: idx < 0 ? 0 : idx, a: dest, n: 1, volver: 'vencimientos' });
      };
    });
    $app.querySelectorAll('[data-ver]').forEach(function (el) { el.onclick = function () { hojaPosicion(el.dataset.ver); }; });
  }

  // ----- Inventario rotativo -----
  function pInventario() {
    var c = ctx;
    if (!c.cola) {
      var lista = bloques().map(function (b) {
        var cs = celdas(b), ult = cs.map(function (x) { return conteos[x.k] ? conteos[x.k].t : 0; });
        return { b: b, n: cs.length, min: Math.min.apply(null, ult), hechas: ult.filter(function (t) { return t && new Date(t).toISOString().slice(0, 10) === HOY; }).length };
      }).sort(function (a, b) { return a.min - b.min; });
      $app.innerHTML = barra('Inventario rotativo', true, 'inicio') + '<div class="cuerpo"><div class="tarj"><h2>Elegí qué contar</h2><p class="sub">Arriba lo que hace más tiempo que no se cuenta. Se recorre posición por posición: confirmás lo que hay o lo corregís.</p>' +
        lista.map(function (x, n) {
          return '<div class="pos btnable" data-bl="' + esc(x.b.id) + '"><span class="cat"></span><div><b>' + esc(x.b.nombre) + '</b><div class="sub">' + x.n + ' posiciones · ' + (x.min ? 'último conteo completo ' + new Date(x.min).toLocaleDateString('es-AR') : 'nunca contada completa') + (x.hechas ? ' · hoy ' + x.hechas + '/' + x.n : '') + '</div></div><div class="n">' + (n === 0 ? '<small>sugerida</small>' : '') + '›</div></div>';
        }).join('') + '</div></div>';
      $app.querySelectorAll('[data-bl]').forEach(function (el) { el.onclick = function () { ir('inventario', { cola: celdas(layout.bloques[el.dataset.bl]).map(function (x) { return x.k; }), i: 0, ok: 0, dif: 0, nombre: layout.bloques[el.dataset.bl].nombre }); }; });
      return;
    }
    if (c.i >= c.cola.length) {
      $app.innerHTML = barra('Inventario rotativo', true, 'inicio') + '<div class="cuerpo"><div class="tarj"><h2>' + (c.suelto ? 'Conteo registrado' : 'Terminaste ' + esc(c.nombre)) + '</h2><p>' + (c.ok || 0) + ' coinciden · <b>' + (c.dif || 0) + ' con diferencias</b> (quedaron corregidas)</p><button class="btn prim" data-ir="inventario">Contar otra zona</button></div></div>';
      return;
    }
    var k = c.cola[c.i], it = itemsDe(k);
    if (!c.edit) {
      $app.innerHTML = barra('Inventario rotativo', true, c.suelto ? 'mapa' : 'inventario') + '<div class="cuerpo"><div class="tarj">' +
        '<div class="contador"><h2>' + esc(nombre(k)) + '</h2><span class="sub">' + (c.i + 1) + ' de ' + c.cola.length + '</span></div><div class="prog"><i style="width:' + (c.i / c.cola.length * 100) + '%"></i></div>' +
        '<p class="sub">Según el sistema hay:</p><div class="esperado">' + (it.length ? it.map(function (i) { return '<div class="it"><span><b>' + esc(i.s) + '</b> ' + vtoHtml(i.v) + '<br><span class="sub">' + esc(desc(i.s)) + '</span></span><b>' + i.p + '</b></div>'; }).join('') : '<div class="it"><span>Vacía</span></div>') + '</div>' +
        '<div class="fila"><button class="btn verde" id="c-ok">✓ Coincide</button></div>' +
        '<div class="fila" style="margin-top:8px"><button class="btn sec" id="c-corr">Corregir</button>' + (it.length ? '<button class="btn sec" id="c-vacia">Está vacía</button>' : '') + '</div>' +
        (c.suelto ? '' : '<button class="btn sec peq" id="c-saltar" style="margin-top:10px">Saltar esta posición</button>') + '</div></div>';
      var sig = function (ok) { if (ok) c.ok = (c.ok || 0) + 1; else c.dif = (c.dif || 0) + 1; c.i++; c.edit = null; render(); };
      document.getElementById('c-ok').onclick = function () { contar(k, copia(it)).then(function () { sig(true); }, function (x) { aviso(x.message, 'err'); }); };
      document.getElementById('c-corr').onclick = function () { c.edit = it.length ? copia(it) : [{ s: asig[k] || '', p: 0 }]; render(); };
      var cv = document.getElementById('c-vacia'); if (cv) cv.onclick = function () { contar(k, []).then(function () { sig(false); }, function (x) { aviso(x.message, 'err'); }); };
      var cs = document.getElementById('c-saltar'); if (cs) cs.onclick = function () { c.i++; render(); };
      return;
    }
    $app.innerHTML = barra('Corregir conteo', true, 'inventario') + '<div class="cuerpo"><div class="tarj"><h2>' + esc(nombre(k)) + '</h2><p class="sub">Cargá lo que contaste, <b>de abajo (piso, nivel 1) hacia arriba</b>. Capacidad: ' + capDe(k) + ' pallets.</p><div class="items-ed">' +
      c.edit.map(function (i, n) {
        var rn = U.rangoNiveles(c.edit, (pos[k] && pos[k].ap) || bloqueDe(k).apil, bloqueDe(k).prof || 1)[n];
        return '<div class="item-ed">' + (rn ? '<p class="sub" style="margin:0 0 4px"><b>' + esc(rn) + '</b></p>' : '') + (i.s ? '<div class="sku-elegido"><div><b>' + esc(i.s) + '</b><span>' + esc(desc(i.s)) + '</span></div><button class="btn sec peq" data-borrasku="' + n + '">Cambiar</button></div>'
          : '<div class="sku-caja"><input class="inp" id="e-sku' + n + '" data-sku="e-sku' + n + '" placeholder="SKU contado" autocomplete="off"><ul class="sugs" id="e-sku' + n + '-s" hidden></ul></div>') +
          '<div class="dos" style="margin-top:8px"><label class="campo">Pallets<input type="number" inputmode="numeric" min="0" value="' + (+i.p || 0) + '" data-p="' + n + '"></label><label class="campo">Vencimiento<input type="date" value="' + esc(i.v || '') + '" data-v="' + n + '"></label></div>' +
          '<button class="btn malo peq" data-quita="' + n + '">Quitar</button></div>';
      }).join('') + '</div><button class="btn sec peq" id="e-mas">+ Otro SKU</button></div>' +
      '<button class="btn prim" id="e-ok">Guardar conteo</button><button class="btn sec" id="e-cancel">Cancelar</button></div>';
    $app.querySelectorAll('[data-sku]').forEach(function (inp) {
      var n = +inp.id.replace('e-sku', ''), ul = document.getElementById(inp.id + '-s');
      inp.oninput = function () {
        var r = sugerir(inp.value); ul.hidden = !r.length;
        ul.innerHTML = r.map(function (x) { return '<li><button type="button" data-v="' + esc(x.k) + '"><b>' + esc(x.k) + '</b><span>' + esc(x.d) + '</span></button></li>'; }).join('');
        ul.querySelectorAll('[data-v]').forEach(function (b) { b.onclick = function () { c.edit[n].s = b.dataset.v; render(); }; });
      };
    });
    $app.querySelectorAll('[data-borrasku]').forEach(function (b) { b.onclick = function () { c.edit[+b.dataset.borrasku].s = ''; render(); }; });
    $app.querySelectorAll('[data-p]').forEach(function (inp) { inp.onchange = function () { c.edit[+inp.dataset.p].p = Math.max(0, Math.round(+inp.value || 0)); }; });
    $app.querySelectorAll('[data-v]').forEach(function (inp) { if (inp.type === 'date') inp.onchange = function () { c.edit[+inp.dataset.v].v = inp.value; }; });
    $app.querySelectorAll('[data-quita]').forEach(function (b) { b.onclick = function () { c.edit.splice(+b.dataset.quita, 1); render(); }; });
    document.getElementById('e-mas').onclick = function () { c.edit.push({ s: '', p: 0 }); render(); };
    document.getElementById('e-cancel').onclick = function () { c.edit = null; render(); };
    document.getElementById('e-ok').onclick = function () {
      var cont = c.edit.filter(function (i) { return i.s && +i.p > 0; }).map(function (i) { var o = { s: i.s, p: +i.p }; if (i.v) o.v = i.v; if (i.l) o.l = i.l; return o; });
      contar(k, cont).then(function (m) { if (m.ok) c.ok = (c.ok || 0) + 1; else c.dif = (c.dif || 0) + 1; c.i++; c.edit = null; aviso('Conteo guardado', 'ok'); render(); }, function (x) { aviso(x.message, 'err'); });
    };
  }

  // ----- Abastecer canchas -----
  function pAbastecer() {
    var c = ctx; c.filtro = c.filtro || 'todos';
    var frentes = todas().filter(function (x) { return x.b.tipo === 'cancha' && libre(x.k) > 0 && skuDeFrente(x.k); })
      .map(function (x) {
        var s = skuDeFrente(x.k), origen = stockSku(s).filter(function (o) { return !esCancha(o.k); });
        return { k: x.k, s: s, falta: libre(x.k), vacio: !palDe(x.k), cat: catDe(x.k), origen: origen, grupo: x.b.grupo };
      });
    var orden = { A: 0, B: 1, C: 2, '': 3 };
    frentes.sort(function (a, b) { return (b.origen.length ? 1 : 0) - (a.origen.length ? 1 : 0) || (b.vacio ? 1 : 0) - (a.vacio ? 1 : 0) || orden[a.cat] - orden[b.cat] || b.falta - a.falta; });
    var grupos = []; frentes.forEach(function (f) { if (grupos.indexOf(f.grupo) < 0) grupos.push(f.grupo); }); grupos.sort();
    var vis = frentes.filter(function (f) { return c.filtro === 'todos' ? true : c.filtro === 'vacios' ? f.vacio : f.grupo === c.filtro; });
    var conStock = vis.filter(function (f) { return f.origen.length; }), sinStock = vis.filter(function (f) { return !f.origen.length; });
    var h = barra('Frentes con lugar', true, 'abastecer') + '<div class="cuerpo"><div class="chips">' +
      ['todos', 'vacios'].concat(grupos).map(function (g) { return '<button class="chip" data-f="' + esc(g) + '" aria-pressed="' + (c.filtro === g) + '">' + esc(g === 'todos' ? 'Todos (' + frentes.length + ')' : g === 'vacios' ? 'Vacíos' : g) + '</button>'; }).join('') + '</div>' +
      '<div class="tarj"><h2>Para reponer</h2><p class="sub chico">Frentes con lugar y stock de ese SKU en pallets en piso. Primero los vacíos y los de categoría A. Se sugiere sacar lo que vence antes.</p>' +
      (conStock.length ? conStock.map(function (f, n) {
        var o = f.origen[0];
        return '<div class="pos btnable" data-ab="' + esc(f.k) + '"><span class="cat ' + f.cat + '"></span><div><b>' + esc(nombre(f.k)) + '</b><div class="sub">' + esc(f.s) + ' · ' + esc(desc(f.s)) + '<br>Sacar de ' + esc(nombre(o.k)) + ' ' + vtoHtml(o.i.v) + '</div></div><div class="n">+' + Math.min(f.falta, totalOrigen(f)) + '<small>' + (f.vacio ? 'vacío' : 'faltan ' + f.falta) + '</small></div></div>';
      }).join('') : '<p class="vacio">No hay frentes para reponer con stock en piso.</p>') + '</div>' +
      (sinStock.length ? '<div class="tarj"><h3>Con lugar pero sin stock en piso (' + sinStock.length + ')</h3>' + sinStock.slice(0, 40).map(function (f) { return filaPos(f.k, '<br>Falta ' + esc(f.s) + ' · ' + esc(desc(f.s))); }).join('') + '</div>' : '') +
      '<button class="btn sec" id="ab-man">Abastecer otro frente a mano</button></div>';
    $app.innerHTML = h;
    $app.querySelectorAll('[data-f]').forEach(function (b) { b.onclick = function () { c.filtro = b.dataset.f; render(); }; });
    $app.querySelectorAll('[data-ab]').forEach(function (el) { el.onclick = function () { hojaAbastecer(frentes.filter(function (f) { return f.k === el.dataset.ab; })[0]); }; });
    document.getElementById('ab-man').onclick = function () {
      elegirPosicion('Frente a abastecer', { filtro: function (k) { return esCancha(k); } }, function (k) {
        var s = skuDeFrente(k);
        if (s) hojaAbastecer({ k: k, s: s, falta: libre(k), origen: stockSku(s).filter(function (o) { return !esCancha(o.k); }) });
        else ir('mover', { a: k, tipo: 'abast', volver: 'abastecer' });
      });
    };
  }
  function totalOrigen(f) { return f.origen.reduce(function (t, o) { return t + (+o.i.p || 0); }, 0); }
  function hojaAbastecer(f) {
    var sel = 0;
    var pintar = function () {
      var o = f.origen[sel], max = o ? Math.min(+o.i.p, Math.max(1, f.falta)) : 0;
      abrirHoja('<h2>Abastecer ' + esc(nombre(f.k)) + '</h2><p><b>' + esc(f.s) + '</b> · ' + esc(desc(f.s)) + '<br><span class="sub">Tiene ' + palDe(f.k) + ' de ' + capDe(f.k) + ' pallets</span></p>' +
        (f.origen.length ? '<p class="sub">Sacar de</p>' + f.origen.map(function (x, n) {
          return '<div class="pos btnable" data-o="' + n + '" style="' + (n === sel ? 'background:var(--ambar-f);border-radius:10px;padding-inline:6px' : '') + '"><span class="cat ' + catDe(x.k) + '"></span><div><b>' + esc(nombre(x.k)) + '</b><div class="sub">' + vtoHtml(x.i.v) + (n === 0 ? ' sale primero' : '') + '</div></div><div class="n">' + x.i.p + '<small>pallets</small></div></div>';
        }).join('') +
          '<label class="campo" style="margin-top:10px">Pallets a llevar<input id="ab-n" type="number" inputmode="numeric" min="1" max="' + o.i.p + '" value="' + max + '"></label>' +
          '<button class="btn prim" id="ab-ok">Confirmar abastecimiento</button>' : '<p class="vacio">No hay stock de este SKU en pallets en piso.</p>') +
        '<button class="btn sec" id="ab-x" style="margin-top:8px">Cancelar</button>');
      $hoja.querySelectorAll('[data-o]').forEach(function (el) { el.onclick = function () { sel = +el.dataset.o; pintar(); }; });
      $hoja.querySelector('#ab-x').onclick = cerrarHoja;
      var ok = $hoja.querySelector('#ab-ok');
      if (ok) ok.onclick = function () {
        var n = Math.max(1, Math.min(+o.i.p, Math.round(+document.getElementById('ab-n').value || 1)));
        ok.disabled = true;
        mover(o.k, f.k, o.i, n, 'abast').then(function () { cerrarHoja(); aviso('Abastecido ' + nombre(f.k) + ' con ' + n + ' pallet' + (n > 1 ? 's' : ''), 'ok'); render(); }, function (x) { aviso(x.message, 'err'); ok.disabled = false; });
      };
    };
    pintar();
  }

  // ---------- navegación general ----------
  $app.addEventListener('click', function (e) { var b = e.target.closest('[data-ir]'); if (b) { e.preventDefault(); ir(b.dataset.ir); } });
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () {});
  var inicial = location.hash.slice(1);
  if (inicial && ['mapa', 'buscar', 'ingreso', 'rotacion', 'mover', 'vencimientos', 'inventario', 'abastecer', 'abastecer_sug', 'tareas', 'indicadores'].indexOf(inicial) >= 0) pantalla = inicial;
  render();
  if (fb && fb.sesion()) iniciarDatos();
})();
