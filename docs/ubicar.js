// LoToWarehouse · dónde guardar un ingreso (lo usan la web y el celular)
// Reglas (05/12/2026):
//  1. Litro (cerveza de litro en vidrio) va solo a los bloques de litro del alero. El pulmón de lata solo recibe latas.
//  2. Todos los pallets de un mismo SKU juntos: si ya hay en el depósito, el ingreso va al mismo bloque, a las
//     posiciones de ese SKU con lugar y a las vacías más cercanas (misma columna primero, después las de al lado).
//  3. FEFO: la fila 1 es la que da a la calle del autoelevador. En ese bloque los pallets quedan ordenados por
//     vencimiento: el más viejo adelante (fila 1) y el más nuevo atrás. Si el ingreso trae mejor fecha que lo que
//     ocupa el fondo, se sugiere mover los pallets anteriores hacia adelante.
//  4. Si el SKU no está en el depósito, se usan las posiciones de respaldo (plan sugerido / categoría ABC) y se
//     agrupan alrededor de la primera.
(function () {
  function usoDe(f) { f = String(f || '').toUpperCase(); return /LATA/.test(f) ? 'lata' : /\b(1000|970|975) ?CC VIDRIO\b/.test(f) && !/APERITIVO|NO APLICABLE/.test(f) ? 'litro' : ''; }
  function permitido(b, uso) {
    if (!b || b.tipo === 'cancha') return false;
    if (uso === 'litro') return b.uso === 'litro';
    return !b.uso || b.uso === uso;
  }
  function suma(its) { return its.reduce(function (t, i) { return t + (+i.p || 0); }, 0); }
  // o: { bloques, celdas(b) -> [{f,c,k}], items(k) -> [{s,p,v,l}], cap(k), s, n, v, uso, respaldo: [k] }
  // devuelve { dest: [{k,n}], mov: [{n,v,de,a}], casa: id del bloque o '' }
  function ubicar(o) {
    var s = String(o.s), n = Math.max(0, Math.round(+o.n || 0)), v = o.v || '', dest = [], mov = [], usado = {};
    var its = function (k) { return (o.items(k) || []).filter(function (i) { return +i.p > 0; }); };
    var ocupado = function (k) { return suma(its(k)); };
    var agregar = function (k, q) { if (q <= 0) return; usado[k] = (usado[k] || 0) + q; var d = dest.filter(function (x) { return x.k === k; })[0]; if (d) d.n += q; else dest.push({ k: k, n: q }); };
    // 1) dónde está hoy el SKU (solo bloques permitidos de almacenamiento)
    var grupos = {};
    Object.keys(o.bloques).forEach(function (id) {
      var b = o.bloques[id]; if (!permitido(b, o.uso)) return;
      o.celdas(b).forEach(function (x) {
        var t = its(x.k), mios = t.filter(function (i) { return String(i.s) === s; }); if (!mios.length) return;
        var g = grupos[id] || (grupos[id] = { b: b, cel: [], pal: 0 });
        g.cel.push({ k: x.k, f: x.f, c: x.c, mios: mios, otros: t.some(function (i) { return String(i.s) !== s; }) });
        g.pal += suma(mios);
      });
    });
    var casa = Object.keys(grupos).map(function (id) { return grupos[id]; }).sort(function (a, b) { return b.pal - a.pal; })[0];
    var resto = n;
    if (casa && n) {
      var b = casa.b, puras = casa.cel.filter(function (c) { return !c.otros; }), lanes = {};
      puras.forEach(function (c) { lanes[c.c] = 1; });
      var lk = Object.keys(lanes).map(Number), dLane = function (c) { return lk.length ? Math.min.apply(null, lk.map(function (l) { return Math.abs(l - c); })) : 0; };
      // pallets sin vencimiento quedan donde están; los demás se pueden reordenar por FEFO
      var fijos = {}, mov0 = [];
      puras.forEach(function (c) { c.mios.forEach(function (i) { if (!i.v || !v) fijos[c.k] = (fijos[c.k] || 0) + (+i.p); else for (var q = 0; q < +i.p; q++) mov0.push({ v: i.v, de: c.k }); }); });
      var slots = puras.map(function (c) { return { k: c.k, f: c.f, c: c.c, cap: Math.max(0, o.cap(c.k) - (fijos[c.k] || 0)) }; });
      var capT = slots.reduce(function (t, x) { return t + x.cap; }, 0), hace = mov0.length + n;
      var vacias = o.celdas(b).filter(function (x) { return !ocupado(x.k); }).sort(function (p, q) { return dLane(p.c) - dLane(q.c) || p.f - q.f || p.c - q.c; });
      for (var i = 0; i < vacias.length && capT < hace; i++) { var x = vacias[i], cp = o.cap(x.k); if (cp > 0) { slots.push({ k: x.k, f: x.f, c: x.c, cap: cp }); capT += cp; } }
      var entran = Math.min(n, Math.max(0, capT - mov0.length));
      if (entran > 0) {
        slots.sort(function (p, q) { return p.f - q.f || dLane(p.c) - dLane(q.c) || p.c - q.c; });
        var pal = mov0.map(function (m) { return { v: m.v, de: m.de }; });
        for (var j = 0; j < entran; j++) pal.push({ v: v, nuevo: 1 });
        pal.sort(function (p, q) { return p.v < q.v ? -1 : p.v > q.v ? 1 : (p.nuevo || 0) - (q.nuevo || 0); });
        // asignación: slots de adelante para los vencimientos más viejos
        var asg = {}, si = 0, lleno = 0;
        pal.forEach(function (p) {
          while (si < slots.length && lleno >= slots[si].cap) { si++; lleno = 0; }
          if (si >= slots.length) return;
          var k = slots[si].k; (asg[k] = asg[k] || {}); asg[k][p.v] = (asg[k][p.v] || 0) + 1; lleno++;
        });
        // lo que ya está en su lugar se queda; el resto se completa con lo nuevo o moviendo pallets anteriores
        var orig = {}; mov0.forEach(function (m) { (orig[m.de] = orig[m.de] || {}); orig[m.de][m.v] = (orig[m.de][m.v] || 0) + 1; });
        var sobra = {}, falta = {};
        Object.keys(asg).concat(Object.keys(orig)).forEach(function (k) {
          var vs = {}; Object.keys(asg[k] || {}).concat(Object.keys(orig[k] || {})).forEach(function (x) { vs[x] = 1; });
          Object.keys(vs).forEach(function (vv) {
            var a = (asg[k] || {})[vv] || 0, or = (orig[k] || {})[vv] || 0, keep = Math.min(a, or);
            if (or > keep) (sobra[vv] = sobra[vv] || []).push({ k: k, q: or - keep });
            if (a > keep) (falta[vv] = falta[vv] || []).push({ k: k, q: a - keep });
          });
        });
        var nuevos = entran;
        // primero los lugares que tienen que ser del ingreso (vencimiento del ingreso)
        Object.keys(falta).forEach(function (vv) {
          falta[vv].forEach(function (fl) {
            var q = fl.q;
            if (vv === v && nuevos > 0) { var a = Math.min(q, nuevos); agregar(fl.k, a); nuevos -= a; q -= a; }
            while (q > 0 && sobra[vv] && sobra[vv].length) {
              var sb = sobra[vv][0], m = Math.min(q, sb.q);
              if (sb.k !== fl.k) mov.push({ n: m, v: vv, de: sb.k, a: fl.k });
              sb.q -= m; q -= m; if (!sb.q) sobra[vv].shift();
            }
          });
        });
        // si al reacomodar quedó lugar libre para lo nuevo (por redondeos), se completa
        if (nuevos > 0) slots.forEach(function (sl) { if (nuevos <= 0) return; var lib = sl.cap - Object.keys(asg[sl.k] || {}).reduce(function (t, x) { return t + asg[sl.k][x]; }, 0); if (lib > 0) { var a = Math.min(lib, nuevos); agregar(sl.k, a); nuevos -= a; } });
        resto = n - entran + nuevos;
      }
    }
    // 2) sin lugar junto a lo que ya hay (o SKU nuevo): respaldo, agrupado alrededor de la primera posición
    var lib = function (k) { var b = o.bloques[k.split('|')[0]]; return b ? Math.max(0, o.cap(k) - ocupado(k) - (usado[k] || 0)) : 0; };
    var resp = (o.respaldo || []).filter(function (k, i, l) { return l.indexOf(k) === i && permitido(o.bloques[k.split('|')[0]], o.uso); });
    while (resto > 0) {
      var semilla = resp.filter(function (k) { return lib(k) > 0; })[0];
      if (!semilla) break;
      var bid = semilla.split('|')[0], b2 = o.bloques[bid], fc = semilla.split('|')[1].split('-'), c0 = +fc[1];
      var cerca = [semilla].concat(o.celdas(b2).filter(function (x) { return x.k !== semilla && !ocupado(x.k) && !usado[x.k]; })
        .sort(function (p, q) { return Math.abs(p.c - c0) - Math.abs(q.c - c0) || p.f - q.f; }).map(function (x) { return x.k; }));
      var antes = resto;
      cerca.forEach(function (k) { if (resto <= 0) return; var a = Math.min(lib(k), resto); if (a > 0) { agregar(k, a); resto -= a; } });
      if (resto === antes) break;
    }
    return { dest: dest, mov: mov, casa: casa ? casa.b.id : '', falta: resto };
  }
  function corto(bloques, k) { k = String(k).replace('~', '|'); var p = k.split('|'), b = bloques[p[0]], fc = (p[1] || '').split('-'); return (b ? b.nombre.replace(/^Zona /, '') : p[0]) + ' F' + (+fc[0] + 1) + ' P' + (+fc[1] + 1); }
  function fCorta(d) { if (!d) return 's/vto'; var p = d.split('-'); return +p[2] + '/' + (+p[1]) + '/' + p[0].slice(2); }
  function textoMov(bloques, mov) { return (mov || []).map(function (m) { return m.n + ' pal. vto ' + fCorta(m.v) + ': ' + corto(bloques, m.de) + ' → ' + corto(bloques, m.a); }).join(' · '); }
  // geometría de la grilla: "giro" dice de qué lado está la fila 1 (la que da a la calle del autoelevador)
  // 0 = arriba, 90 = derecha, 180 = abajo, 270 = izquierda. Fila/posición son lógicas; esto da la celda física.
  // Numeración vista de frente al bloque, parado en la calle del autoelevador (fila 1): las posiciones se cuentan
  // de izquierda a derecha y las filas hacia el fondo (2, 3, 4…).
  // Las CANCHAS DE PICKING quedan con su numeración original (la reposición entra por el este y los sectores,
  // los frentes A y "la punta este" dependen de ese orden).
  function fisica(b, f, c) {
    var g = +b.giro || 0;
    if (b.tipo === 'cancha') { if (g === 180) return { r: b.filas - 1 - f, c: b.cols - 1 - c }; if (g === 90) return { r: c, c: b.filas - 1 - f }; if (g === 270) return { r: b.cols - 1 - c, c: f }; return { r: f, c: c }; }
    if (g === 180) return { r: b.filas - 1 - f, c: c }; if (g === 90) return { r: b.cols - 1 - c, c: b.filas - 1 - f }; if (g === 270) return { r: c, c: f }; return { r: f, c: b.cols - 1 - c };
  }
  function logica(b, r, c) {
    var g = +b.giro || 0;
    if (b.tipo === 'cancha') { if (g === 180) return { f: b.filas - 1 - r, c: b.cols - 1 - c }; if (g === 90) return { f: b.filas - 1 - c, c: r }; if (g === 270) return { f: c, c: b.cols - 1 - r }; return { f: r, c: c }; }
    if (g === 180) return { f: b.filas - 1 - r, c: c }; if (g === 90) return { f: b.filas - 1 - c, c: b.cols - 1 - r }; if (g === 270) return { f: c, c: r }; return { f: r, c: b.cols - 1 - c };
  }
  function dims(b) { var g = +b.giro || 0, v = g === 90 || g === 270; return { r: v ? b.cols : b.filas, c: v ? b.filas : b.cols }; }
  function ancho(b) { return dims(b).c * b.cw; }
  function alto(b) { return dims(b).r * b.ch; }
  function centro(b, f, c) { var p = fisica(b, f, c); return { x: b.x + (p.c + 0.5) * b.cw, y: b.y + (p.r + 0.5) * b.ch }; }
  function rect(b, f, c, pad) { var p = fisica(b, f, c); return { x: b.x + p.c * b.cw + pad, y: b.y + p.r * b.ch + pad, w: b.cw - 2 * pad, h: b.ch - 2 * pad }; }
  // borde de la fila 1 (la calle): dos puntos en metros del croquis
  function calle(b) { var g = +b.giro || 0, W = ancho(b), H = alto(b), x = b.x, y = b.y; return g === 90 ? [[x + W, y], [x + W, y + H]] : g === 180 ? [[x, y + H], [x + W, y + H]] : g === 270 ? [[x, y], [x, y + H]] : [[x, y], [x + W, y]]; }
  // gira la grilla (nuevo giro) sin mover el bloque: devuelve el mapa 'f-c' viejo → 'f-c' nuevo
  function girar(b, giro) {
    var viejo = { filas: b.filas, cols: b.cols, giro: +b.giro || 0, tipo: b.tipo }, d = dims(b), mapa = {};
    b.giro = giro; if (giro === 90 || giro === 270) { b.filas = d.c; b.cols = d.r; } else { b.filas = d.r; b.cols = d.c; }
    for (var f = 0; f < viejo.filas; f++) for (var c = 0; c < viejo.cols; c++) { var p = fisica(viejo, f, c), l = logica(b, p.r, p.c); mapa[f + '-' + c] = l.f + '-' + l.c; }
    if (!giro) delete b.giro;
    return mapa;
  }
  // NIVELES DE LA PILA: la lista de ítems de una posición va de abajo hacia arriba (el primero está en el piso).
  // Nivel 1 = piso, 2 = el de encima, 3… Si la posición tiene más de un pallet de fondo, se llena pila por pila.
  function niveles(it, apil, prof) {
    apil = Math.max(1, +apil || 1); prof = Math.max(1, +prof || 1);
    var r = [], n = 0;
    (it || []).forEach(function (i, idx) { for (var j = 0; j < (+i.p || 0); j++) { r.push({ nivel: n % apil + 1, pila: Math.floor(n / apil) + 1, s: i.s, v: i.v || '', l: i.l || '', idx: idx }); n++; } });
    r.forEach(function (x) { x.txt = (prof > 1 ? 'Pila ' + x.pila + ' · ' : '') + 'Nivel ' + x.nivel; });
    return r;
  }
  // rango de niveles de cada ítem, para mostrar "Niveles 1-2"
  function rangoNiveles(it, apil, prof) {
    var nv = niveles(it, apil, prof), r = {};
    nv.forEach(function (x) { var a = r[x.idx]; if (!a) r[x.idx] = { de: x, a: x }; else a.a = x; });
    return (it || []).map(function (i, idx) { var a = r[idx]; if (!a) return ''; var d = a.de, h = a.a;
      if (d.pila !== h.pila) return 'Pila ' + d.pila + ' N' + d.nivel + ' → pila ' + h.pila + ' N' + h.nivel;
      return (prof > 1 ? 'Pila ' + d.pila + ' · ' : '') + (d.nivel === h.nivel ? 'Nivel ' + d.nivel : 'Niveles ' + d.nivel + '-' + h.nivel); });
  }
  // FEFO en la pila: el autoelevador saca siempre el de arriba. Avisa si un vencimiento más corto quedó tapado
  // por pallets del mismo SKU con vencimiento más largo.
  function fefoPila(it, apil, prof) {
    var nv = niveles(it, apil, prof), av = [];
    nv.forEach(function (x, i) {
      if (!x.v) return;
      var arriba = nv.filter(function (y, j) { return j > i && y.pila === x.pila && y.s === x.s && y.v && y.v > x.v; });
      if (arriba.length && !av.some(function (a) { return a.s === x.s && a.v === x.v && a.pila === x.pila; }))
        av.push({ s: x.s, v: x.v, pila: x.pila, nivel: x.nivel, encima: arriba.length,
          txt: x.s + ' vto ' + fCorta(x.v) + ' está en el ' + x.txt.toLowerCase() + ' y tiene encima ' + arriba.length + ' pallet' + (arriba.length > 1 ? 's' : '') + ' con vto más largo: para cumplir FEFO hay que moverlos primero.' });
    });
    return av;
  }
  window.LTW_UBICAR = { niveles: niveles, rangoNiveles: rangoNiveles, fefoPila: fefoPila, ubicar: ubicar, usoDe: usoDe, permitido: permitido, textoMov: textoMov, corto: corto, fisica: fisica, ancho: ancho, alto: alto, centro: centro, rect: rect, calle: calle, girar: girar };
})();
