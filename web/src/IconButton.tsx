import type { ButtonHTMLAttributes } from "react";

/** A button that shows only an icon. Its name is both what screen readers hear and its hover text, so the two never
 * drift (#227). */
export function IconButton({ label, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button {...props} aria-label={label} title={label} />;
}
