/**
 * Pruebas de las tablas: el widget que las dibuja y la navegación con Tab y
 * Enter, también cuando la tabla vive dentro de una cita o de una lista.
 *
 * Todo es puro: `buildTables` toma el estado y devuelve decoraciones, y los
 * comandos reciben el estado y un `dispatch`. No hace falta montar un editor.
 */
import assert from "node:assert/strict";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { buildTables, livePreview } from "../src/editor/livePreview.ts";
import { TableWidget } from "../src/editor/widgets.ts";
import { parseHTML } from "linkedom";
import { cellDisplayText, nextCell, nextRow, previousCell, tableAt, tableSource } from "../src/editor/tables.ts";

function estado(doc, anchor = doc.length, head = anchor) {
  const state = EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [markdown({ base: markdownLanguage, addKeymap: false })],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
}

/** Los widgets de tabla que salen para el documento, con su rango y su texto. */
function tablas(doc, cursor) {
  const salida = [];
  buildTables(estado(doc, cursor)).between(0, doc.length, (from, to, value) => {
    salida.push({
      from,
      to,
      block: value.spec.block === true,
      source: value.spec.widget.source,
      widgetFrom: value.spec.widget.from,
      context: value.spec.widget.context,
      marker: value.spec.widget.marker,
    });
  });
  return salida;
}

/** Ejecuta un comando y devuelve el estado resultante (o null si no actuó). */
function ejecutar(command, state) {
  let next = null;
  const handled = command({ state, dispatch: (tr) => (next = tr.state) });
  return handled ? next : null;
}

const texto = (state, cell) => state.doc.sliceString(cell.from, cell.to);
const seleccion = (state) => state.doc.sliceString(state.selection.main.from, state.selection.main.to);

const TABLA = "| a | b |\n| - | - |\n| 1 | 2 |";

// ── Primer nivel: igual que siempre ─────────────────────────────────────────
{
  const doc = `Antes\n\n${TABLA}\n\nDespués\n`;
  const [tabla, ...resto] = tablas(doc, 0);
  assert.equal(resto.length, 0);
  assert.ok(tabla.block, "la tabla es un bloque");
  assert.equal(tabla.from, 7);
  assert.equal(tabla.to, 7 + TABLA.length);
  assert.equal(tabla.source, TABLA);
  assert.equal(tabla.widgetFrom, 7);
  assert.deepEqual(tabla.context, { quoted: false, lists: 0 });

  // Cursor dentro: se edita el crudo, sin widget.
  assert.equal(tablas(doc, 10).length, 0);

  const model = tableAt(estado(doc, 10), 10);
  assert.equal(model.from, 7);
  assert.equal(model.to, 7 + TABLA.length);
  assert.equal(model.prefix, "");
  const state = estado(doc, 10);
  assert.deepEqual(
    model.rows.filter((r) => !r.delimiter).map((r) => r.cells.map((c) => texto(state, c))),
    [["a", "b"], ["1", "2"]],
  );

  // Enter en la última fila añade una fila sin prefijo, como antes.
  const enLaUltima = doc.indexOf("| 2 |") + 2;
  const tras = ejecutar(nextRow, estado(doc, enLaUltima));
  assert.equal(tras.doc.toString(), `Antes\n\n${TABLA}\n|  |  |\n\nDespués\n`);
  assert.equal(tras.selection.main.head, 7 + TABLA.length + 3);
}

