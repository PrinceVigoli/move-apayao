import type { ConsentChoices } from "@/components/ConsentBlock";

/** The first box on the page that still has to be ticked. */
export function firstOpenBox(choices: ConsentChoices, showAge: boolean): keyof ConsentChoices | null {
  if (!choices.terms) return "terms";
  if (!choices.privacy) return "privacy";
  return showAge && !choices.age ? "age" : null;
}

/**
 * Where to scroll so that the part of the page from `top` to `bottom` is in
 * view, or null when it is. `visible` is the height that is on the screen, and
 * `covered` how much of it the offline bar takes at its top.
 */
export function offsetToBox(place: {
  offset: number;
  visible: number;
  covered: number;
  top: number;
  bottom: number;
}): number | null {
  const { offset, visible, covered, top, bottom } = place;
  if (top >= offset + covered && bottom <= offset + visible) return null;
  return Math.max(0, top - covered - 16);
}
