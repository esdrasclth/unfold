import { syntaxTree } from "@codemirror/language";
import {
  Facet,
  RangeSet,
  StateField,
  type EditorState,
  type Extension,
  type Range,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { footnotes } from "./footnotes.ts";
import type { SyntaxNode, Tree } from "@lezer/common";
import { frontmatterRange } from "./frontmatter.ts";
import { inlineMath } from "./inlineMath.ts";
import { MathWidget, mathBlocks } from "./math.ts";
import { MermaidWidget } from "./mermaid.ts";
import { readTable, tableSource, type TableContext, type TableSource } from "./tables.ts";
import { BulletWidget, ImageWidget, RuleWidget, TableWidget, TaskWidget } from "./widgets.ts";

/**
 * Resuelve la ruta de una imagen del Markdown a algo que el WebView pueda
 * cargar. En el navegador es la identidad; bajo Tauri se sustituye por
 * `convertFileSrc` para poder mostrar imágenes locales.
 */
export const assetResolver = Facet.define<(src: string) => string, (src: string) => string>({
  combine: (values) => values[0] ?? ((src: string) => src),
});

const hidden = Decoration.replace({});

/**
 * Sintaxis revelada bajo el cursor. No se muestra a pleno contraste: es
 * andamiaje para editar, no contenido, así que se atenúa para que el ojo la
 * ignore y la línea no "salte" visualmente al entrar en ella.
 */
const revealedMark = Decoration.mark({ class: "cm-md-revealed" });

const inlineMark = {
  emphasis: Decoration.mark({ class: "cm-md-em" }),
  strong: Decoration.mark({ class: "cm-md-strong" }),
  strike: Decoration.mark({ class: "cm-md-strike" }),
  code: Decoration.mark({ class: "cm-md-code" }),
  link: Decoration.mark({ class: "cm-md-link" }),
  fence: Decoration.mark({ class: "cm-md-fence" }),
  url: Decoration.mark({ class: "cm-md-url" }),
};

const headingLine = [1, 2, 3, 4, 5, 6].map((level) =>
  Decoration.line({ class: `cm-md-heading cm-md-h${level}` }),
);
const quoteLine = Decoration.line({ class: "cm-md-quote" });
/*
 * Las líneas de lista se marcan para poder darles sangría francesa: sin ella,
 * lo que se parte en varias líneas vuelve al margen y la lista deja de leerse
 * como una lista. Van dos clases porque el marcador de una lista numerada es
 * más ancho que una viñeta y la sangría tiene que acompañarlo.
 */
const bulletLine = Decoration.line({ class: "cm-md-list" });
const orderedLine = Decoration.line({ class: "cm-md-list cm-md-list-ordered" });
const taskLine = Decoration.line({ class: "cm-md-list cm-md-list-task" });
const frontmatterLine = Decoration.line({ class: "cm-md-frontmatter" });
const codeLine = Decoration.line({ class: "cm-md-codeblock" });

/**
 * Construye las decoraciones para el trozo visible del documento.
 *
 * La idea es la de Typora: el buffer siempre contiene Markdown literal, pero
 * los marcadores de sintaxis se ocultan salvo cuando el cursor está dentro del
 * elemento, momento en el que reaparecen para poder editarlos.
 */
/**
 * Calcula las decoraciones de la parte visible.
 *
 * Toma el estado y los rangos, y no la vista, para poder ejercitarse sin
 * montar un editor: es el corazón del editor y merece pruebas que corran en un
 * par de segundos. La vista sólo aportaba estas dos cosas.
 */
export function buildDecorations(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
): {
  all: DecorationSet;
  atomic: DecorationSet;
} {
  const resolve = state.facet(assetResolver);
  const decorations: Range<Decoration>[] = [];
  const replacements: Range<Decoration>[] = [];
  const ranges = state.selection.ranges;

  /** Si la selección toca este rango, mostramos la sintaxis cruda. */
  const touches = (from: number, to: number): boolean => {
    for (const range of ranges) {
      if (range.from <= to && range.to >= from) return true;
    }
    return false;
  };

  /** Igual, pero a nivel de línea: los marcadores de bloque se revelan por línea. */
  const lineTouched = (pos: number): boolean => {
    const line = state.doc.lineAt(pos);
    return touches(line.from, line.to);
  };

  const conceal = (from: number, to: number): void => {
    if (to <= from) return;
    const range = hidden.range(from, to);
    decorations.push(range);
    replacements.push(range);
  };

  const replaceWith = (from: number, to: number, deco: Decoration): void => {
    const range = deco.range(from, to);
    decorations.push(range);
    replacements.push(range);
  };

  const decorateLines = (from: number, to: number, deco: Decoration): void => {
    let pos = from;
    while (pos <= to) {
      const line = state.doc.lineAt(pos);
      decorations.push(deco.range(line.from));
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  };

  const frontmatter = frontmatterRange(state);
  if (frontmatter) {
    decorateLines(frontmatter.from, frontmatter.to, frontmatterLine);
  }

  for (const { from, to } of visibleRanges) {
    // Fórmulas en línea: se ocultan bajo el cursor como cualquier otra
    // sintaxis, para poder editarlas.
    for (const formula of inlineMath(state, from, to)) {
      if (touches(formula.from, formula.to)) continue;
      replaceWith(
        formula.from,
        formula.to,
        Decoration.replace({ widget: new MathWidget(formula.tex, false, formula.from) }),
      );
    }

    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;

        // Dentro del frontmatter no se aplica nada del análisis de Markdown:
        // ahí las rayas y los dos puntos son YAML, no sintaxis.
        if (frontmatter && node.from >= frontmatter.from && node.to <= frontmatter.to) {
          return false;
        }

        // --- Bloques -----------------------------------------------------
        if (name.startsWith("ATXHeading")) {
          const level = Number(name.slice(-1));
          decorations.push(headingLine[level - 1].range(state.doc.lineAt(node.from).from));
          return;
        }

        if (name === "HeaderMark") {
          const parent = node.node.parent;
          // En un heading setext el HeaderMark es el subrayado `===`: lo
          // atenuamos en vez de ocultarlo, porque vaciar la línea entera
          // dejaría un hueco entre el título y el texto siguiente.
          if (parent?.name.startsWith("Setext")) {
            decorations.push(inlineMark.fence.range(node.from, node.to));
            return;
          }
          if (!lineTouched(node.from)) {
            // Nos comemos también el espacio que separa la almohadilla del texto.
            const after = state.doc.sliceString(node.to, node.to + 1);
            conceal(node.from, after === " " ? node.to + 1 : node.to);
          } else {
            decorations.push(revealedMark.range(node.from, node.to));
          }
          return;
        }

        if (name === "Blockquote") {
          decorateLines(node.from, node.to, quoteLine);
          return;
        }

        if (name === "QuoteMark") {
          if (!lineTouched(node.from)) {
            const after = state.doc.sliceString(node.to, node.to + 1);
            conceal(node.from, after === " " ? node.to + 1 : node.to);
          } else {
            decorations.push(revealedMark.range(node.from, node.to));
          }
          return;
        }

        if (name === "FencedCode" || name === "CodeBlock") {
          decorateLines(node.from, node.to, codeLine);
          return;
        }

        if (name === "HorizontalRule") {
          if (!lineTouched(node.from)) {
            replaceWith(node.from, node.to, Decoration.replace({ widget: new RuleWidget() }));
          }
          return;
        }

        if (name === "ListMark") {
          const marker = state.doc.sliceString(node.from, node.to);
          const ordered = /\d/.test(marker);
          const isTask = /^[ \t]+\[[ xX]\]/.test(state.doc.sliceString(node.to, node.to + 8));
          const line = state.doc.lineAt(node.from);
          decorations.push(
            (ordered ? orderedLine : isTask ? taskLine : bulletLine).range(line.from),
          );
          if (!ordered && !lineTouched(node.from)) {
            // Una tarea ya trae su casilla: poner además la viñeta deja la línea
            // con dos marcadores («• [ ] tarea») donde el Markdown pide uno. Se
            // oculta el guion junto al hueco que lo separa del corchete, para
            // que la casilla ocupe el sitio que le corresponde.
            const gap = /^([ \t]+)\[/.exec(state.doc.sliceString(node.to, node.to + 8));
            if (isTask && gap) conceal(node.from, node.to + gap[1].length);
            else replaceWith(node.from, node.to, Decoration.replace({ widget: new BulletWidget() }));
          }
          return;
        }

        if (name === "TaskMarker") {
          const checked = /[xX]/.test(state.doc.sliceString(node.from, node.to));
          replaceWith(
            node.from,
            node.to,
            Decoration.replace({ widget: new TaskWidget(checked, node.from, node.to) }),
          );
          return;
        }

        // --- Elementos en línea ------------------------------------------
        if (name === "Emphasis") {
          decorations.push(inlineMark.emphasis.range(node.from, node.to));
          return;
        }

        if (name === "StrongEmphasis") {
          decorations.push(inlineMark.strong.range(node.from, node.to));
          return;
        }

        if (name === "Strikethrough") {
          decorations.push(inlineMark.strike.range(node.from, node.to));
          return;
        }

        if (name === "InlineCode") {
          decorations.push(inlineMark.code.range(node.from, node.to));
          return;
        }

        if (name === "EmphasisMark" || name === "StrikethroughMark") {
          const parent = node.node.parent;
          if (parent && !touches(parent.from, parent.to)) {
            conceal(node.from, node.to);
          } else {
            decorations.push(revealedMark.range(node.from, node.to));
          }
          return;
        }

        if (name === "CodeMark") {
          const parent = node.node.parent;
          if (parent?.name === "FencedCode") {
            // Las vallas del bloque se atenúan y hacen de cromo del contenedor.
            decorations.push(inlineMark.fence.range(node.from, node.to));
          } else if (parent && !touches(parent.from, parent.to)) {
            conceal(node.from, node.to);
          } else {
            decorations.push(revealedMark.range(node.from, node.to));
          }
          return;
        }

        if (name === "CodeInfo") {
          decorations.push(inlineMark.fence.range(node.from, node.to));
          return;
        }

        if (name === "Image") {
          if (touches(node.from, node.to)) return;
          const raw = state.doc.sliceString(node.from, node.to);
          const match = /^!\[([^\]]*)\]\(([^)\s]+)/.exec(raw);
          if (!match) return;
          replaceWith(
            node.from,
            node.to,
            Decoration.replace({ widget: new ImageWidget(resolve(match[2]), match[1]) }),
          );
          return;
        }

        if (name === "Link") {
          decorations.push(inlineMark.link.range(node.from, node.to));
          return;
        }

        if (name === "LinkMark" || name === "URL" || name === "LinkTitle") {
          const parent = node.node.parent;
          if (parent?.name === "Image") return; // ya sustituido por el widget
          // Un URL que no cuelga de `[texto](…)` es la dirección misma, no
          // sintaxis: URL suelta de GFM (`https://…`, `www.…`, correo) o la de
          // `<…>`. Ocultarla borraría el texto del documento; se pinta como enlace.
          if (name === "URL" && parent?.name !== "Link") {
            decorations.push(inlineMark.link.range(node.from, node.to));
            return;
          }
          if (parent && !touches(parent.from, parent.to)) {
            conceal(node.from, node.to);
          } else if (name === "URL") {
            decorations.push(inlineMark.url.range(node.from, node.to));
          } else {
            decorations.push(revealedMark.range(node.from, node.to));
          }
          return;
        }
      },
    });
  }

  return {
    all: Decoration.set(decorations, true),
    atomic: Decoration.set(replacements, true),
  };
}

