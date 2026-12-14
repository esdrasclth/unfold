/**
 * Pruebas de bajo qué clave graba cada pestaña su historial.
 *
 * La primera versión mudaba la clave entera al cambiar el título, y una clave
 * no es de nadie: todo documento nuevo empieza como «Sin título», así que una
 * pestaña nueva se llevaba las versiones de otro documento. Esto fija que cada
 * pestaña sólo mude lo que grabó ella.
 */
import assert from "node:assert/strict";

// Igual que en test-history: `store.ts` mira `window` al cargarse.
globalThis.window = {};

const { flushHistory, loadHistory, resetHistory, versionsFor } = await import("../src/history.ts");
const { HistoryKeys } = await import("../src/historyKeys.ts");
const { VersionScheduler } = await import("../src/historyScheduler.ts");

let pruebas = 0;
const ok = (...args) => { pruebas += 1; assert.ok(...args); };
const igual = (...args) => { pruebas += 1; assert.deepEqual(...args); };

function almacenEnMemoria(inicial = null) {
  const valores = new Map();
  if (inicial !== null) valores.set("history", JSON.stringify(inicial));
  return {
    read: async (name) => valores.get(name) ?? null,
    write: async (name, contents) => void valores.set(name, contents),
    clear: async (name) => void valores.delete(name),
    disco: () => JSON.parse(valores.get("history") ?? "{}"),
  };
}

async function empezar(inicial = null) {
  resetHistory();
  const almacen = almacenEnMemoria(inicial);
  await loadHistory(almacen);
  return { almacen, claves: new HistoryKeys(almacen) };
}

const contenidos = (clave) => versionsFor(clave).map((version) => version.content);
const sinTitulo = () => ({ path: null, name: "Sin título" });

// ── Reproducción 1: una pestaña nueva no se lleva las versiones de otra ────
// A empieza con un bloque de código (título «Sin título») y graba; B, nueva,
// también nace «Sin título» y en su primera pausa ya se llama de otra forma.
{
  const { almacen, claves } = await empezar();
  const a = sinTitulo();
  claves.record(a, "```\ncódigo de A\n```");
  const b = sinTitulo();
  b.name = "Lista de compras";
  claves.record(b, "Lista de compras\n- pan");
  await flushHistory();

  igual(contenidos("untitled:Lista de compras"), ["Lista de compras\n- pan"], "B sólo tiene lo suyo");
  igual(contenidos("untitled:Sin título"), ["```\ncódigo de A\n```"], "y A conserva su versión");
  igual(Object.keys(almacen.disco()).sort(), ["untitled:Lista de compras", "untitled:Sin título"], "también en disco");
}

// ── Reproducción 2: un título que coincide con el de un documento cerrado ──
// C, ya cerrado, dejó versiones bajo «Notas». D, nuevo, pausa con el mismo
// título y sigue escribiendo: al cambiar de título se lleva sólo lo suyo.
{
  const { claves } = await empezar();
  const c = sinTitulo();
  c.name = "Notas";
  claves.record(c, "Notas\nde C");
  claves.forget(c);

  const d = sinTitulo();
  d.name = "Notas";
  claves.record(d, "Notas\nde D");
  d.name = "Notas de D";
  claves.record(d, "Notas de D\nmás");
  await flushHistory();

  igual(contenidos("untitled:Notas de D"), ["Notas de D\nmás", "Notas\nde D"], "D se lleva sus dos versiones");
  igual(contenidos("untitled:Notas"), ["Notas\nde C"], "y la de C se queda donde estaba");
}

