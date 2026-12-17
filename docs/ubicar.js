// LoToWarehouse · dónde guardar un ingreso (lo usan la web y el celular)
// Reglas (17/12/2026):
//  1. Litro (cerveza de litro en vidrio) va solo a los bloques de litro del alero. El pulmón de lata solo recibe latas.
//  2. Todos los pallets de un mismo SKU juntos: si ya hay en el depósito, el ingreso va al mismo bloque.
//  3. De la pared hacia adelante: la fila 1 es la que da a la calle del autoelevador y cada columna es un carril.
//     Un carril se llena desde el fondo: el autoelevador solo llega a las posiciones vacías que están delante del
//     primer pallet del carril (y arriba de ese pallet si la pila tiene lugar). Nunca se sugiere una posición que
//     quede tapada, y los pasos salen ordenados del fondo hacia la calle.
//  4. FEFO sin mover pallets: lo que queda adelante se saca primero, así que un ingreso solo se pone delante de
//     pallets del mismo SKU que vencen igual o después. Si trae fecha más nueva que lo que ya hay en el carril, va a
//     un carril vacío (calle por vencimiento). No se mezclan SKUs en un carril.
//  5. Si el SKU no está en el depósito (o no entra en su bloque), se usan las posiciones de respaldo (plan
//     sugerido / categoría ABC) y se agrupan alrededor de la primera, llenando cada carril desde el fondo.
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
    var tengo = function (k) { return its(k).concat(usado[k] ? [{ s: s, p: usado[k], v: v }] : []); };
    var libre = function (k) { return Math.max(0, o.cap(k) - ocupado(k) - (usado[k] || 0)); };
    var carril = function (b, c) { return o.celdas(b).filter(function (x) { return x.c === c; }).sort(function (p, q) { return q.f - p.f; }); };
    // posiciones donde el autoelevador puede dejar un pallet de este SKU en el carril, del fondo a la calle.
    // [] si el carril tiene otro SKU o si el ingreso vence después que lo que ya está en el carril (rompe FEFO).
    var huecos = function (b, c) {
      var lista = [], minV = '';
      var cel = carril(b, c);
      for (var i = 0; i < cel.length; i++) {
        var t = tengo(cel[i].k);
        if (t.some(function (x) { return String(x.s) !== s; })) return [];
        if (t.length) {
          lista = []; // lo que está detrás de un pallet ya no se alcanza
          t.forEach(function (x) { if (x.v && (!minV || x.v < minV)) minV = x.v; });
        }
        if (libre(cel[i].k) > 0) lista.push(cel[i].k);
      }
      return v && minV && v > minV ? [] : lista;
    };
    var resto = n;
    var llenar = function (b, c) { huecos(b, c).forEach(function (k) { if (resto <= 0) return; var a = Math.min(libre(k), resto); agregar(k, a); resto -= a; }); };
    var columnas = function (b) { var cs = []; o.celdas(b).forEach(function (x) { if (cs.indexOf(x.c) < 0) cs.push(x.c); }); return cs; };
    var vacio = function (b, c) { return carril(b, c).every(function (x) { return !tengo(x.k).length; }); };
    // 1) dónde está hoy el SKU (solo bloques permitidos de almacenamiento)
    var grupos = {};
    Object.keys(o.bloques).forEach(function (id) {
      var b = o.bloques[id]; if (!permitido(b, o.uso)) return;
      o.celdas(b).forEach(function (x) {
        var mios = its(x.k).filter(function (i) { return String(i.s) === s; }); if (!mios.length) return;
        var g = grupos[id] || (grupos[id] = { b: b, lanes: [], pal: 0 });
        if (g.lanes.indexOf(x.c) < 0) g.lanes.push(x.c);
        g.pal += suma(mios);
      });
    });
    var casa = Object.keys(grupos).map(function (id) { return grupos[id]; }).sort(function (a, b) { return b.pal - a.pal; })[0];
    if (casa && n) {
      var lk = casa.lanes, dLane = function (c) { return Math.min.apply(null, lk.map(function (l) { return Math.abs(l - c); })); };
      // a) delante de lo que ya tiene, en sus carriles (si no rompe FEFO)
      lk.slice().sort(function (p, q) { return p - q; }).forEach(function (c) { llenar(casa.b, c); });
      // b) carriles vacíos del mismo bloque, los más cercanos primero
      columnas(casa.b).filter(function (c) { return lk.indexOf(c) < 0 && vacio(casa.b, c); })
        .sort(function (p, q) { return dLane(p) - dLane(q) || p - q; }).forEach(function (c) { llenar(casa.b, c); });
    }
    // 2) sin lugar junto a lo que ya hay (o SKU nuevo): respaldo, agrupado alrededor de la primera posición
    var resp = (o.respaldo || []).filter(function (k, i, l) { return l.indexOf(k) === i && permitido(o.bloques[k.split('|')[0]], o.uso); });
    while (resto > 0) {
      var semilla = resp.filter(function (k) { var b = o.bloques[k.split('|')[0]]; return b && libre(k) > 0 && huecos(b, +k.split('|')[1].split('-')[1]).length; })[0];
      if (!semilla) break;
      var b2 = o.bloques[semilla.split('|')[0]], c0 = +semilla.split('|')[1].split('-')[1], antes = resto;
      columnas(b2).sort(function (p, q) { return Math.abs(p - c0) - Math.abs(q - c0) || p - q; }).forEach(function (c) { if (resto > 0) llenar(b2, c); });
      if (resto === antes) break;
    }
    // pasos del fondo hacia la calle
    var fila = function (k) { return +k.split('|')[1].split('-')[0]; };
    dest.sort(function (p, q) { return fila(q.k) - fila(p.k); });
    return { dest: dest, mov: mov, casa: casa ? casa.b.id : '', falta: Math.max(0, resto) };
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
