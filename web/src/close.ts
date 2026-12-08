import { useEffect, useRef } from "react";

/** A step back inside Haul. Returns false when there is nothing to step back from. */
type Layer = () => boolean;

/** Open layers, oldest first: Files, then any dialog or panel on top of it. */
const layers: Layer[] = [];

/** Takes Back while mounted. Layers mounted later (a dialog over Files) are asked first. */
export function useBack(back: Layer) {
  const latest = useRef(back);
  latest.current = back;
  useEffect(() => {
    const layer = () => latest.current();
    layers.push(layer);
    return () => {
      layers.splice(layers.indexOf(layer), 1);
    };
  }, []);
}

/** Closes a dialog or panel on Back (Esc, O on the controller). */
export function useClose(onClose: () => void) {
  useBack(() => {
    onClose();
    return true;
  });
}

/**
 * Back steps back inside Haul: the newest layer that takes it, else `fallback`. Only when nothing does, it
 * leaves. Back is Esc, which is also O on the PS5 controller (the browser closes Haul unless the page takes
 * it), and the browser's own Back (L1, the back gesture on phones). For the browser's Back Haul keeps one
 * spare history entry, added again after each step, and `rewrite` puts the place back in the URL, since
 * Back has just shown the older entry's address.
 */
export function useBackButton(fallback: Layer, rewrite: () => void) {
  const latest = useRef({ fallback, rewrite });
  latest.current = { fallback, rewrite };
  useEffect(() => {
    const step = () => layers.slice().reverse().some((layer) => layer()) || latest.current.fallback();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && step() && e.preventDefault();
    const onPop = () => {
      if (!step()) return window.history.back();
      window.history.pushState(null, "", window.location.href);
      latest.current.rewrite();
    };
    window.history.pushState(null, "", window.location.href);
    window.addEventListener("keydown", onKey);
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("popstate", onPop);
    };
  }, []);
}

/** L1 and R1 step through drives: -1, 1, or 0 for any other key. The controller sends them as F5 and F6 with
 * no key code, so a keyboard's F5 still reloads. */
export const shoulder = (e: KeyboardEvent) => (e.code !== "Unidentified" ? 0 : e.key === "F5" ? -1 : e.key === "F6" ? 1 : 0);
