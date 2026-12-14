import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type StateCommand } from "@codemirror/state";
import type { SyntaxNode, TreeCursor } from "@lezer/common";

export interface TableCell {
  /** Inicio del contenido de la celda, ya sin los espacios de relleno. */
  from: number;
  to: number;
}

export interface TableRow {
  cells: TableCell[];
  /** La fila de guiones (`| --- |`) sólo define alineación, no se navega. */
  delimiter: boolean;
}

export interface TableModel {
  from: number;
  to: number;
  rows: TableRow[];
  /**
   * Lo que precede a las filas dentro de una cita o una lista (`> `, la sangría
   * del ítem). Una fila nueva lo repite para seguir dentro del contenedor.
   */
  prefix: string;
}

/** Una línea de la tabla ya sin el prefijo de su contenedor. */
export interface TableLine {
  /** Posición absoluta en el documento del primer carácter de `text`. */
  from: number;
  text: string;
}

/** Dónde vive la tabla: lo que el widget necesita para no perder el contexto. */
export interface TableContext {
  /** Está dentro de al menos una cita. */
  quoted: boolean;
  /** Cuántas listas la contienen. */
  lists: number;
}

/** Una tabla localizada en el documento, lista para dibujar o navegar. */
export interface TableSource {
  /** Desde el principio de su primera línea, prefijo incluido. */
  from: number;
  /** Hasta el final de su última línea. */
  to: number;
  lines: TableLine[];
  context: TableContext;
  prefix: string;
  /**
   * El marcador del ítem cuando la tabla empieza en su misma línea
   * (`1. | a |`, `- | a |`). Queda bajo el widget, que lo dibuja por su
   * cuenta para que el ítem no pierda su número o su viñeta.
   */
  marker: TableMarker | null;
}

/** Marcador de lista tal como está en el archivo. */
export interface TableMarker {
  text: string;
  ordered: boolean;
}

/**
 * El marcador del ítem que contiene la tabla, si está en su primera línea. Se
 * toma del `ListMark` del árbol, no del texto: sólo el del padre directo,
 * que es el ítem al que pertenece la tabla.
 */
function itemMarker(state: EditorState, table: SyntaxNode, lineFrom: number): TableMarker | null {
  const item = table.parent;
  if (item?.name !== "ListItem") return null;
  const mark = item.getChild("ListMark");
  if (!mark || mark.from < lineFrom || mark.to > table.from) return null;
  const text = state.doc.sliceString(mark.from, mark.to);
  return { text, ordered: /\d/.test(text) };
}

const DELIMITER_ROW = /^[\s|:-]+$/;

/**
 * Localiza las celdas de una línea de tabla en coordenadas absolutas del
 * documento. Respeta las barras escapadas (`\|`), que forman parte del texto.
 */
function cellsOfLine(text: string, offset: number): TableCell[] {
  const bounds: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "|" && text[i - 1] !== "\\") bounds.push(i);
  }
  if (bounds.length === 0) return [];

  const cells: TableCell[] = [];
  const trimmed = text.trimEnd();
  const startsWithPipe = trimmed.trimStart().startsWith("|");

  for (let i = 0; i < bounds.length; i++) {
    const start = bounds[i] + 1;
    const end = i + 1 < bounds.length ? bounds[i + 1] : trimmed.length;
    // Sin barra final, el texto tras la última barra sigue siendo una celda.
    if (i + 1 >= bounds.length && trimmed.slice(start).trim() === "") break;

    cells.push(cellOf(text, start, end, offset));
  }

  // Con barra inicial, lo anterior a ella es relleno, no una celda.
  if (!startsWithPipe && bounds[0] > 0) {
    cells.unshift(cellOf(text, 0, bounds[0], offset));
  }

  return cells;
}

/**
 * El texto que una celda muestra. En GFM `\|` es la forma de escribir una barra
 * dentro de una celda sin cerrarla, y se lee como `|` incluso dentro de un
 * código en línea: el escape sólo existe para la tabla, así que se deshace
 * antes de interpretar nada más.
 */
export function cellDisplayText(raw: string): string {
  return raw.replaceAll("\\|", "|");
}

/**
 * La celda entre `start` y `end` de la línea, sin el relleno. Una celda en
 * blanco no tiene contenido que acotar: quitarle el relleno por los dos lados
 * daba un rango al revés (`from > to`) y Tab no la encontraba. Se queda en un
 * punto tras el primer espacio, donde Enter deja el cursor en una fila nueva.
 */
