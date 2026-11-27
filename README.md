# LoToWarehouse

Seguimiento diario de SKU por posición y ocupación del depósito CD Neuquén (Logística Total SRL).

- Web: https://jorgevichdarian.github.io/lotowarehouse/ (GitHub Pages desde la carpeta `/docs`, rama main).
- `docs/`: la app publicada (index.html, deposito.js/.css, semilla.js con el layout inicial, skus.json con el maestro de artículos de Chess, croquis.png, Leaflet y la conexión a Firebase de LoToDeliver).
- Firebase: mismo proyecto que LoToDeliver (`lotodeliver-default-rtdb`). Rutas `deposito/layout`, `deposito/dias/{día}/pos`, `deposito/resumen/{día}`, `deposito/skus`. Regla en `reglas.json` (nodo `deposito`).
- `scripts/semilla-lotowarehouse.py`: regenera `semilla.js` desde la planilla Layout.