/**
 * Las tablas se sustituyen por una tabla HTML real, y eso es una decoración de
 * bloque: cambia la altura de las líneas. CodeMirror sólo las acepta desde un
 * `StateField`, nunca desde un `ViewPlugin`, porque necesita conocerlas antes
 * de calcular la disposición vertical.
 *
 * Para que siga siendo barato no recorremos todo el documento: sólo los
 * bloques de primer nivel y, dentro de ellos, los contenedores donde una tabla
 * puede vivir (citas y listas). Párrafos, código y demás no se abren. Se
 * recorre con un `TreeCursor`, que no reserva un objeto por nodo.
 */
interface TableScan {
  decorations: DecorationSet;
  /**
   * Cada tabla en orden, de tres en tres: principio de su primera línea, final
   * de la última y principio del nodo `Table` (para volver a encontrarlo).
   */
  spans: number[];
  /** Índices de las tablas que toca la selección, en orden. */
  touched: number[];
  /** El árbol con el que se calculó: si cambia, las tablas pueden ser otras. */
  tree: Tree;
}

const TOP_LEVEL: TableContext = { quoted: false, lists: 0 };

/** Si la selección toca el rango, la tabla se edita en crudo. */
function selectionTouches(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

/**
 * El reemplazo cubre las líneas enteras: así el prefijo (y las decoraciones de
 * cita o lista de esas líneas) desaparece con ellas, y el widget dibuja el
 * contexto por su cuenta.
 */
function tableDecoration(source: TableSource): Range<Decoration> {
  return Decoration.replace({
    widget: new TableWidget(source.lines, source.context, source.marker),
    block: true,
  }).range(source.from, source.to);
}

function scanTables(state: EditorState): TableScan {
  const decorations: Range<Decoration>[] = [];
  const spans: number[] = [];
  const touched: number[] = [];
  const doc = state.doc;
  const tree = syntaxTree(state);
  const cursor = tree.cursor();

  const visit = (context: TableContext): void => {
    if (!cursor.firstChild()) return;
    do {
      const name = cursor.name;
      if (name === "Blockquote") {
        visit(context.quoted ? context : { quoted: true, lists: context.lists });
      } else if (name === "BulletList" || name === "OrderedList") {
        visit({ quoted: context.quoted, lists: context.lists + 1 });
      } else if (name === "ListItem") {
        visit(context);
      } else if (name === "Table") {
        // Se mira toda la extensión de las líneas, prefijo incluido: el `> ` o
        // el marcador de lista también quedan bajo el widget.
        const from = doc.lineAt(cursor.from).from;
        const to = doc.lineAt(cursor.to).to;
        const index = spans.length / 3;
        spans.push(from, to, cursor.from);
        // Con el cursor dentro mostramos los pipes tal cual, para poder editarlos.
        if (selectionTouches(state, from, to)) {
          touched.push(index);
          continue;
        }
        decorations.push(tableDecoration(readTable(state, cursor, context)));
      }
    } while (cursor.nextSibling());
    cursor.parent();
  };
  visit(TOP_LEVEL);

  return { decorations: Decoration.set(decorations, true), spans, touched, tree };
}

/**
 * Las tablas que toca la selección, en el formato de `scan.touched`. Búsqueda
 * binaria: las tablas no se solapan, así que sus finales también van en orden.
 */
function touchedTables(spans: readonly number[], state: EditorState): number[] {
  const found = new Set<number>();
  const count = spans.length / 3;
  for (const range of state.selection.ranges) {
    let low = 0;
    let high = count;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (spans[mid * 3 + 1] < range.from) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < count && spans[i * 3] <= range.to; i++) found.add(i);
  }
  return [...found].sort((a, b) => a - b);
}

