import { es } from "./lang/es";

/** The page's languages, by code, each with its own name (#52). A language is one file in lang/ mapping English
 * text to its own, plus a line here. */
export const LANGUAGES = [
  ["en", "English"],
  ["es", "Español"],
] as const;
export type Language = (typeof LANGUAGES)[number][0];

const DICTIONARIES: Partial<Record<Language, Record<string, string>>> = { es };
const KEY = "haul.lang";

/** The language picked on this browser, else the browser's own when Haul has it, else English. */
export function language(): Language {
  const saved = localStorage.getItem(KEY);
  const known = (code: string | null) => LANGUAGES.find(([c]) => c === code)?.[0];
  return known(saved) ?? known(navigator.language.slice(0, 2).toLowerCase()) ?? "en";
}

export const setLanguage = (code: Language) => localStorage.setItem(KEY, code);

/** `text` in the page's language, English when it has no entry, with each {name} filled from `values`. */
export function t(text: string, values: Record<string, string | number> = {}): string {
  const found = DICTIONARIES[language()]?.[text] ?? text;
  return found.replace(/\{(\w+)\}/g, (all, name: string) => (name in values ? String(values[name]) : all));
}
