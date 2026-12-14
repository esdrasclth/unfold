/**
 * Pruebas del historial local.
 *
 * No tenía ninguna, y era el módulo donde el fallo era invisible: guardaba en
 * `localStorage`, al llenarse la cuota escribía sin efecto y se tragaba el
 * error, de modo que la aplicación seguía ofreciendo recuperar versiones que
 * no existían. Ahora va a disco y los fallos se cuentan; esto fija lo que
 * promete.
 */
import assert from "node:assert/strict";

// `store.ts` arrastra `files.ts`, que mira `window` al cargarse para saber si
// está bajo Tauri. Aquí no hay ventana y da igual: la prueba inyecta su
// propio almacén.
globalThis.window = {};

// Dinámico y no estático: los `import` se elevan por encima de la línea de
// arriba, y el módulo miraría `window` antes de que exista.
const {
  clearHistory, flushHistory, historyKey, loadHistory, recordVersion, renameHistory, resetHistory, versionsFor,
} = await import("../src/history.ts");
const { PAUSA_MS, VersionScheduler } = await import("../src/historyScheduler.ts");

function almacenEnMemoria(inicial = null) {
  const valores = new Map();
  if (inicial !== null) valores.set("history", inicial);
  return {
    escrituras: 0,
    read: async (name) => valores.get(name) ?? null,
    async write(name, contents) {
      this.escrituras += 1;
      valores.set(name, contents);
    },
    clear: async (name) => void valores.delete(name),
    crudo: () => valores.get("history") ?? null,
  };
}

/** Deja que corran los `void guardar(...)` que se lanzan sin esperar. */
const asentar = () => new Promise((resolve) => setImmediate(resolve));

// ── La clave distingue un archivo de un documento sin guardar ──────────────
assert.equal(historyKey("C:\\notas\\guia.md", "guia.md"), "C:\\notas\\guia.md");
assert.equal(historyKey(null, "Sin título"), "untitled:Sin título");

// ── Se graban versiones, la más reciente primero ───────────────────────────
{
  resetHistory();
  const almacen = almacenEnMemoria();
  await loadHistory(almacen);

  recordVersion("doc", "primera", almacen);
  recordVersion("doc", "segunda", almacen);
  await asentar();

  const versiones = versionsFor("doc");
  assert.equal(versiones.length, 2);
  assert.equal(versiones[0].content, "segunda", "la más reciente va delante");
  assert.ok(versiones[0].savedAt > 0, "cada versión lleva su hora");
  assert.notEqual(versiones[0].id, versiones[1].id, "cada versión tiene su identificador");
}

// ── Guardar sin cambiar nada no llena el historial de copias iguales ───────
{
  resetHistory();
  const almacen = almacenEnMemoria();
  await loadHistory(almacen);

  recordVersion("doc", "igual", almacen);
  await asentar();
  const escriturasTrasLaPrimera = almacen.escrituras;
  recordVersion("doc", "igual", almacen);
  await asentar();

  assert.equal(versionsFor("doc").length, 1, "no se duplica una versión idéntica");
  assert.equal(almacen.escrituras, escriturasTrasLaPrimera, "y no se toca el disco en balde");
}

// ── Un documento vacío o sin clave no gasta una versión ────────────────────
{
  resetHistory();
  const almacen = almacenEnMemoria();
  await loadHistory(almacen);
  recordVersion("doc", "   \n  ", almacen);
  recordVersion("", "algo", almacen);
  await asentar();
  assert.equal(versionsFor("doc").length, 0);
}

// ── El tope es treinta: el historial no puede crecer sin final ─────────────
{
  resetHistory();
  const almacen = almacenEnMemoria();
  await loadHistory(almacen);
  for (let n = 0; n < 45; n += 1) recordVersion("doc", `versión ${n}`, almacen);
  await asentar();

  const versiones = versionsFor("doc");
  assert.equal(versiones.length, 30, "se conservan treinta");
  assert.equal(versiones[0].content, "versión 44", "y son las últimas treinta");
  assert.equal(versiones[29].content, "versión 15");
}

