import { bootstrap } from "./app/runtime.ts";
import { isTauri } from "./files.ts";
import "./styles/app.css";
import "./styles/markdown.css";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("No se encontró el punto de montaje de Unfold");

/**
 * Espera a que el navegador haya pintado lo que hay en el DOM.
 *
 * Dos `requestAnimationFrame` seguidos garantizan que el primero ya se pintó.
 * Con la ventana oculta, WebView2 puede no dar fotogramas, así que un tope de
 * tiempo impide quedarse esperando para siempre.
 */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 150);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      }),
    );
  });
}

/**
 * Muestra la ventana, que Rust crea oculta, cuando ya tiene la sesión pintada.
 * Así lo primero que se ve es la aplicación terminada, sin el fondo blanco del
 * WebView ni el armazón vacío de por medio.
 */
async function revealWindow(): Promise<void> {
  if (!isTauri) return;
  await afterPaint();
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const appWindow = getCurrentWindow();
  await appWindow.show();
  // Marca para medir el arranque desde fuera (CDP): momento en que la ventana ya es visible.
  performance.mark("unfold:visible");
  await appWindow.setFocus();
}

void bootstrap(app)
  .catch((error) => {
    console.error("No se pudo iniciar Unfold", error);
  })
  .finally(() => {
    // Sólo mostramos la aplicación cuando el primer estado (incluida la
    // restauración de sesión) ya está listo, evitando el parpadeo inicial.
    app.dataset.ready = "true";
    // Marca para medir el arranque desde fuera (CDP): estado inicial listo.
    performance.mark("unfold:listo");
    revealWindow().catch((error) => {
      // Si falla, Rust acaba mostrándola igualmente por su cuenta.
      console.error("No se pudo mostrar la ventana", error);
    });
  });