// ── Tabla en una cita ───────────────────────────────────────────────────────
{
  const doc = "Texto\n\n> | a | b |\n> | - | - |\n> | 1 | 2 |\n\nFin\n";
  const inicio = doc.indexOf(">");
  const fin = doc.indexOf("\n\nFin");
  const [tabla, ...resto] = tablas(doc, 0);
  assert.equal(resto.length, 0, "un único widget");
  assert.ok(tabla.block);
  assert.equal(tabla.from, inicio, "el reemplazo empieza en el `>` de la línea");
  assert.equal(tabla.to, fin);
  assert.equal(tabla.source, TABLA, "el widget recibe el texto sin `> `");
  assert.equal(tabla.widgetFrom, inicio + 2);
  assert.deepEqual(tabla.context, { quoted: true, lists: 0 });

  // Con el cursor en cualquier punto de la tabla, incluso sobre el `>`, no hay widget.
  assert.equal(tablas(doc, doc.indexOf("1 |")).length, 0);
  assert.equal(tablas(doc, doc.indexOf("> | 1")).length, 0);

  // Celdas en coordenadas absolutas, saltándose el `> `.
  const pos = doc.indexOf("a |");
  const state = estado(doc, pos);
  const model = tableAt(state, pos);
  assert.equal(model.prefix, "> ");
  assert.deepEqual(
    model.rows.map((r) => r.cells.map((c) => texto(state, c))),
    [["a", "b"], ["-", "-"], ["1", "2"]],
  );
  assert.ok(model.rows.flatMap((r) => r.cells).every((c) => state.doc.sliceString(c.from, c.to) !== ">"));

  // Tab y Shift+Tab recorren las celdas sin pisar el prefijo.
  let s = ejecutar(nextCell, state);
  assert.equal(seleccion(s), "b");
  s = ejecutar(nextCell, s);
  assert.equal(seleccion(s), "1", "salta la fila de guiones y cae tras el `> `");
  s = ejecutar(previousCell, s);
  assert.equal(seleccion(s), "b");

  // Enter baja a la fila siguiente.
  s = ejecutar(nextRow, estado(doc, pos));
  assert.equal(seleccion(s), "1");

  // En la última fila, Enter añade una fila que sigue dentro de la cita.
  const ultima = doc.indexOf("2 |");
  s = ejecutar(nextRow, estado(doc, ultima));
  assert.equal(s.doc.toString(), "Texto\n\n> | a | b |\n> | - | - |\n> | 1 | 2 |\n> |  |  |\n\nFin\n");
  assert.equal(s.selection.main.head, fin + 1 + 2 + 2, "cursor en la primera celda nueva");
  assert.equal(s.doc.sliceString(s.selection.main.head - 2, s.selection.main.head), "| ");

  // Tab desde la última celda hace lo mismo.
  s = ejecutar(nextCell, estado(doc, ultima));
  assert.ok(s.doc.toString().includes("> | 1 | 2 |\n> |  |  |\n"));
}

// ── Tabla en una cita anidada ───────────────────────────────────────────────
{
  const doc = "> > | a | b |\n> > | - | - |\n> > | 1 | 2 |\n";
  const [tabla] = tablas(doc, doc.length);
  assert.equal(tabla.source, TABLA, "se quitan los dos `> `");
  assert.equal(tabla.from, 0);
  assert.deepEqual(tabla.context, { quoted: true, lists: 0 });

  const s = ejecutar(nextRow, estado(doc, doc.indexOf("2 |")));
  assert.equal(s.doc.toString(), "> > | a | b |\n> > | - | - |\n> > | 1 | 2 |\n> > |  |  |\n");
}

// ── Tabla en una lista con viñeta ───────────────────────────────────────────
{
  const doc = "- ítem\n\n  | a | b |\n  | - | - |\n  | 1 | 2 |\n\nFin\n";
  const [tabla, ...resto] = tablas(doc, doc.length);
  assert.equal(resto.length, 0);
  assert.ok(tabla.block);
  assert.equal(tabla.from, doc.indexOf("  |"), "el reemplazo cubre la sangría");
  assert.equal(tabla.source, TABLA, "el widget recibe el texto sin sangría");
  assert.deepEqual(tabla.context, { quoted: false, lists: 1 });
  assert.equal(tablas(doc, doc.indexOf("1 |")).length, 0);

  const pos = doc.indexOf("a |");
  const state = estado(doc, pos);
  const model = tableAt(state, pos);
  assert.equal(model.prefix, "  ");
  assert.deepEqual(
    model.rows.map((r) => r.cells.map((c) => texto(state, c))),
    [["a", "b"], ["-", "-"], ["1", "2"]],
  );

  const s = ejecutar(nextRow, estado(doc, doc.indexOf("2 |")));
  assert.equal(s.doc.toString(), "- ítem\n\n  | a | b |\n  | - | - |\n  | 1 | 2 |\n  |  |  |\n\nFin\n");
}

