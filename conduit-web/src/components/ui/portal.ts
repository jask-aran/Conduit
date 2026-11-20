import { createSignal, onCleanup, onMount } from "solid-js";

/** The fullscreen element while one is up, so a menu or dialog shows over a fullscreen video. */
export function createFullscreenPortalMount() {
  const [mount, setMount] = createSignal<HTMLElement>();
  const sync = () => setMount(document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : undefined);
  onMount(() => {
    sync();
    document.addEventListener("fullscreenchange", sync);
  });
  onCleanup(() => document.removeEventListener("fullscreenchange", sync));
  return mount;
}

/* A modal layer keeps the pointer off the page: Kobalte sets pointer-events: none on body for it, which every element inherits, so each open and each
 * close restyled the whole page. Here a sheet just under the layer, at its height, catches the pointer instead, and body's own style is left alone. */
if (typeof document !== "undefined") {
  const shield = document.createElement("div");
  Object.defineProperty(document.body.style, "pointerEvents", { configurable: true, get: () => shield.isConnected ? "none" : "", set: (value: string) => {
    if (value !== "none") return void shield.remove();
    // The newest layer is the last portal holding one, which Kobalte has just set pointer-events: auto on.
    const mount = document.fullscreenElement ?? document.body, layer = [...mount.children].reverse().reduce<Element | null>((found, child) => found ?? child.querySelector("[style*='pointer-events: auto']"), null);
    if (!layer) return;
    let z = "auto", portal = layer;
    for (let at: Element | null = layer; at && at !== mount; at = at.parentElement) { const own = getComputedStyle(at).zIndex; if (own !== "auto") z = own; portal = at; }
    shield.style.cssText = `position:fixed;inset:0;z-index:${z}`;
    mount.insertBefore(shield, portal);
  } });
}