// ── Destino ocupado: la pestaña sigue en su clave, no adopta la ajena ──────
{
  const { claves } = await empezar();
  const otro = sinTitulo();
  otro.name = "Ideas";
  claves.record(otro, "Ideas\ndel otro");

  const e = sinTitulo();
  e.name = "Plan";
  claves.record(e, "Plan\nuno");
  e.name = "Ideas";
  claves.record(e, "Ideas\nde E");
  igual(contenidos("untitled:Ideas"), ["Ideas\ndel otro"], "lo ajeno no se toca");
  igual(contenidos("untitled:Plan"), ["Ideas\nde E", "Plan\nuno"], "E sigue grabando bajo su clave");
  igual(claves.reconcile(e), "untitled:Plan", "y es la que abre su historial");

  // En la pausa siguiente tampoco se lleva lo ajeno.
  claves.record(e, "Ideas\nde E, otra vez");
  igual(contenidos("untitled:Ideas"), ["Ideas\ndel otro"], "ni en la pausa siguiente");

  // Cuando encuentra un título libre, se muda con todo lo suyo.
  e.name = "Plan B";
  claves.record(e, "Plan B\nfin");
  await flushHistory();
  igual(contenidos("untitled:Plan B").length, 4, "con un título libre se muda entero");
  igual(versionsFor("untitled:Plan"), [], "sin dejar nada detrás");
}

// ── Primer guardado con ruta ───────────────────────────────────────────────
{
  const { claves } = await empezar();
  const g = sinTitulo();
  g.name = "Receta";
  claves.record(g, "Receta\npaso 1");
  g.path = "C:\\notas\\receta.md";
  g.name = "receta.md";
  igual(claves.reconcile(g), "C:\\notas\\receta.md");
  igual(contenidos("C:\\notas\\receta.md"), ["Receta\npaso 1"], "las versiones pasan a la ruta");
  igual(versionsFor("untitled:Receta"), [], "sin dejar la clave huérfana");
}

// ── Primer guardado sobre una ruta que ya tiene historial ──────────────────
{
  const ruta = "C:\\notas\\diario.md";
  const { claves } = await empezar({ [ruta]: [{ id: "viejo", savedAt: 1, content: "diario de antes" }] });
  const g = sinTitulo();
  g.name = "Diario";
  claves.record(g, "Diario\nnuevo");
  g.path = ruta;
  g.name = "diario.md";
  igual(claves.reconcile(g), ruta, "la pestaña pasa a grabar bajo la ruta");
  igual(contenidos(ruta), ["diario de antes"], "el historial de la ruta no se mezcla");
  igual(contenidos("untitled:Diario"), ["Diario\nnuevo"], "y el del sin título no se pierde");
  claves.record(g, "Diario\nnuevo\nguardado");
  igual(contenidos(ruta), ["Diario\nnuevo\nguardado", "diario de antes"], "lo siguiente va a la ruta");
  igual(contenidos("untitled:Diario"), ["Diario\nnuevo"]);
}

// ── «Guardar como» de un archivo que ya tenía ruta ─────────────────────────
// El runtime graba lo pendiente antes de guardar: va a la ruta original, y la
// nueva empieza su propio historial.
{
  const original = "C:\\notas\\a.md";
  const copia = "C:\\notas\\b.md";
  const { claves } = await empezar();
  const t = { path: original, name: "a.md" };
  claves.record(t, "a, guardado");
  claves.record(t, "a, editado antes de guardar como");
  t.path = copia;
  t.name = "b.md";
  claves.record(t, "b, después");
  igual(contenidos(original), ["a, editado antes de guardar como", "a, guardado"], "el original conserva lo suyo");
  igual(contenidos(copia), ["b, después"], "la copia empieza de cero");
}

// ── Cerrar la última pestaña: se vacía y es otro documento ─────────────────
{
  const { claves } = await empezar();
  const unica = sinTitulo();
  claves.record(unica, "```\nprimer documento\n```");
  // Al cerrarla, el runtime la olvida y `Tabs` la deja como recién creada.
  claves.forget(unica);
  unica.name = "Otro documento";
  claves.record(unica, "Otro documento");
  igual(contenidos("untitled:Sin título"), ["```\nprimer documento\n```"], "el primero no se muda");
  igual(contenidos("untitled:Otro documento"), ["Otro documento"]);
}