// ── Tabla en la primera línea del ítem: el marcador también se quita ────────
{
  const doc = "- | a | b |\n  | - | - |\n  | 1 | 2 |\n";
  const [tabla] = tablas(doc, doc.length);
  assert.equal(tabla.from, 0, "el marcador queda bajo el widget");
  assert.equal(tabla.source, TABLA, "sin el `- ` ni la sangría");
  assert.equal(tabla.widgetFrom, 2);

  // La fila nueva lleva la sangría de continuación, no el marcador.
  const s = ejecutar(nextRow, estado(doc, doc.indexOf("2 |")));
  assert.equal(s.doc.toString(), "- | a | b |\n  | - | - |\n  | 1 | 2 |\n  |  |  |\n");
}

// ── Tabla en una lista numerada ─────────────────────────────────────────────
{
  const doc = "1. ítem\n\n   | a | b |\n   | - | - |\n   | 1 | 2 |\n";
  const [tabla] = tablas(doc, 0);
  assert.equal(tabla.source, TABLA);
  assert.deepEqual(tabla.context, { quoted: false, lists: 1 });

  const primera = "1. | a | b |\n   | - | - |\n   | 1 | 2 |\n";
  const [otra] = tablas(primera, primera.length);
  assert.equal(otra.source, TABLA, "sin el `1. `");
  assert.equal(otra.from, 0);

  const pos = primera.indexOf("a |");
  let s = ejecutar(nextCell, estado(primera, pos));
  assert.equal(seleccion(s), "b");
  s = ejecutar(nextCell, s);
  assert.equal(seleccion(s), "1");
}

// ── Contenedores combinados ─────────────────────────────────────────────────
{
  const citaEnLista = "- ítem\n\n  > | a | b |\n  > | - | - |\n  > | 1 | 2 |\n";
  const [a] = tablas(citaEnLista, 0);
  assert.equal(a.source, TABLA);
  assert.deepEqual(a.context, { quoted: true, lists: 1 });
  const s = ejecutar(nextRow, estado(citaEnLista, citaEnLista.indexOf("2 |")));
  assert.ok(s.doc.toString().endsWith("  > | 1 | 2 |\n  > |  |  |\n"));

  const listaEnCita = "> - | a | b |\n>   | - | - |\n>   | 1 | 2 |\n";
  const [b] = tablas(listaEnCita, listaEnCita.length);
  assert.equal(b.source, TABLA);
  assert.deepEqual(b.context, { quoted: true, lists: 1 });
}

// ── Varias tablas: cada una con su widget, sin bajar por párrafos ───────────
{
  const doc = `${TABLA}\n\n> ${TABLA.replaceAll("\n", "\n> ")}\n\n- x\n\n  ${TABLA.replaceAll("\n", "\n  ")}\n`;
  const lista = tablas(doc, doc.length);
  assert.equal(lista.length, 3);
  assert.ok(lista.every((t) => t.source === TABLA && t.block));
  // El cursor en una no oculta las otras.
  assert.equal(tablas(doc, doc.indexOf("> | 1")).length, 2);
}