// ── Lo grabado sobrevive a un arranque ─────────────────────────────────────
{
  resetHistory();
  const almacen = almacenEnMemoria();
  await loadHistory(almacen);
  recordVersion("doc", "antes de cerrar", almacen);
  await asentar();

  resetHistory();
  assert.equal(versionsFor("doc").length, 0, "sin cargar no hay nada en memoria");
  await loadHistory(almacen);
  assert.equal(versionsFor("doc")[0].content, "antes de cerrar", "y al cargar vuelve");
}

// ── Un archivo ilegible se descarta en vez de tumbar el arranque ───────────
{
  resetHistory();
  const almacen = almacenEnMemoria("{ esto no es json");
  await loadHistory(almacen);
  assert.deepEqual(versionsFor("doc"), []);
  // Y se puede seguir grabando encima: empieza de cero, no se queda roto.
  recordVersion("doc", "de nuevo", almacen);
  await asentar();
  assert.equal(versionsFor("doc").length, 1);
}

// ── Borrar el historial de un documento no toca el de los demás ────────────
{
  resetHistory();
  const almacen = almacenEnMemoria();
  await loadHistory(almacen);
  recordVersion("uno", "a", almacen);
  recordVersion("otro", "b", almacen);
  await asentar();

  clearHistory("uno", almacen);
  await asentar();
  assert.deepEqual(versionsFor("uno"), []);
  assert.equal(versionsFor("otro").length, 1, "el del otro documento sigue ahí");
}

// ── Sin haber cargado no se graba: guardaría sobre un historial vacío ──────
{
  resetHistory();
  const almacen = almacenEnMemoria();
  recordVersion("doc", "se pierde", almacen);
  await asentar();
  assert.equal(almacen.escrituras, 0, "no se escribe antes de saber qué había");
}

// Dos cambios rápidos no pueden terminar en disco en el orden inverso.
{
  resetHistory();
  const contenidoGrabado = [];
  const resolver = [];
  const almacen = {
    read: async () => null,
    write: (_name, contents) => new Promise((resolve) => {
      contenidoGrabado.push(contents);
      resolver.push(resolve);
    }),
  };
  await loadHistory(almacen);

  recordVersion("doc", "primera", almacen);
  recordVersion("doc", "segunda", almacen);
  await asentar();

  assert.equal(contenidoGrabado.length, 1, "la segunda escritura espera a la primera");
  resolver.shift()();
  await asentar();
  assert.equal(contenidoGrabado.length, 2, "la escritura más nueva empieza después");
  assert.equal(JSON.parse(contenidoGrabado[0]).doc[0].content, "primera");
  assert.equal(JSON.parse(contenidoGrabado[1]).doc[0].content, "segunda");
  resolver.shift()();
  await asentar();
}

// ── Renombrar una clave conserva sus versiones ─────────────────────────────
// Un documento sin título cambia de clave al cambiar su primera línea; antes
// el historial se quedaba abandonado bajo el título viejo.
{
  resetHistory();
  const almacen = almacenEnMemoria();
  await loadHistory(almacen);
  recordVersion("untitled:Hola", "Hola\nuno", almacen);
  recordVersion("untitled:Hola", "Hola\ndos", almacen);

  assert.equal(renameHistory("untitled:Hola", "untitled:Hola mundo", almacen), true);
  await flushHistory();
  assert.deepEqual(versionsFor("untitled:Hola"), [], "la clave vieja no queda huérfana");
  assert.deepEqual(
    versionsFor("untitled:Hola mundo").map((v) => v.content),
    ["Hola\ndos", "Hola\nuno"],
    "las versiones pasan enteras y en orden",
  );
  const enDisco = JSON.parse(almacen.crudo());
  assert.deepEqual(Object.keys(enDisco), ["untitled:Hola mundo"], "y así queda en disco");

  // Del título a la ruta, en el primer guardado.
  assert.equal(renameHistory("untitled:Hola mundo", "C:\\notas\\hola.md", almacen), true);
  assert.equal(versionsFor("C:\\notas\\hola.md").length, 2);
}