function cellOf(text: string, start: number, end: number, offset: number): TableCell {
  const slice = text.slice(start, end);
  if (slice.trim() === "") {
    const at = offset + start + Math.min(1, slice.length);
    return { from: at, to: at };
  }
  const lead = slice.length - slice.trimStart().length;
  const trail = slice.length - slice.trimEnd().length;
  return { from: offset + start + lead, to: offset + end - trail };
}

/**
 * Construye el modelo a partir de las líneas ya sin prefijo. Cada línea trae
 * su posición absoluta, así que las celdas caen en el documento real aunque
 * entre una línea y la siguiente haya un `> ` o una sangría que no cuentan.
 */
export function parseTableLines(lines: readonly TableLine[], prefix = ""): TableModel {
  const rows: TableRow[] = [];
  for (const line of lines) {
    if (line.text.trim().length === 0) continue;
    rows.push({
      cells: cellsOfLine(line.text, line.from),
      delimiter: DELIMITER_ROW.test(line.text) && line.text.includes("-"),
    });
  }
  const first = lines[0];
  const last = lines[lines.length - 1];
  return {
    from: first?.from ?? 0,
    to: last ? last.from + last.text.length : 0,
    rows,
    prefix,
  };
}

/** Parte un texto de tabla sin prefijos en líneas con su posición absoluta. */
export function splitTableSource(source: string, from: number): TableLine[] {
  const lines: TableLine[] = [];
  let offset = from;
  for (const text of source.split("\n")) {
    lines.push({ from: offset, text });
    offset += text.length + 1;
  }
  return lines;
}

/** Construye el modelo de una tabla a partir de su texto fuente. */
export function parseTableSource(source: string, from: number): TableModel {
  return parseTableLines(splitTableSource(source, from));
}

const LISTS = new Set(["BulletList", "OrderedList"]);

/**
 * Localiza las líneas de un nodo `Table`. En una tabla de primer nivel son las
 * líneas enteras, como siempre. Dentro de una cita o de una lista, cada línea
 * empieza donde el analizador dice que empieza su fila: el hijo directo de
 * `Table` en esa línea (cabecera, delimitador o fila) ya viene detrás del `> `,
 * de la sangría de continuación o, en la primera línea, del marcador de lista.
 * Así no se reinterpreta a mano la sintaxis de los contenedores.
 */
export function tableSource(state: EditorState, node: SyntaxNode): TableSource {
  const context: TableContext = { quoted: false, lists: 0 };
  for (let up = node.parent; up; up = up.parent) {
    if (up.name === "Blockquote") context.quoted = true;
    else if (LISTS.has(up.name)) context.lists++;
  }
  return readTable(state, node.cursor(), context);
}

/**
 * Lo mismo que `tableSource`, sobre un cursor ya situado en el `Table` y con el
 * contexto que el llamante conoce por haber bajado hasta ahí. Es la versión de
 * `buildTables`, que recorre miles de tablas en cada transacción: el cursor no
 * reserva un objeto por nodo y no hace falta subir por los padres. El cursor
 * vuelve al `Table` al terminar.
 */
export function readTable(state: EditorState, cursor: TreeCursor, context: TableContext): TableSource {
  const doc = state.doc;
  const from = cursor.from;
  const first = doc.lineAt(from);
  const last = doc.lineAt(cursor.to);

  // Sólo cuelga de un contenedor si hay cita o lista: el padre de una tabla
  // es el documento, una cita o un ítem, y no hay ítem sin lista.
  if (!context.quoted && context.lists === 0) {
    return {
      from: first.from,
      to: last.to,
      lines: splitTableSource(doc.sliceString(first.from, last.to), first.from),
      context,
      prefix: "",
      marker: null,
    };
  }

  // Sólo una tabla en una lista puede llevar marcador; pedir el nodo cuesta un
  // objeto, pero únicamente para estas.
  const marker = context.lists > 0 ? itemMarker(state, cursor.node, first.from) : null;

  // Los hijos vienen en orden, así que las líneas se recorren a la vez que
  // ellos: el primer hijo de cada línea marca dónde empieza su fila.
  const lines: TableLine[] = [];
  let line = first;
  let start = from;
  const close = (): void => {
    lines.push({ from: start, text: doc.sliceString(start, line.to) });
  };
  if (cursor.firstChild()) {
    do {
      if (cursor.from <= line.to || cursor.name === "QuoteMark") continue;
      close();
      // Una línea sin hijos propios (no debería pasar) cuenta entera.
      line = doc.line(line.number + 1);
      while (cursor.from > line.to) {
        start = line.from;
        close();
        line = doc.line(line.number + 1);
      }
      start = cursor.from;
    } while (cursor.nextSibling());
    cursor.parent();
  }
  close();
  while (line.number < last.number) {
    line = doc.line(line.number + 1);
    start = line.from;
    close();
  }

  // La fila nueva copia el prefijo de la última línea, que siempre es de
  // continuación: el marcador de lista de la primera no se repite.
  const prefix = last.number === first.number ? "" : doc.sliceString(last.from, start);
  return { from: first.from, to: last.to, lines, context, prefix, marker };
}

