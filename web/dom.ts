// Element building. Model text only ever goes in as text nodes or through KaTeX.
import katex from "./katex/katex.mjs";

type Props = {
  class?: string;
  onclick?: (event: MouseEvent) => void;
  [attribute: string]: unknown;
};
export type Child = Node | string | false | null | undefined;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name === "onclick") element.addEventListener("click", value as EventListener);
    else if (value === true) element.setAttribute(name, "");
    else if (value !== false && value !== undefined && value !== null) element.setAttribute(name, String(value));
  }
  element.append(...children.filter((child): child is Node | string => Boolean(child)));
  return element;
}

/** Runs `run` for a click that starts and ends where `hit` holds. A drag from elsewhere does not count. */
export function onClickWhere(element: Element, hit: (target: Element) => boolean, run: () => void): void {
  let pressed = false;
  element.addEventListener("pointerdown", (event) => { pressed = hit(event.target as Element); });
  element.addEventListener("click", (event) => {
    if (pressed && hit(event.target as Element)) run();
  });
}

/** Shows `dialog` until it is closed or `signal` aborts, and then removes it. */
export function showDialog(dialog: HTMLDialogElement, signal: AbortSignal): void {
  const close = () => dialog.close();
  signal.addEventListener("abort", close);
  dialog.addEventListener("close", () => {
    signal.removeEventListener("abort", close);
    dialog.remove();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  // The second half of a double-click on the button that opened it lands outside and must not close it.
  setTimeout(() => dialog.setAttribute("closedby", "any"), 500);
}

/** Where a letter or a slash is typed text, not a shortcut. */
export const inTextField = (target: EventTarget | null) => target instanceof HTMLElement &&
  (target.isContentEditable || target.matches("textarea, select, input:not([type=checkbox])"));

/** Callers pick the moment, so that a redraw from polling or typing does not replay it. */
export function enter(...elements: Element[]): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const element of elements) {
    element.animate({ opacity: [0, 1], translate: ["0 6px", "0 0"] }, { duration: 180, easing: "ease-out" });
  }
}

/** A broken formula shows its source instead of failing the card. */
export function formula(tex: string, display = false): HTMLElement {
  const span = h("span", { class: "formula" });
  try {
    katex.render(tex, span, { throwOnError: true, displayMode: display });
  } catch {
    span.textContent = tex;
    span.classList.add("broken");
  }
  return span;
}

/** Text with LaTeX between dollar signs. */
export function rich(text: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  // Capturing split: text, $$display$$ source, $inline$ source, text, ...
  const parts = text.split(/\$\$([^$]+)\$\$|\$([^$]+)\$/);
  for (let i = 0; i < parts.length; i += 3) {
    const [plain, display, inline] = parts.slice(i, i + 3);
    if (plain) fragment.append(plain);
    if (display) fragment.append(formula(display, true));
    if (inline) fragment.append(formula(inline));
  }
  return fragment;
}
