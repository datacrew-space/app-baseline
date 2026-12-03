/**
 * Run a DOM update inside a view transition where the browser has one, and as a plain cut where it
 * does not (no `document.startViewTransition`, as in older browsers and jsdom) or where the person
 * has asked for reduced motion. The update always runs exactly once.
 */
export function withViewTransition(update: () => void, doc: Document = document): void {
  const reduced = doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  if (reduced || typeof doc.startViewTransition !== "function") {
    update();
    return;
  }
  doc.startViewTransition(update);
}
