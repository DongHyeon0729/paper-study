import { h, inTextField } from "./dom.ts";

export function search(placeholder: string, signal: AbortSignal, draw: () => void, back?: () => void) {
  const input = h("input", { type: "search", placeholder, "aria-label": placeholder, "aria-keyshortcuts": "/" });
  const element = h("label", { class: "search" },
    h("span", { class: "magnifier", "aria-hidden": "true" }), input, h("kbd", { "aria-hidden": "true" }, "/"));

  input.addEventListener("input", draw, { signal });
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if ((event.key !== "/" && event.key !== "Escape") || document.querySelector("dialog[open]")) return;
    if (event.target === input) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (event.repeat) return;
      if (input.value) {
        input.value = "";
        draw();
      } else input.blur();
      return;
    }
    if (inTextField(event.target)) return;
    if (event.key === "/") {
      event.preventDefault();
      input.focus();
    } else if (!event.repeat) back?.();
  }, { signal });

  return {
    element,
    input,
    get query() { return input.value.trim(); },
    set query(value: string) { input.value = value; },
  };
}

export function tabs<T extends string>(label: string, choices: [T, string][], draw: () => void, initial = choices[0][0]) {
  const element = h("div", { class: "tabs", role: "group", "aria-label": label });
  let active = initial;

  function select(value: T): void {
    if (active === value) return;
    active = value;
    draw();
    // The button that asked for this tab may be gone with what was drawn.
    if (document.activeElement === document.body) buttons.find((tab) => tab.value === value)?.button.focus({ preventScroll: true });
  }

  const buttons = choices.map(([value, text]) => {
    const count = h("span", { class: "count" });
    const button = h("button", { onclick: () => select(value) }, text, " ", count);
    element.append(button);
    return { value, button, count };
  });

  /** A null count is not known and shows nothing. */
  function update(counts: Record<T, number | null>): void {
    for (const { value, button, count } of buttons) {
      button.setAttribute("aria-pressed", String(value === active));
      count.textContent = counts[value]?.toLocaleString("ko-KR") ?? "";
    }
  }

  return { element, get active() { return active; }, select, update };
}

export function replaceRows(list: HTMLUListElement, rows: HTMLLIElement[]): void {
  // Putting the same rows back would still drop the focus from a button that has no id.
  if (rows.length === list.children.length && rows.every((row, i) => list.children[i] === row)) return;
  const focused = list.querySelector(":focus");
  const head = focused?.closest("li")?.querySelector("button")?.id;
  list.replaceChildren(...rows);
  if (!focused?.id) return;
  // A button that the new row no longer has leaves the focus to the first one of the row.
  (document.getElementById(focused.id) ?? (head ? document.getElementById(head) : null))?.focus({ preventScroll: true });
}