const sameList = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((value, i) => value === b[i]);

/**
 * Sólo cambió la selección y el árbol es el mismo: en vez de rehacer todas
 * las tablas, se quita el widget de las que la selección acaba de tocar y se
 * crea el de las que acaba de soltar. Con miles de tablas, entrar en una con
 * el cursor ya no cuesta lo que recorrer el documento.
 */
function patchTables(scan: TableScan, state: EditorState, touched: number[]): TableScan | null {
  const before = new Set(scan.touched);
  const after = new Set(touched);
  const remove = new Set<number>();
  for (const index of after) if (!before.has(index)) remove.add(scan.spans[index * 3]);

  const add: Range<Decoration>[] = [];
  for (const index of before) {
    if (after.has(index)) continue;
    let node: SyntaxNode | null = scan.tree.resolveInner(scan.spans[index * 3 + 2], 1);
    while (node && node.name !== "Table") node = node.parent;
    if (!node) return null;
    add.push(tableDecoration(tableSource(state, node)));
  }

  const decorations = scan.decorations.update({
    add,
    sort: true,
    filter: remove.size > 0 ? (from) => !remove.has(from) : undefined,
  });
  return { decorations, spans: scan.spans, touched, tree: scan.tree };
}

export function buildTables(state: EditorState): DecorationSet {
  return scanTables(state).decorations;
}