// ── Renombrar sobre una clave ocupada no pierde nada ───────────────────────
{
  resetHistory();
  const almacen = almacenEnMemoria();
  await loadHistory(almacen);
  recordVersion("untitled:Notas", "Notas\nde un documento", almacen);
  recordVersion("untitled:Borrador", "Borrador\nde otro", almacen);
  await flushHistory();
  const escrituras = almacen.escrituras;

  assert.equal(renameHistory("untitled:Borrador", "untitled:Notas", almacen), false, "no se mueve");
  assert.equal(versionsFor("untitled:Notas").length, 1, "las del otro documento no se pisan");
  assert.equal(versionsFor("untitled:Notas")[0].content, "Notas\nde un documento");
  assert.equal(versionsFor("untitled:Borrador").length, 1, "y las propias siguen donde estaban");
  await flushHistory();
  assert.equal(almacen.escrituras, escrituras, "sin tocar el disco");

  // Nada que mover, o la misma clave: tampoco se escribe.
  assert.equal(renameHistory("untitled:Nada", "untitled:Otra", almacen), false);
  assert.equal(renameHistory("untitled:Notas", "untitled:Notas", almacen), false);
  await flushHistory();
  assert.equal(almacen.escrituras, escrituras);
}

// ── Sin haber cargado no se renombra: se escribiría un historial vacío ─────
{
  resetHistory();
  const almacen = almacenEnMemoria(JSON.stringify({ "untitled:A": [{ id: "1", savedAt: 1, content: "a" }] }));
  assert.equal(renameHistory("untitled:A", "untitled:B", almacen), false);
  await flushHistory();
  assert.equal(almacen.escrituras, 0);
}

// ── El formato de antes se sigue leyendo y se puede seguir grabando ────────
{
  resetHistory();
  const viejo = { "C:\\a.md": [{ id: "x", savedAt: 1700000000000, content: "de antes" }] };
  const almacen = almacenEnMemoria(JSON.stringify(viejo));
  await loadHistory(almacen);
  assert.equal(versionsFor("C:\\a.md")[0].content, "de antes");
  recordVersion("C:\\a.md", "de ahora", almacen);
  await flushHistory();
  assert.deepEqual(
    JSON.parse(almacen.crudo())["C:\\a.md"].map((v) => v.content),
    ["de ahora", "de antes"],
  );
}

// ── `flushHistory` espera a la última escritura, también a las encoladas ───
{
  resetHistory();
  const resolver = [];
  let terminadas = 0;
  const almacen = {
    read: async () => null,
    write: () => new Promise((resolve) => resolver.push(() => { terminadas += 1; resolve(); })),
  };
  await loadHistory(almacen);
  recordVersion("doc", "primera", almacen);
  recordVersion("doc", "segunda", almacen);

  let esperado = false;
  const espera = flushHistory().then(() => { esperado = true; });
  await asentar();
  assert.equal(esperado, false, "no termina con escrituras en curso");
  resolver.shift()();
  await asentar();
  // Una tercera llega mientras se espera: también hay que esperarla.
  recordVersion("doc", "tercera", almacen);
  resolver.shift()();
  await asentar();
  assert.equal(esperado, false, "ni con una encolada durante la espera");
  resolver.shift()();
  await espera;
  assert.equal(terminadas, 3, "termina cuando ha terminado todo");
}

// ── Una escritura fallida no deja `flushHistory` colgado ni roto ───────────
{
  resetHistory();
  const almacen = { read: async () => null, write: async () => { throw new Error("disco lleno"); } };
  await loadHistory(almacen);
  const error = console.error;
  console.error = () => {};
  try {
    recordVersion("doc", "algo", almacen);
    await flushHistory();
  } finally {
    console.error = error;
  }
  assert.equal(versionsFor("doc").length, 1, "en memoria sigue estando");
}

