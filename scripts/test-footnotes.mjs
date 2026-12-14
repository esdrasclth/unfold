/**
 * Pruebas de las notas al pie en la vista viva.
 *
 * Igual que la vista previa, se ejercitan sin DOM: `footnotesOf` da el modelo
 * (referencias numeradas y definiciones) y `buildFootnotes` las decoraciones.
 */
import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { buildFootnotes, footnotesOf } from "../src/editor/footnotes.ts";

let total = 0;
const prueba = (nombre, fn) => {
  fn();
  total++;
};

function estado(doc, cursor = doc.length) {
  const state = EditorState.create({
    doc,
    selection: { anchor: cursor },
    extensions: [markdown({ base: markdownLanguage, addKeymap: false })],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
}

function decoraciones(doc, cursor) {
  const { all } = buildFootnotes(estado(doc, cursor), [{ from: 0, to: doc.length }]);
  const salida = [];
  all.between(0, doc.length, (from, to, value) => {
    salida.push({
      from,
      to,
      texto: doc.slice(from, to),
      clase: value.spec.class ?? null,
      widget: value.spec.widget ?? null,
    });
  });
  return salida;
}

const doc = "Uno[^b] dos[^a] otra vez[^b].\n\n[^a]: Texto A\n[^b]: Texto B\n";

prueba("numeración por orden de aparición, con ids repetidas", () => {
  const { references } = footnotesOf(estado(doc));
  assert.deepEqual(references.map((r) => [r.id, r.number]), [["b", 1], ["a", 2], ["b", 1]]);
});

prueba("las definiciones heredan el número de su referencia", () => {
  const { definitions } = footnotesOf(estado(doc));
  assert.deepEqual(definitions.map((d) => [d.id, d.number, d.text]), [["a", 2, "Texto A"], ["b", 1, "Texto B"]]);
});

prueba("cursor fuera: la referencia se sustituye por un superíndice con el texto como título", () => {
  const lista = decoraciones(doc, doc.length);
  const ref = lista.find((d) => d.texto === "[^a]");
  assert.ok(ref?.widget, "la referencia debería ser un widget");
  assert.equal(ref.widget.number, 2);
  const el = { dataset: {}, setAttribute() {} };
  globalThis.document = { createElement: () => el };
  ref.widget.toDOM();
  assert.equal(el.title, "Texto A");
  assert.equal(el.textContent, "2");
  assert.equal(el.dataset.footnote, "a");
  delete globalThis.document;
});

prueba("cursor dentro de la referencia: se muestra el texto crudo", () => {
  const lista = decoraciones(doc, doc.indexOf("[^a]") + 2);
  assert.ok(!lista.some((d) => d.texto === "[^a]"), "no debería sustituirse");
  assert.ok(lista.some((d) => d.texto === "[^b]"), "las demás sí");
});

prueba("la línea de definición lleva su clase y el marcador pasa a número", () => {
  const lista = decoraciones(doc, 0);
  const linea = lista.find((d) => d.clase === "cm-md-footnote-def" && d.from === doc.indexOf("[^a]:"));
  assert.ok(linea, "falta la clase de línea");
  const marcador = lista.find((d) => d.from === doc.indexOf("[^a]:") && d.widget);
  assert.equal(marcador.texto, "[^a]: ");
  assert.equal(marcador.widget.number, 2);
});

prueba("cursor en la línea de definición: el marcador se queda crudo", () => {
  const lista = decoraciones(doc, doc.indexOf("Texto A"));
  assert.ok(lista.some((d) => d.clase === "cm-md-footnote-def"));
  assert.ok(!lista.some((d) => d.from === doc.indexOf("[^a]:") && d.widget));
});

prueba("referencia sin definición: título «Nota sin definir»", () => {
  const { references, definitions } = footnotesOf(estado("Hola[^x] fin"));
  assert.equal(references.length, 1);
  assert.equal(definitions.length, 0);
  const lista = decoraciones("Hola[^x] fin", 12);
  assert.equal(lista[0].widget.text, null);
});

prueba("nada dentro de código en línea ni en bloque", () => {
  const codigo = "Mira `a[^1]` y\n\n```\n[^2]\n[^2]: x\n```\n\n    [^3]\n";
  const modelo = footnotesOf(estado(codigo));
  assert.equal(modelo.references.length, 0);
  assert.equal(modelo.definitions.length, 0);
});

prueba("nada dentro del frontmatter", () => {
  const modelo = footnotesOf(estado("---\ntitulo: [^1]\n---\n\nTexto[^1]\n"));
  assert.equal(modelo.references.length, 1);
  assert.equal(modelo.references[0].from, "---\ntitulo: [^1]\n---\n\nTexto".length);
});

prueba("solo se decora lo visible", () => {
  const { all } = buildFootnotes(estado(doc), [{ from: 0, to: 5 }]);
  let n = 0;
  all.between(0, doc.length, () => n++);
  assert.equal(n, 1);
});

console.log(`${total} de ${total} pruebas de notas al pie correctas`);
