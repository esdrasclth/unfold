// Mide el bundle inicial de `dist/`: lo que el WebView descarga antes de pintar.
// Uso: npm run build && npm run bundle
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(raiz, "dist");
const indice = join(dist, "index.html");

if (!existsSync(indice)) {
  console.error("No existe dist/index.html: corre `npm run build` primero.");
  process.exit(1);
}

const html = readFileSync(indice, "utf8");

function atributo(etiqueta, nombre) {
  const m = new RegExp(`${nombre}\\s*=\\s*["']([^"']+)["']`, "i").exec(etiqueta);
  return m ? m[1] : null;
}

function etiquetas(patron) {
  return [...html.matchAll(patron)].map((m) => m[0]);
}

// Las rutas del HTML son absolutas respecto a dist (p. ej. /assets/index-xxx.js).
const aRuta = (url) => join(dist, url.replace(/^\.?\//, ""));

const js = new Set();
for (const t of etiquetas(/<script\b[^>]*type=["']module["'][^>]*>/gi)) {
  const src = atributo(t, "src");
  if (src) js.add(src);
}
for (const t of etiquetas(/<link\b[^>]*rel=["']modulepreload["'][^>]*>/gi)) {
  const href = atributo(t, "href");
  if (href) js.add(href);
}
const css = new Set();
for (const t of etiquetas(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi)) {
  const href = atributo(t, "href");
  if (href) css.add(href);
}

function medir(url) {
  const datos = readFileSync(aRuta(url));
  return { url, bruto: datos.length, gzip: gzipSync(datos).length };
}

const nf = new Intl.NumberFormat("es-ES");
const fmt = (n) => nf.format(n);
const kb = (n) => `${(n / 1024).toFixed(1).replace(".", ",")} KB`;

function imprimir(titulo, lista) {
  console.log(`\n${titulo}`);
  for (const f of lista) {
    console.log(`  ${f.url.padEnd(40)} ${fmt(f.bruto).padStart(10)} bytes  ${kb(f.gzip).padStart(10)} gzip`);
  }
  const bruto = lista.reduce((a, f) => a + f.bruto, 0);
  const gzip = lista.reduce((a, f) => a + f.gzip, 0);
  console.log(`  ${"Total".padEnd(40)} ${fmt(bruto).padStart(10)} bytes  ${kb(gzip).padStart(10)} gzip`);
}

const jsInicial = [...js].map(medir);
const cssInicial = [...css].map(medir);
imprimir("JavaScript inicial (entrada + modulepreload)", jsInicial);
imprimir("CSS inicial", cssInicial);

const iniciales = new Set(jsInicial.map((f) => f.url.replace(/^\.?\//, "")));
const carpeta = join(dist, "assets");
const diferidos = existsSync(carpeta)
  ? readdirSync(carpeta)
      .filter((n) => n.endsWith(".js"))
      .map((n) => `assets/${n}`)
      .filter((u) => !iniciales.has(u))
      .map(medir)
      .sort((a, b) => b.bruto - a.bruto)
  : [];

if (diferidos.length) imprimir("Chunks diferidos (se piden al usarlos)", diferidos);
else console.log("\nNo hay chunks diferidos.");
