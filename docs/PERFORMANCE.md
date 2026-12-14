# Rendimiento y accesibilidad

## Línea base de la Fase 9

Medición local con `npm run build` en septiembre de 2026:

| Métrica | Antes de la carga diferida | Actual |
| --- | ---: | ---: |
| JavaScript inicial | ~435.700 bytes | 409.855 bytes |
| JavaScript inicial comprimido | ~152 KB gzip | 143 KB gzip |
| Tiempo de build local | ~1,1 s | 2,35 s* |

La primera cifra corresponde al último bundle generado antes de diferir los
diálogos de GitHub; la reducción es de aproximadamente 5,9 %. El tiempo de
build depende de la caché y del equipo, por eso no se usa como tiempo de inicio
de la aplicación. GitHub (`~16 KB`) y Mermaid (`~94 KB`) aparecen ahora en
chunks separados y se solicitan sólo al utilizarlos.

## Medición de diciembre de 2026

Medición local con `npm run build && npm run bundle` (versión 0.5.5). El script
`scripts/bundle-size.mjs` lee `dist/index.html`, toma el módulo de entrada y los
`modulepreload` como JavaScript inicial, el CSS enlazado aparte, y lista el
resto de `dist/assets/*.js` como chunks diferidos (bruto y gzip con `node:zlib`).

| Métrica | Septiembre de 2026 | Diciembre de 2026 |
| --- | ---: | ---: |
| Entrada `index-*.js` (bruto) | 409.855 bytes | 410.970 bytes |
| Entrada `index-*.js` (gzip) | 143 KB | 140,7 KB |
| JavaScript inicial total (bruto) | — | 768.698 bytes |
| JavaScript inicial total (gzip) | — | 254,3 KB |
| CSS inicial (bruto / gzip) | — | 54.335 bytes / 10,1 KB |

La base de septiembre solo contaba el módulo de entrada; ahí la variación es de
+0,3 % en bruto y −1,6 % en gzip. Lo que el script añade es que el HTML
precarga además dos chunks compartidos: `dist-*.js` (311.227 bytes, 97,7 KB
gzip) y `src-*.js` (46.346 bytes, 15,8 KB gzip), más uno de 155 bytes. Con ellos,
el JavaScript inicial real es de ~769 KB en bruto y ~254 KB gzip; conviene
medir siempre el total y no solo la entrada.

Chunks diferidos más grandes (se piden solo al usarlos; en total hay 216
archivos, 4.634.133 bytes en bruto y ~1.381 KB gzip):

| Chunk | Bruto | Gzip |
| --- | ---: | ---: |
| `chunk-FOHPRMQF-*` | 662.096 bytes | 138,9 KB |
| `cytoscape.esm-*` | 434.858 bytes | 133,6 KB |
| `katex-*` (dos copias) | ~259.000 bytes c/u | ~75 KB c/u |
| `chunk-DU6HZSFF-*` | 235.611 bytes | 34,7 KB |
| `architectureDiagram-*` | 148.870 bytes | 39,9 KB |
| `sequenceDiagram-*` | 115.739 bytes | 29,6 KB |
| `githubDialog-*` | 16.210 bytes | 4,9 KB |

El resto son diagramas de Mermaid y lenguajes de resaltado de código (de 0,1 a
36 KB cada uno). Hay dos copias de KaTeX (~259 KB cada una), una posible
duplicación que queda por investigar.

### Arranque medido por CDP (modo dev)

`src/main.ts` deja dos marcas de `performance`: `unfold:listo` (al poner
`data-ready`) y `unfold:visible` (tras `appWindow.show()`). Se leen desde fuera
conectando a WebView2 con `--remote-debugging-port=9222`, junto con
`domContentLoadedEventEnd` de la entrada `navigation`. Tiempos en milisegundos
desde el inicio de la navegación, con la app en **modo desarrollo**
(`npm start`: Vite sirviendo módulos sin empaquetar, Rust ya compilado):

| Arranque | DOM listo | `unfold:listo` | `unfold:visible` |
| --- | ---: | ---: | ---: |
| 1 (Vite en frío) | 2.299 | 2.737 | 2.788 |
| 2 | 2.048 | 2.489 | 2.535 |
| 3 | 1.998 | 2.322 | 2.377 |
| **Mediana** | **2.048** | **2.489** | **2.535** |

Es una cifra de desarrollo, no de producción: Vite transforma y sirve cientos
de módulos sueltos y no hay minificación, así que el arranque instalado será
bastante menor y esta serie solo sirve para comparar cambios entre sí. Un
arranque adicional (2.366 ms hasta `unfold:listo`) no se incluye porque el
script leyó antes de que existiera la marca `visible`; la carrera ya está
corregida. Para repetirlo, el kit del
probador (`conectar.mjs`) vive fuera del repo, en `%TEMP%\unfold-probador`.

## Auditoría rápida

- Los overlays declaran `role`, `aria-modal`, nombre accesible y foco atrapado.
- Escape cierra el overlay superior y restaura el foco anterior.
- El conflicto se anuncia como `role="alert"`.
- Campos y controles iconográficos del panel de búsqueda tienen nombres
  accesibles.
- Paneles plegados usan `inert` para quedar fuera del teclado y del árbol de
  accesibilidad.

\* El tiempo incluye la generación completa del bundle y no es comparable
directamente con una medición de arranque en producción.
