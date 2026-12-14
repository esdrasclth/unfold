/**
 * Cuándo se graba una versión del historial local.
 *
 * Antes se grababa una en cada pulsación: treinta versiones cubrían unos
 * segundos de trabajo —no servían para volver atrás— y cada tecla escribía el
 * historial entero a disco. Ahora una versión es una pausa: treinta segundos
 * sin escribir, o un momento en que el documento deja de estar delante
 * (guardar a mano, cambiar o cerrar la pestaña, cerrar la aplicación).
 *
 * Vive aparte del runtime y con el reloj inyectable para poder probarlo sin
 * montar la aplicación.
 */

export interface Reloj {
  setTimeout(accion: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export const PAUSA_MS = 30_000;

export class VersionScheduler {
  /** Pestaña con cambios aún sin versión, y su temporizador. */
  private pendiente: { tabId: number; timer: unknown } | null = null;
  private readonly grabar: (tabId: number) => void;
  private readonly reloj: Reloj;
  private readonly pausaMs: number;

  /**
   * @param grabar Graba la versión de esa pestaña. Recibe el identificador y no
   *   el texto: el contenido se lee al grabar, que es cuando hay que guardarlo,
   *   y de esa pestaña aunque ya no sea la que está en pantalla.
   */
  constructor(grabar: (tabId: number) => void, reloj: Reloj = globalThis, pausaMs: number = PAUSA_MS) {
    this.grabar = grabar;
    this.reloj = reloj;
    this.pausaMs = pausaMs;
  }

  /** Hubo un cambio en la pestaña: la pausa empieza a contar de nuevo. */
  changed(tabId: number): void {
    // Un cambio en otra pestaña cierra lo pendiente de la anterior en vez de
    // perderlo: el temporizador es uno y sólo recuerda una pestaña.
    if (this.pendiente && this.pendiente.tabId !== tabId) this.flush();
    if (this.pendiente) this.reloj.clearTimeout(this.pendiente.timer);
    const timer = this.reloj.setTimeout(() => this.flush(), this.pausaMs);
    this.pendiente = { tabId, timer };
  }

  /**
   * Graba ya lo pendiente. Con `tabId`, sólo si lo pendiente es de esa pestaña:
   * cerrar una pestaña no tiene por qué cortar la pausa de otra.
   */
  flush(tabId?: number): void {
    const pendiente = this.pendiente;
    if (!pendiente || (tabId !== undefined && pendiente.tabId !== tabId)) return;
    this.reloj.clearTimeout(pendiente.timer);
    this.pendiente = null;
    this.grabar(pendiente.tabId);
  }

  /** Pestaña con una versión pendiente, o null. */
  pending(): number | null {
    return this.pendiente?.tabId ?? null;
  }
}
