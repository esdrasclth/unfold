/**
 * Pruebas del destino de los enlaces: qué dirección sale de una posición.
 *
 * `urlAtState` toma un estado, así que se prueba sin editor ni DOM.
 */
import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { urlAtState } from "../src/editor/links.ts";

function estado(doc) {
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, addKeymap: false })],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
}

/** Destino en la primera aparición de `donde` (su segundo carácter). */
const en = (doc, donde) => urlAtState(estado(doc), doc.indexOf(donde) + 1);

assert.equal(en("Mira https://unfold.brandsofts.com hoy", "https://unfold"), "https://unfold.brandsofts.com", "URL suelta");
assert.equal(en("Mira www.ejemplo.com hoy", "www.ejemplo"), "https://www.ejemplo.com", "www. suelta se normaliza a https");
assert.equal(en("Escribe a a@b.com hoy", "a@b"), "mailto:a@b.com", "correo suelto se normaliza a mailto");
assert.equal(en("Mira [texto](https://x.org) hoy", "texto"), "https://x.org", "enlace normal, sobre el texto");
assert.equal(en("Mira [texto](https://x.org) hoy", "https://x.org"), "https://x.org", "enlace normal, sobre la URL");
assert.equal(en("Mira <https://x.org> hoy", "https://x.org"), "https://x.org", "autolink <…>");
assert.equal(en("Mira https://x.com. Fin", "https://x.com"), "https://x.com", "la puntuacion final no entra");
assert.equal(en("Mira https://x.com hoy", "hoy"), null, "fuera de todo enlace no hay destino");
assert.equal(urlAtState(estado("Sin enlaces"), 3), null, "documento sin enlaces");

console.log("9 de 9 pruebas de enlaces correctas");
