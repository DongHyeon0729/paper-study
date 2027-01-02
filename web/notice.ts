// The notices of the list, stacked at the bottom of the window. Each stays until it is closed or replaced.
import { enter, h, inTextField } from "./dom.ts";
import { icon } from "./header.ts";

export type Notice = {
  tone?: "busy" | "error";
  lines: (string | Node)[];
  /** `undo` also answers to Z. */
  action?: { label: string; undo?: boolean; run: (button: HTMLButtonElement) => void };
};

/** `refocus` runs when a notice goes away with the focus in it. */
export function notices(signal: AbortSignal, refocus = () => {}) {
  // Both regions exist from the start, so that screen readers announce what appears in them.
  const polite = h("div", { role: "status" });
  const urgent = h("div", { role: "alert" });
  const element = h("div", { class: "toasts" }, polite, urgent);
  const toasts = new Map<string, HTMLElement>();
  const undo = () => element.querySelector<HTMLButtonElement>("[data-undo]");

  function clear(slot: string): void {
    const toast = toasts.get(slot);
    const focused = toast?.contains(document.activeElement);
    toast?.remove();
    toasts.delete(slot);
    if (focused) refocus();
  }

  /** Replaces only the notice in the same slot, so that news about one thing cannot take away the undo of another. */
  function show(slot: string, { tone, lines, action }: Notice): void {
    // Progress updates replace one busy notice with the next, which should not flicker.
    const update = tone === "busy" && toasts.get(slot)?.dataset.tone === "busy";
    clear(slot);
    const button: HTMLButtonElement | undefined = action &&
      h("button", { "data-undo": action.undo, onclick: () => action.run(button!) }, action.label);
    const toast = h("div", { class: "toast", "data-tone": tone },
      h("div", { class: "text" }, ...lines.map((line) => h("p", {}, line)),
        tone === "busy" && h("progress", { "aria-label": "진행 중" })),
      button,
      tone !== "busy" && h("button", { class: "dismiss", "aria-label": "알림 닫기", title: "알림 닫기", onclick: () => clear(slot) }, icon("close")));
    toasts.set(slot, toast);
    (tone === "error" ? urgent : polite).append(toast);
    if (!update) enter(toast);
  }

  document.addEventListener("keydown", (event) => {
    // `code` rather than `key`, so the Korean input source does not disable Z.
    if (event.code !== "KeyZ" || event.repeat || event.isComposing) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (inTextField(event.target) || document.querySelector("dialog[open]")) return;
    undo()?.click();
  }, { signal });

  return { element, show, clear, shown: (slot: string) => toasts.has(slot), focusUndo: () => undo()?.focus({ preventScroll: true }) };
}
