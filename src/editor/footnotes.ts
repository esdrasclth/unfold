import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  RangeSet,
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
  WidgetType,
} from "@codemirror/view";
import { frontmatterRange } from "./frontmatter.ts";

export interface FootnoteReference {
  from: number;
  to: number;
  id: string;
  number: number;
}

export interface FootnoteDefinition {
  /** Inicio de la línea y fin del marcador `[^id]:`. */
  from: number;
  markerTo: number;
  id: string;
  text: string;
  /** Número de la nota; null si nadie la referencia. */
  number: number | null;
}

export interface FootnoteModel {
  references: FootnoteReference[];
  definitions: FootnoteDefinition[];
}

const NOTE = /\[\^([^\]\s]+)\](:?)/g;
const CODE_NODES = new Set(["InlineCode", "FencedCode", "CodeBlock"]);

const modelCache = new WeakMap<object, { tree: unknown; model: FootnoteModel }>();

/**
 * Referencias y definiciones de todo el documento, sin tocar el DOM.
 *
 * Se recorre el documento entero (no sólo lo visible) porque el número de una
 * nota depende de las referencias anteriores, igual que en la exportación:
 * orden de primera aparición, y una id repetida reutiliza su número.
 */
export function footnotesOf(state: EditorState): FootnoteModel {
  const tree = syntaxTree(state);
  const cached = modelCache.get(state.doc);
  if (cached && cached.tree === tree) return cached.model;

  const frontmatter = frontmatterRange(state);
  const numbers = new Map<string, number>();
  const references: FootnoteReference[] = [];
  const definitions: FootnoteDefinition[] = [];
  const defined = new Set<string>();

  const inCode = (pos: number): boolean => {
    for (let node = tree.resolveInner(pos, 1); ; node = node.parent!) {
      if (CODE_NODES.has(node.name)) return true;
      if (!node.parent) return false;
    }
  };

  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    if (frontmatter && line.from >= frontmatter.from && line.to <= frontmatter.to) continue;
    if (!line.text.includes("[^")) continue;

    NOTE.lastIndex = 0;
    for (let m = NOTE.exec(line.text); m; m = NOTE.exec(line.text)) {
      const from = line.from + m.index;
      if (inCode(from)) continue;
      const id = m[1];

      if (m.index === 0 && m[2] === ":") {
        // Definición: la primera de cada id manda.
        if (defined.has(id)) continue;
        defined.add(id);
        definitions.push({
          from: line.from,
          markerTo: from + m[0].length,
          id,
          text: line.text.slice(m[0].length).trim(),
          number: null,
        });
        continue;
      }
      if (m[2] === ":") continue; // `[^a]:` a media línea no es referencia
      if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
      references.push({ from, to: from + m[0].length, id, number: numbers.get(id)! });
    }
  }
  for (const def of definitions) def.number = numbers.get(def.id) ?? null;

  const model = { references, definitions };
  modelCache.set(state.doc, { tree, model });
  return model;
}

function definitionOf(model: FootnoteModel, id: string): FootnoteDefinition | undefined {
  return model.definitions.find((def) => def.id === id);
}

class FootnoteRefWidget extends WidgetType {
  readonly id: string;
  readonly number: number;
  readonly text: string | null;

  constructor(id: string, number: number, text: string | null) {
    super();
    this.id = id;
    this.number = number;
    this.text = text;
  }

  eq(other: FootnoteRefWidget): boolean {
    return other.id === this.id && other.number === this.number && other.text === this.text;
  }

  toDOM(): HTMLElement {
    const sup = document.createElement("sup");
    sup.className = "cm-md-footnote-ref";
    sup.dataset.footnote = this.id;
    sup.textContent = String(this.number);
    const title = this.text === null ? "Nota sin definir" : this.text || "Nota vacía";
    sup.title = title;
    sup.setAttribute("aria-label", `Nota ${this.number}: ${title}`);
    return sup;
  }

  // El clic normal sigue colocando el cursor; Ctrl+clic lo maneja `jumpToNote`.
  ignoreEvent(): boolean {
    return false;
  }
}

class FootnoteNumberWidget extends WidgetType {
  readonly number: number;

  constructor(number: number) {
    super();
    this.number = number;
  }

  eq(other: FootnoteNumberWidget): boolean {
    return other.number === this.number;
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-md-footnote-num";
    span.textContent = `${this.number}.`;
    return span;
  }
}

const definitionLine = Decoration.line({ class: "cm-md-footnote-def" });

export function buildFootnotes(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
): { all: DecorationSet; atomic: DecorationSet } {
  const model = footnotesOf(state);
  const all: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  const touches = (from: number, to: number): boolean =>
    state.selection.ranges.some((range) => range.from <= to && range.to >= from);
  const visible = (from: number, to: number): boolean =>
    visibleRanges.some((range) => range.from <= to && range.to >= from);

  for (const ref of model.references) {
    if (!visible(ref.from, ref.to) || touches(ref.from, ref.to)) continue;
    const def = definitionOf(model, ref.id);
    const range = Decoration.replace({
      widget: new FootnoteRefWidget(ref.id, ref.number, def ? def.text : null),
    }).range(ref.from, ref.to);
    all.push(range);
    atomic.push(range);
  }

  for (const def of model.definitions) {
    if (!visible(def.from, def.markerTo)) continue;
    all.push(definitionLine.range(def.from));
    if (def.number === null || touches(def.from, state.doc.lineAt(def.from).to)) continue;
    // Se come también el espacio que separa el marcador del texto.
    const after = state.doc.sliceString(def.markerTo, def.markerTo + 1);
    const range = Decoration.replace({ widget: new FootnoteNumberWidget(def.number) }).range(
      def.from,
      after === " " ? def.markerTo + 1 : def.markerTo,
    );
    all.push(range);
    atomic.push(range);
  }

  return { all: Decoration.set(all, true), atomic: Decoration.set(atomic, true) };
}

/** Lleva el cursor a la definición de la nota; sin definición, no hace nada. */
function jumpToNote(view: EditorView, id: string): boolean {
  const def = definitionOf(footnotesOf(view.state), id);
  if (!def) return false;
  view.dispatch({
    selection: EditorSelection.cursor(def.markerTo),
    effects: EditorView.scrollIntoView(def.from, { y: "start", yMargin: 40 }),
  });
  view.focus();
  return true;
}

const footnotePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomic: DecorationSet;

    constructor(view: EditorView) {
      const built = buildFootnotes(view.state, view.visibleRanges);
      this.decorations = built.all;
      this.atomic = built.atomic;
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || update.selectionSet) {
        const built = buildFootnotes(update.view.state, update.view.visibleRanges);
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

const footnoteClicks = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (!event.ctrlKey && !event.metaKey) return false;
    const target = event.target instanceof Element ? event.target.closest("[data-footnote]") : null;
    const id = target instanceof HTMLElement ? target.dataset.footnote : undefined;
    if (!id) return false;
    // Se consume aunque no haya definición: que el clic no mueva el cursor.
    event.preventDefault();
    jumpToNote(view, id);
    return true;
  },
});

export function footnotes(): Extension {
  return [footnotePlugin, footnoteClicks];
}