function buildMermaid(state: EditorState): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== "FencedCode") continue;
    const info = node.getChild("CodeInfo");
    if (!info || state.doc.sliceString(info.from, info.to).trim().toLowerCase() !== "mermaid") continue;
    if (state.selection.ranges.some((range) => range.from <= node.to && range.to >= node.from)) continue;
    const textNode = node.getChild("CodeText");
    const source = textNode ? state.doc.sliceString(textNode.from, textNode.to).replace(/\n$/, "") : "";
    decorations.push(Decoration.replace({ widget: new MermaidWidget(source), block: true }).range(node.from, node.to));
  }
  return Decoration.set(decorations, true);
}

const tableField = StateField.define<TableScan>({
  create: (state) => scanTables(state),
  update(value, transaction) {
    if (!transaction.docChanged && !transaction.selection) return value;
    // Mover el cursor sin entrar ni salir de ninguna tabla no cambia ningún
    // widget: con miles de tablas, rehacerlas todas en cada flecha se nota.
    if (!transaction.docChanged && syntaxTree(transaction.state) === value.tree) {
      const touched = touchedTables(value.spans, transaction.state);
      if (sameList(touched, value.touched)) return value;
      const patched = patchTables(value, transaction.state, touched);
      if (patched) return patched;
    }
    return scanTables(transaction.state);
  },
  provide: (field) => EditorView.decorations.from(field, (scan) => scan.decorations),
});

const mermaidField = StateField.define<DecorationSet>({
  create: (state) => buildMermaid(state),
  update(value, transaction) {
    if (!transaction.docChanged && !transaction.selection) return value;
    return buildMermaid(transaction.state);
  },
  provide: (field) => EditorView.decorations.from(field),
});

const livePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomic: DecorationSet;

    constructor(view: EditorView) {
      const built = buildDecorations(view.state, view.visibleRanges);
      this.decorations = built.all;
      this.atomic = built.atomic;
    }

    update(update: ViewUpdate): void {
      // Sólo hace falta recalcular si cambia el texto, lo que se ve, o dónde
      // está el cursor: las tres cosas que deciden qué sintaxis se revela.
      if (update.docChanged || update.viewportChanged || update.selectionSet) {
        const built = buildDecorations(update.view.state, update.view.visibleRanges);
        this.decorations = built.all;
        this.atomic = built.atomic;
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? RangeSet.empty),
  },
);

export function livePreview(): Extension {
  return [tableField, mermaidField, mathBlocks(), livePreviewPlugin, footnotes()];
}