// ── «Descartar» y «usar la del disco» dejan lo descartado como versión ─────
// Es el orden que sigue el runtime: grabar lo pendiente y después cerrar o
// reemplazar.
{
  const { claves } = await empezar();
  const tab = { path: "C:\\notas\\c.md", name: "c.md" };
  let texto = "c, cambios que se van a descartar";
  const versiones = new VersionScheduler(() => claves.record(tab, texto), {
    setTimeout: () => 1,
    clearTimeout: () => {},
  });

  versiones.changed(1);
  versiones.flush(1); // closeTab: antes de cerrar
  igual(contenidos("C:\\notas\\c.md"), ["c, cambios que se van a descartar"], "Descartar deja versión");

  texto = "c, míos";
  versiones.changed(1);
  versiones.flush(1); // resolveConflict(false): antes de reemplazar
  texto = "c, del disco";
  versiones.changed(1); // el reemplazo es un cambio más
  versiones.flush();
  igual(contenidos("C:\\notas\\c.md"), ["c, del disco", "c, míos", "c, cambios que se van a descartar"],
    "usar la del disco conserva lo mío como versión");
}

// ── Sin haber grabado nunca, una pestaña no muda nada ──────────────────────
{
  const { claves } = await empezar({ "untitled:Sin título": [{ id: "x", savedAt: 1, content: "de otro" }] });
  const nueva = sinTitulo();
  nueva.name = "Algo";
  igual(claves.reconcile(nueva), "untitled:Algo");
  igual(contenidos("untitled:Sin título"), ["de otro"], "reconciliar sin haber grabado no toca nada");
  ok(versionsFor("untitled:Algo").length === 0);
}