// ── El campo reutiliza o parchea al mover el cursor, sin desviarse ──────────
{
  /** Los widgets de tabla que el campo aporta al editor, como texto comparable. */
  const delCampo = (state) => {
    const salida = [];
    for (const fuente of state.facet(EditorView.decorations)) {
      if (typeof fuente === "function") continue; // los del ViewPlugin necesitan vista
      fuente.between(0, state.doc.length, (from, to, value) => {
        if (value.spec.widget?.constructor.name === "TableWidget") salida.push(`${from}-${to}:${value.spec.widget.source}`);
      });
    }
    return salida.sort();
  };
  const deCero = (state) => {
    const salida = [];
    buildTables(state).between(0, state.doc.length, (from, to, value) => salida.push(`${from}-${to}:${value.spec.widget.source}`));
    return salida.sort();
  };

  const doc = `Uno\n\n${TABLA}\n\n> ${TABLA.replaceAll("\n", "\n> ")}\n\nDos\n\n- x\n\n  ${TABLA.replaceAll("\n", "\n  ")}\n\nTres\n`;
  let state = EditorState.create({
    doc,
    selection: { anchor: 0 },
    extensions: [markdown({ base: markdownLanguage, addKeymap: false }), livePreview(), EditorState.allowMultipleSelections.of(true)],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  // El árbol completo llega al estado con la primera transacción.
  state = state.update({ selection: { anchor: 1 } }).state;
  assert.equal(delCampo(state).length, 3);

  const paradas = [
    doc.indexOf("Dos"), // fuera: se reutiliza
    doc.indexOf("| 1"), // entra en la primera
    doc.indexOf("> | a"), // salta de la primera a la de la cita
    doc.indexOf("Tres"), // sale
    doc.indexOf("  | 1"), // entra en la de la lista
    0,
  ];
  for (const pos of paradas) {
    state = state.update({ selection: { anchor: pos } }).state;
    assert.deepEqual(delCampo(state), deCero(state), `cursor en ${pos}`);
  }

  // Varias selecciones: dos tablas en crudo a la vez, y luego ninguna.
  state = state.update({
    selection: EditorSelection.create([EditorSelection.cursor(doc.indexOf("| 1")), EditorSelection.cursor(doc.indexOf("  | 1"))]),
  }).state;
  assert.equal(delCampo(state).length, 1);
  assert.deepEqual(delCampo(state), deCero(state));
  state = state.update({ selection: { anchor: doc.indexOf("Dos") } }).state;
  assert.equal(delCampo(state).length, 3);
  assert.deepEqual(delCampo(state), deCero(state));
}


// ── Celdas vacías: un rango válido, y Tab no se atasca en ellas ─────────────
{
  const doc = "| a | b |\n| - | - |\n| 1 | 2 |";
  // Enter en la última fila crea `|  |  |` y deja el cursor en su primera celda.
  let s = ejecutar(nextRow, estado(doc, doc.indexOf("2 |")));
  assert.equal(s.doc.toString(), `${doc}\n|  |  |`);
  const fila = doc.length + 1;
  assert.equal(s.selection.main.head, fila + 2);

  const model = tableAt(s, s.selection.main.head);
  const vacias = model.rows[3].cells;
  assert.equal(vacias.length, 2);
  for (const cell of vacias) {
    assert.ok(cell.from <= cell.to, `rango ${cell.from}-${cell.to} invertido`);
    assert.equal(cell.from, cell.to, "una celda vacía es un punto");
  }
  // Tras el primer espacio de cada celda, igual que el cursor de la fila nueva.
  assert.deepEqual(vacias.map((c) => c.from - fila), [2, 5]);

  // Tab pasa a la segunda celda vacía, Shift+Tab vuelve, y otro Tab añade fila.
  s = ejecutar(nextCell, s);
  assert.equal(s.selection.main.head, fila + 5, "Tab avanza a la segunda celda vacía");
  const segunda = s;
  s = ejecutar(previousCell, s);
  assert.equal(s.selection.main.head, fila + 2, "Shift+Tab vuelve a la primera");
  s = ejecutar(previousCell, s);
  assert.equal(seleccion(s), "2", "y de ahí a la última celda con texto");
  s = ejecutar(nextCell, segunda);
  assert.equal(s.doc.toString(), `${doc}\n|  |  |\n|  |  |`);

  // También con más relleno y en una tabla dentro de una cita.
  const cita = "> | a | b |\n> | - | - |\n> |    | x |";
  const st = estado(cita, cita.indexOf("x"));
  const ultima = tableAt(st, st.selection.main.head).rows[2].cells;
  assert.ok(ultima[0].from <= ultima[0].to);
  assert.equal(st.doc.sliceString(ultima[0].from - 2, ultima[0].from), "| ", "tras el primer espacio");
  assert.equal(seleccion(ejecutar(previousCell, st)), "");
}


// ── `\|` en una celda se muestra como `|` ───────────────────────────────────
{
  assert.equal(cellDisplayText("a \\| b"), "a | b");
  assert.equal(cellDisplayText("`x \\|\\| y`"), "`x || y`", "también dentro de código");
  assert.equal(cellDisplayText("sin barras"), "sin barras");
  // La barra escapada no parte la celda, y lo que se dibuja es la barra sola.
  const doc = "| a \\| b | c |\n| - | - |\n| 1 | 2 |";
  const st = estado(doc, 0);
  const cabecera = tableAt(st, 2).rows[0].cells;
  assert.equal(cabecera.length, 2);
  assert.equal(cellDisplayText(texto(st, cabecera[0])), "a | b");
}


// ── Continuación perezosa: líneas de la tabla en cita sin su `>` ────────────
{
  const doc = "> | a | b |\n| - | - |\n| 1 | 2 |\n\nFin\n";
  const [tabla, ...resto] = tablas(doc, doc.length);
  assert.equal(resto.length, 0);
  assert.equal(tabla.from, 0);
  assert.equal(tabla.to, doc.indexOf("\n\nFin"));
  assert.equal(tabla.source, TABLA, "sin `> ` en la primera y nada que quitar en las demás");
  assert.deepEqual(tabla.context, { quoted: true, lists: 0 });

  const st = estado(doc, doc.indexOf("a |"));
  const model = tableAt(st, st.selection.main.head);
  assert.deepEqual(
    model.rows.map((r) => r.cells.map((c) => texto(st, c))),
    [["a", "b"], ["-", "-"], ["1", "2"]],
  );
  let s = ejecutar(nextCell, ejecutar(nextCell, st));
  assert.equal(seleccion(s), "1", "Tab cruza a la línea perezosa");
  // La fila nueva copia el prefijo de la última línea, que aquí no lleva `>`.
  assert.equal(model.prefix, "");
  s = ejecutar(nextRow, estado(doc, doc.indexOf("2 |")));
  assert.equal(s.doc.toString(), "> | a | b |\n| - | - |\n| 1 | 2 |\n|  |  |\n\nFin\n");

  // Mezcla: sólo la última línea es perezosa.
  const mezcla = "> | a | b |\n> | - | - |\n| 1 | 2 |\n";
  const [otra] = tablas(mezcla, mezcla.length);
  assert.equal(otra.source, TABLA);
}

// ── Sangría con tabulador ────────────────────────────────────────────────────
{
  const casos = [
    ["- ítem\n\n\t| a | b |\n\t| - | - |\n\t| 1 | 2 |\n\nFin\n", "\t", { quoted: false, lists: 1 }],
    ["-\t| a | b |\n\t| - | - |\n\t| 1 | 2 |\n\nFin\n", "\t", { quoted: false, lists: 1 }],
    ["1.\t| a | b |\n\t| - | - |\n\t| 1 | 2 |\n\nFin\n", "\t", { quoted: false, lists: 1 }],
    [">\t| a | b |\n>\t| - | - |\n>\t| 1 | 2 |\n\nFin\n", ">\t", { quoted: true, lists: 0 }],
  ];
  for (const [doc, prefijo, contexto] of casos) {
    const [tabla, ...resto] = tablas(doc, doc.length);
    assert.equal(resto.length, 0, JSON.stringify(doc));
    assert.equal(tabla.source, TABLA, `sin el tabulador: ${JSON.stringify(doc)}`);
    assert.deepEqual(tabla.context, contexto);

    const st = estado(doc, doc.indexOf("a |"));
    const model = tableAt(st, st.selection.main.head);
    assert.equal(model.prefix, prefijo);
    assert.deepEqual(model.rows.map((r) => r.cells.map((c) => texto(st, c))), [["a", "b"], ["-", "-"], ["1", "2"]]);
    const s = ejecutar(nextRow, estado(doc, doc.indexOf("2 |")));
    assert.ok(s.doc.toString().includes(`| 1 | 2 |\n${prefijo}|  |  |\n`), `fila nueva con ${JSON.stringify(prefijo)}`);
  }
}

// ── Barras escapadas y celdas vacías en tablas anidadas ─────────────────────
{
  const cita = "> | a \\| b | c |\n> | - | - |\n> |  | 2 |\n\nFin\n";
  const [tabla] = tablas(cita, cita.length);
  assert.equal(tabla.source, "| a \\| b | c |\n| - | - |\n|  | 2 |");

  const st = estado(cita, cita.indexOf("c |"));
  const model = tableAt(st, st.selection.main.head);
  assert.deepEqual(model.rows[0].cells.map((c) => texto(st, c)), ["a \\| b", "c"], "la barra escapada no parte la celda");
  assert.equal(cellDisplayText(texto(st, model.rows[0].cells[0])), "a | b");
  const vacia = model.rows[2].cells[0];
  assert.equal(vacia.from, vacia.to);
  assert.equal(st.doc.sliceString(st.doc.lineAt(vacia.from).from, vacia.from), "> | ", "tras el `> |` y su primer espacio");

  // Tab desde «c» cae en la celda vacía, no en el `>` ni en la anterior.
  let s = ejecutar(nextCell, st);
  assert.equal(s.selection.main.head, vacia.from);
  s = ejecutar(nextCell, s);
  assert.equal(seleccion(s), "2");

  const lista = "- ítem\n\n  | x \\| y |  |\n  | - | - |\n  | 1 | 2 |\n";
  const sl = estado(lista, lista.indexOf("x"));
  const cabecera = tableAt(sl, sl.selection.main.head).rows[0].cells;
  assert.equal(cabecera.length, 2);
  assert.equal(texto(sl, cabecera[0]), "x \\| y");
  assert.equal(cabecera[1].from, cabecera[1].to, "la celda vacía de la lista es un punto");
  s = ejecutar(nextCell, sl);
  assert.equal(s.selection.main.head, cabecera[1].from, "Tab llega a la celda vacía");
  s = ejecutar(nextCell, s);
  assert.equal(seleccion(s), "1");
}


// ── Tabla en la línea del ítem: conserva su número o su viñeta ──────────────
{
  const nodoTabla = (state) => {
    let nodo = null;
    ensureSyntaxTree(state, state.doc.length, 5000).iterate({
      enter: (n) => {
        if (!nodo && n.name === "Table") nodo = n.node;
      },
    });
    return nodo;
  };
  const casos = [
    ["1. | g | h |\n   | - | - |\n   | 1 | 2 |\n", { text: "1.", ordered: true }],
    ["7) | g | h |\n   | - | - |\n   | 1 | 2 |\n", { text: "7)", ordered: true }],
    ["- | a | b |\n  | - | - |\n  | 1 | 2 |\n", { text: "-", ordered: false }],
    ["> - | a | b |\n>   | - | - |\n>   | 1 | 2 |\n", { text: "-", ordered: false }],
    ["- x\n  - | a | b |\n    | - | - |\n    | 1 | 2 |\n", { text: "-", ordered: false }],
  ];
  for (const [doc, marcador] of casos) {
    const [tabla] = tablas(doc, doc.length);
    assert.deepEqual(tabla.marker, marcador, `widget: ${JSON.stringify(doc)}`);
    // Lo mismo por el camino del nodo (el del parche al mover el cursor).
    assert.deepEqual(tableSource(estado(doc), nodoTabla(estado(doc))).marker, marcador);
  }

  // Bajo el ítem, con el marcador en otra línea, o fuera de listas: nada.
  for (const doc of [
    "- ítem\n\n  | a | b |\n  | - | - |\n  | 1 | 2 |\n",
    "1. ítem\n\n   | a | b |\n   | - | - |\n   | 1 | 2 |\n",
    "> | a | b |\n> | - | - |\n> | 1 | 2 |\n",
    `${TABLA}\n`,
  ]) {
    assert.equal(tablas(doc, doc.length)[0].marker, null, JSON.stringify(doc));
  }

  // Con otro marcador, el widget es otro aunque la tabla sea la misma.
  const lineas = [{ from: 3, text: "| a |" }];
  const ctx = { quoted: false, lists: 1 };
  assert.ok(!new TableWidget(lineas, ctx, { text: "1.", ordered: true }).eq(new TableWidget(lineas, ctx, { text: "2.", ordered: true })));
  assert.ok(new TableWidget(lineas, ctx, { text: "1.", ordered: true }).eq(new TableWidget(lineas, ctx, { text: "1.", ordered: true })));
}

// ── El DOM del widget: marcador a la izquierda y el clic en su celda ────────
{
  const { document, Event } = parseHTML("<!doctype html><html><body></body></html>");
  globalThis.document = document;
  const dibujar = (doc) => {
    let widget = null;
    buildTables(estado(doc)).between(0, doc.length, (_f, _t, v) => (widget = v.spec.widget));
    const despachos = [];
    const vista = { dispatch: (spec) => despachos.push(spec), focus: () => {} };
    return { dom: widget.toDOM(vista), despachos };
  };
  const pulsar = (el) => {
    const evento = new Event("mousedown", { bubbles: true, cancelable: true });
    el.dispatchEvent(evento);
  };

  const numerada = "Antes\n\n1. | g | h |\n   | - | - |\n   | 1 | 2 |\n";
  const { dom, despachos } = dibujar(numerada);
  assert.ok(dom.classList.contains("has-marker"));
  const marca = dom.querySelector(".cm-md-table-marker");
  assert.equal(marca.textContent, "1.", "el número tal cual del archivo");
  assert.equal(dom.firstChild, marca, "a la izquierda de la tabla");
  assert.ok(dom.querySelector(".cm-md-table-scroll table"));

  for (const [celda, esperado] of [["g", "g"], ["h", "h"], ["2", "2"]]) {
    const el = [...dom.querySelectorAll("th, td")].find((c) => c.textContent === celda);
    pulsar(el);
    const { anchor, head } = despachos.at(-1).selection;
    assert.equal(numerada.slice(anchor, head), esperado, `el clic en «${celda}» cae en su celda`);
  }

  const vinyeta = dibujar("- | a | b |\n  | - | - |\n  | 1 | 2 |\n").dom;
  assert.ok(vinyeta.querySelector(".cm-md-table-marker .cm-md-bullet"), "la viñeta de la vista viva");

  const sinMarca = dibujar("- ítem\n\n  | a | b |\n  | - | - |\n  | 1 | 2 |\n").dom;
  assert.ok(!sinMarca.classList.contains("has-marker"));
  assert.equal(sinMarca.querySelector(".cm-md-table-marker"), null);
  assert.equal(sinMarca.firstChild.tagName, "TABLE");
  delete globalThis.document;
}

console.log("tablas: ok");
