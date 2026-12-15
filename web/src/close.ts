import { useEffect, useRef, useState, type RefObject } from "react";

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

const FOCUSABLE = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/** Open dialogs, oldest first: only the newest keeps Tab. */
const dialogs: HTMLElement[] = [];

/** Keeps Tab inside the dialog `box` while it's open, wrapping at either end, and gives focus back to what had it
 * when the dialog opened once it closes (#227). */
export function useDialogFocus(box: RefObject<HTMLElement | null>) {
  // Taken while rendering, before an autoFocus inside the dialog moves focus.
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    const el = box.current!;
    dialogs.push(el);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || dialogs[dialogs.length - 1] !== el) return;
      const items = el.querySelectorAll<HTMLElement>(FOCUSABLE);
      const first = items[0];
      const last = items[items.length - 1];
      const at = document.activeElement;
      if (first && el.contains(at) && at !== (e.shiftKey ? first : last)) return;
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      dialogs.splice(dialogs.indexOf(el), 1);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [box, opener]);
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