// ── Lo pendiente de una pestaña se graba bajo la clave de ESA pestaña ──────
// Caso visto en la ventana: en una pestaña sin título se reemplazó el
// documento entero (lo que hace `replaceDocument`) y enseguida Ctrl+N. La
// versión de la anterior acabó bajo la clave de la nueva. Aquí se monta la
// misma secuencia que el runtime —`Tabs` de verdad, con una vista falsa— en
// el mismo orden: `onChange` recalcula el título y avisa al programador;
// crear o cambiar de pestaña captura el estado y después graba lo pendiente.
{
  const { Tabs, titleFromDoc } = await import("../src/tabs.ts");

  const estado = (doc) => ({
    doc: { length: doc.length, toString: () => doc },
    selection: { main: { anchor: 0, head: 0 } },
  });

  async function montar(inicial = null) {
    const { claves } = await empezar(inicial);
    const view = {
      state: estado(""),
      scrollDOM: { scrollTop: 0 },
      setState(next) { this.state = next; },
      requestMeasure() {},
    };
    const tabs = new Tabs(estado, () => {});
    const primera = tabs.adopt(view.state, "Sin título");

    // Reloj de mentira para poder dejar correr la pausa sin flush.
    const timers = new Map();
    let siguiente = 1;
    const reloj = {
      setTimeout: (accion) => { const id = siguiente++; timers.set(id, accion); return id; },
      clearTimeout: (id) => timers.delete(id),
    };
    const pasaLaPausa = () => { for (const [id, accion] of timers) { timers.delete(id); accion(); } };

    // Igual que `grabarVersion` del runtime.
    const versiones = new VersionScheduler((tabId) => {
      const tab = tabs.list().find((item) => item.id === tabId);
      if (!tab) return;
      claves.record(tab, (tabs.active() === tab ? view.state : tab.state).doc.toString());
    }, reloj);

    return {
      tabs,
      primera,
      pasaLaPausa,
      /** Un `view.dispatch` que cambia el documento entero, y su `onChange`. */
      reemplazar(doc) {
        view.state = estado(doc);
        const tab = tabs.active();
        tab.dirty = true;
        if (!tab.path) tab.name = titleFromDoc(doc);
        versiones.changed(tab.id);
      },
      /** `newDocument`: Ctrl+N. */
      nueva() {
        const tab = tabs.create(view);
        versiones.flush(); // afterTabChange
        return tab;
      },
      /** `switchTab`. */
      cambiarA(tab) {
        tabs.activate(view, tab.id);
        versiones.flush(); // afterTabChange
      },
      versionesDe: (tab) => contenidos(claves.reconcile(tab)),
    };
  }

  // El caso tal cual: reemplazo completo y Ctrl+N.
  {
    const app = await montar();
    app.reemplazar("hola\nmundo");
    const nueva = app.nueva();
    igual(app.primera.name, "hola", "la anterior ya tenía su título nuevo");
    igual(contenidos("untitled:hola"), ["hola\nmundo"], "su versión va bajo su propia clave");
    igual(contenidos("untitled:Sin título"), [], "y no bajo la de la pestaña nueva");
    igual(app.versionesDe(nueva), [], "el historial de la nueva empieza vacío");

    app.reemplazar("otra cosa");
    app.pasaLaPausa();
    igual(app.versionesDe(nueva), ["otra cosa"], "la nueva sólo tiene lo suyo");
    igual(app.versionesDe(app.primera), ["hola\nmundo"], "y la anterior sigue con lo suyo");
  }

  // La anterior ya tenía versiones bajo «Sin título»: se mudan con ella, y la
  // nueva, que nace con ese mismo título, no hereda ninguna.
  {
    const app = await montar();
    app.reemplazar("```\nbloque\n```");
    app.pasaLaPausa();
    igual(contenidos("untitled:Sin título"), ["```\nbloque\n```"]);
    app.reemplazar("hola\nmundo");
    const nueva = app.nueva();
    igual(app.versionesDe(app.primera), ["hola\nmundo", "```\nbloque\n```"], "la anterior se lleva todo lo suyo");
    igual(app.versionesDe(nueva), [], "la nueva no hereda nada");
    app.reemplazar("Lista de compras");
    app.pasaLaPausa();
    igual(app.versionesDe(nueva), ["Lista de compras"]);
    igual(app.versionesDe(app.primera), ["hola\nmundo", "```\nbloque\n```"]);
  }

  // Reemplazo y cambio a una pestaña que ya existía.
  {
    const app = await montar();
    const otra = app.nueva();
    app.cambiarA(app.primera);
    app.reemplazar("hola\nmundo");
    app.cambiarA(otra);
    igual(app.versionesDe(app.primera), ["hola\nmundo"], "cambiar de pestaña graba bajo la clave de la que se deja");
    igual(app.versionesDe(otra), [], "no bajo la de destino");
  }

  // Después, la pausa de la nueva graba lo de la nueva bajo la clave de la
  // nueva, sin volver a tocar la anterior.
  {
    const app = await montar();
    app.reemplazar("hola\nmundo");
    const nueva = app.nueva();
    app.reemplazar("en la nueva");
    app.pasaLaPausa();
    igual(app.versionesDe(app.primera), ["hola\nmundo"]);
    igual(app.versionesDe(nueva), ["en la nueva"]);
  }

  // El reemplazo deja a la anterior con el título de un documento ajeno: sus
  // versiones no se mezclan con las de ese otro.
  {
    const app = await montar({ "untitled:hola": [{ id: "ajeno", savedAt: 1, content: "hola\nde otro" }] });
    app.reemplazar("Plan\nuno");
    app.pasaLaPausa();
    app.reemplazar("hola\nmundo");
    const nueva = app.nueva();
    igual(contenidos("untitled:hola"), ["hola\nde otro"], "lo ajeno no se toca");
    igual(app.versionesDe(app.primera), ["hola\nmundo", "Plan\nuno"], "la anterior sigue en su clave");
    igual(app.versionesDe(nueva), []);
  }
}

console.log(`${pruebas} de ${pruebas} pruebas de claves del historial correctas`);