/** Nodo `Table` que contiene la posición dada, si lo hay. */
function tableNodeAt(state: EditorState, pos: number): SyntaxNode | null {
  let node = syntaxTree(state).resolveInner(pos, -1);
  while (node.parent) {
    if (node.name === "Table") return node;
    node = node.parent;
  }
  return null;
}

export function tableAt(state: EditorState, pos: number): TableModel | null {
  const node = tableNodeAt(state, pos);
  if (!node) return null;
  const source = tableSource(state, node);
  return parseTableLines(source.lines, source.prefix);
}

/** Fila vacía para añadir al final, con el prefijo del contenedor delante. */
function blankRow(table: TableModel, columns: number): string {
  return `\n${table.prefix}| ${Array.from({ length: columns }, () => " ").join("| ")}|`;
}

/** Aplana la tabla a la secuencia de celdas navegables, en orden de lectura. */
function navigableCells(table: TableModel): TableCell[] {
  return table.rows.filter((row) => !row.delimiter).flatMap((row) => row.cells);
}

function indexOfCellAt(cells: TableCell[], pos: number): number {
  for (let i = 0; i < cells.length; i++) {
    if (pos >= cells[i].from && pos <= cells[i].to) return i;
  }
  // Entre dos celdas (sobre una barra): nos quedamos con la anterior.
  for (let i = cells.length - 1; i >= 0; i--) {
    if (pos > cells[i].to) return i;
  }
  return 0;
}

/** Selecciona el contenido de una celda, listo para sobrescribirlo. */
function selectCell(cell: TableCell): EditorSelection {
  return EditorSelection.single(cell.from, cell.to);
}

function moveBy(step: number): StateCommand {
  return ({ state, dispatch }) => {
    const pos = state.selection.main.head;
    const table = tableAt(state, pos);
    if (!table) return false;

    const cells = navigableCells(table);
    if (cells.length === 0) return false;

    const index = indexOfCellAt(cells, pos) + step;

    // Tabulando más allá de la última celda, añadimos una fila nueva.
    if (index >= cells.length) {
      const columns = table.rows.find((row) => !row.delimiter)?.cells.length ?? 1;
      const blank = blankRow(table, columns);
      const insertAt = table.to;
      dispatch(
        state.update({
          changes: { from: insertAt, insert: blank },
          selection: EditorSelection.cursor(insertAt + 3 + table.prefix.length),
          scrollIntoView: true,
          userEvent: "input.table",
        }),
      );
      return true;
    }

    if (index < 0) return false;
    dispatch(state.update({ selection: selectCell(cells[index]), scrollIntoView: true }));
    return true;
  };
}

export const nextCell = moveBy(1);
export const previousCell = moveBy(-1);

/** Enter dentro de una tabla salta a la primera celda de la fila siguiente. */
export const nextRow: StateCommand = ({ state, dispatch }) => {
  const pos = state.selection.main.head;
  const table = tableAt(state, pos);
  if (!table) return false;

  const body = table.rows.filter((row) => !row.delimiter);
  const current = body.findIndex((row) =>
    row.cells.some((cell) => pos >= cell.from && pos <= cell.to),
  );
  if (current === -1) return false;

  const following = body[current + 1];
  if (following && following.cells.length > 0) {
    dispatch(state.update({ selection: selectCell(following.cells[0]), scrollIntoView: true }));
    return true;
  }

  const columns = body[0]?.cells.length ?? 1;
  const blank = blankRow(table, columns);
  dispatch(
    state.update({
      changes: { from: table.to, insert: blank },
      selection: EditorSelection.cursor(table.to + 3 + table.prefix.length),
      scrollIntoView: true,
      userEvent: "input.table",
    }),
  );
  return true;
};
