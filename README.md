# LoToWarehouse

Seguimiento diario de SKU por posición y ocupación del depósito CD Neuquén (Logística Total SRL).

- Web: https://jorgevichdarian.github.io/lotowarehouse/ (GitHub Pages desde la carpeta `/docs`, rama main).
- App del celular: https://jorgevichdarian.github.io/lotowarehouse/movil/ (`docs/movil/`). Ver depósito, buscar SKU, ingresos, rotación (mover pallets, rotación por vencimiento, inventario rotativo) y abastecimiento de canchas. Se instala desde el navegador con "Agregar a pantalla de inicio".
- `docs/`: la app publicada (index.html, deposito.js/.css, semilla.js con el layout inicial, skus.json con el maestro de artículos de Chess, Leaflet y la conexión a Firebase de LoToDeliver).
- Usuarios: pestaña Usuarios de la web (solo supervisores). Roles: supervisor (todo + usuarios), líder (posiciones, layout, categorías, SKUs), analista (posiciones, categorías, SKUs, reportes), operario (app del celular; en la web solo mira). Se guardan en `deposito/usuarios/{uid}`; un modulador de LoToDeliver entra como supervisor la primera vez.
- Firebase: mismo proyecto que LoToDeliver (`lotodeliver-default-rtdb`). Rutas `deposito/layout`, `deposito/dias/{día}/pos`, `deposito/resumen/{día}`, `deposito/skus`, `deposito/movimientos/{día}` (registro del celular), `deposito/asig` (SKU de cada frente de cancha) y `deposito/conteos` (último conteo por posición). Regla en `reglas.json` (nodo `deposito`).
- `scripts/semilla-lotowarehouse.py`: regenera `docs/semilla.js` desde la planilla Layout (CSV) y el croquis (`scripts/datos/croquis.png`, de donde toma la categoría A/B/C por color). Uso: `python3 scripts/semilla-lotowarehouse.py layout.csv scripts/datos/croquis.png`.
