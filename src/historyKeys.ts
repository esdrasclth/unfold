/**
 * Bajo qué clave graba cada pestaña su historial.
 *
 * La clave de un documento sin archivo es su título, y el título cambia al
 * escribir la primera línea o al guardar por primera vez. Para no dejar el
 * historial huérfano hay que mudarlo, pero una clave no es de nadie: todo
 * documento nuevo empieza como «Sin título», y dos sin título pueden llamarse
 * igual. Mudar la clave entera se llevaba las versiones de otro documento.
 *
 * Por eso cada pestaña recuerda los identificadores de las versiones que ella
 * grabó y sólo muda esas. Una pestaña que nunca grabó no muda nada.
 *
 * Vive fuera del runtime, con el almacén inyectable, para poder probarlo.
 */

import { historyKey, isUntitledKey, moveVersions, recordVersion, versionsFor } from "./history.ts";
import { store, type Store } from "./store.ts";

export interface HistoryTab {
  readonly path: string | null;
  readonly name: string;
}

interface Propias {
  /** Clave donde están las versiones que grabó la pestaña. */
  clave: string;
  ids: Set<string>;
}

export class HistoryKeys {
  private readonly propias = new WeakMap<HistoryTab, Propias>();
  private readonly en: Store;

  constructor(en: Store = store) {
    this.en = en;
  }

  /**
   * Muda lo propio si la clave de la pestaña cambió y devuelve dónde grabar.
   *
   * - Sin título que cambia de título: sus versiones pasan al nuevo. Si el
   *   nuevo ya tiene versiones de otro documento, no se mezclan: la pestaña
   *   sigue grabando bajo su clave vieja, sin adoptar la ajena.
   * - Primer guardado con ruta: sus versiones pasan a la ruta. Si la ruta ya
   *   tiene historial, las del sin título se quedan donde estaban y la
   *   pestaña empieza a grabar bajo la ruta.
   * - «Guardar como» de un archivo: lo anterior es del archivo original, que
   *   sigue existiendo; la ruta nueva empieza su propio historial.
   */
  reconcile(tab: HistoryTab): string {
    const actual = historyKey(tab.path, tab.name);
    const propias = this.propias.get(tab);
    if (!propias || propias.clave === actual) return actual;

    if (isUntitledKey(propias.clave)) {
      if (moveVersions(propias.clave, actual, propias.ids, this.en)) {
        propias.clave = actual;
        return actual;
      }
      // Ocupado por otro documento y la pestaña sigue sin archivo: no hay
      // clave libre que sea suya, así que se queda en la vieja.
      const ocupado = versionsFor(actual).length > 0;
      const quedaAlgoPropio = versionsFor(propias.clave).some((version) => propias.ids.has(version.id));
      if (ocupado && quedaAlgoPropio && tab.path === null) return propias.clave;
    }
    this.propias.delete(tab);
    return actual;
  }

  /** Graba una versión de la pestaña y se apunta que es suya. */
  record(tab: HistoryTab, content: string): void {
    const clave = this.reconcile(tab);
    const id = recordVersion(clave, content, this.en);
    if (!id) return;
    let propias = this.propias.get(tab);
    if (!propias || propias.clave !== clave) {
      propias = { clave, ids: new Set() };
      this.propias.set(tab, propias);
    }
    propias.ids.add(id);
  }

  /** La pestaña pasa a ser otro documento (la última se vacía al cerrarla). */
  forget(tab: HistoryTab): void {
    this.propias.delete(tab);
  }
}