// ── Cuándo se graba: una versión por pausa de treinta segundos ─────────────
{
  /** Reloj de mentira: el tiempo sólo avanza cuando la prueba lo dice. */
  function relojFalso() {
    let ahora = 0;
    let siguiente = 1;
    const pendientes = new Map();
    return {
      setTimeout(accion, ms) {
        const id = siguiente++;
        pendientes.set(id, { cuando: ahora + ms, accion });
        return id;
      },
      clearTimeout(id) { pendientes.delete(id); },
      avanzar(ms) {
        ahora += ms;
        for (const [id, t] of [...pendientes].sort((a, b) => a[1].cuando - b[1].cuando)) {
          if (t.cuando <= ahora && pendientes.has(id)) {
            pendientes.delete(id);
            t.accion();
          }
        }
      },
      activos: () => pendientes.size,
    };
  }

  // Escribir sin parar no graba; treinta segundos quieto graba una.
  {
    const reloj = relojFalso();
    const grabadas = [];
    const versiones = new VersionScheduler((tab) => grabadas.push(tab), reloj);
    for (let n = 0; n < 100; n += 1) {
      versiones.changed(1);
      reloj.avanzar(1000);
    }
    assert.deepEqual(grabadas, [], "cien pulsaciones seguidas no son ninguna versión");
    reloj.avanzar(PAUSA_MS - 1001);
    assert.deepEqual(grabadas, [], "a un pelo de la pausa, todavía no");
    reloj.avanzar(1);
    assert.deepEqual(grabadas, [1], "pasada la pausa, una");
    reloj.avanzar(PAUSA_MS * 3);
    assert.deepEqual(grabadas, [1], "y sólo una: sin cambios no hay más");
    assert.equal(versiones.pending(), null);
  }

  // Guardar a mano o cambiar de pestaña graba ya, sin esperar la pausa.
  {
    const reloj = relojFalso();
    const grabadas = [];
    const versiones = new VersionScheduler((tab) => grabadas.push(tab), reloj);
    versiones.changed(1);
    reloj.avanzar(2000);
    versiones.flush();
    assert.deepEqual(grabadas, [1], "graba en el momento");
    assert.equal(reloj.activos(), 0, "y el temporizador queda vaciado");
    reloj.avanzar(PAUSA_MS);
    assert.deepEqual(grabadas, [1], "no vuelve a grabar al cumplirse la pausa");
    versiones.flush();
    assert.deepEqual(grabadas, [1], "sin nada pendiente, grabar ya no hace nada");
  }

  // La versión es de la pestaña donde se escribió, no de la que esté delante.
  {
    const reloj = relojFalso();
    const grabadas = [];
    const versiones = new VersionScheduler((tab) => grabadas.push(tab), reloj);
    versiones.changed(1);
    versiones.changed(2);
    assert.deepEqual(grabadas, [1], "escribir en otra pestaña cierra la versión de la anterior");
    reloj.avanzar(PAUSA_MS);
    assert.deepEqual(grabadas, [1, 2], "y la nueva lleva su propia pausa");
  }

  // Cerrar una pestaña sólo corta la pausa si lo pendiente es suyo.
  {
    const reloj = relojFalso();
    const grabadas = [];
    const versiones = new VersionScheduler((tab) => grabadas.push(tab), reloj);
    versiones.changed(1);
    versiones.flush(2);
    assert.deepEqual(grabadas, [], "cerrar la 2 no graba la 1");
    assert.equal(versiones.pending(), 1);
    versiones.flush(1);
    assert.deepEqual(grabadas, [1], "cerrar la 1 sí");
  }
}

// ── Las dos piezas juntas: treinta como máximo aunque se escriba horas ─────
{
  resetHistory();
  const almacen = almacenEnMemoria();
  await loadHistory(almacen);
  let ahora = 0;
  const timers = new Map();
  const reloj = {
    setTimeout: (accion, ms) => { const id = Symbol(); timers.set(id, { cuando: ahora + ms, accion }); return id; },
    clearTimeout: (id) => timers.delete(id),
  };
  let texto = "";
  const versiones = new VersionScheduler(() => recordVersion("doc", texto, almacen), reloj);
  for (let pausa = 0; pausa < 50; pausa += 1) {
    for (let tecla = 0; tecla < 20; tecla += 1) {
      texto += "x";
      versiones.changed(1);
    }
    ahora += PAUSA_MS;
    for (const [id, t] of timers) if (t.cuando <= ahora) { timers.delete(id); t.accion(); }
  }
  await flushHistory();
  assert.equal(versionsFor("doc").length, 30, "cincuenta pausas dejan treinta versiones");
  assert.equal(versionsFor("doc")[0].content.length, 1000, "la más reciente es la última pausa");
  assert.ok(almacen.escrituras <= 50, "una escritura por pausa, no por pulsación");
}

console.log("61 de 61 pruebas de historial correctas");
