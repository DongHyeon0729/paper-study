// What still waits on a screen of one paper: a button, the list behind it, and news of requests that ended.
import type { Card, CardId, DiagnosisRecord, DiagnosisRequest } from "../src/model.ts";
import { KIND_NAMES, kindOf } from "./catalog.ts";
import {
  changes, diagnosesOf, isRunning, loadDiagnoses, remaining, STATE_NAMES, type DiagnosisState, type Remaining,
} from "./diagnoses.ts";
import { openDiagnosis } from "./diagnosis.ts";
import { h } from "./dom.ts";
import { itemName } from "./explanation.ts";
import { closeButton } from "./header.ts";
import { notices } from "./notice.ts";

const TOAST_SECONDS = 10;

type Entry = Remaining & { card: Card };

/**
 * `cards` are those of the paper now. `home` takes the focus when the button or a notice goes away with it.
 * The screen places `button` and `toasts`, and calls update() when the cards change.
 */
export function diagnosisTray(paper: string, cards: () => Card[], home: () => HTMLElement, signal: AbortSignal, shortcut?: string) {
  const goHome = () => home().focus({ preventScroll: true });
  const notice = notices(signal, goHome);
  const label = h("span");
  const button = h("button", { class: "tray", "aria-haspopup": "dialog", "aria-keyshortcuts": shortcut, onclick: open },
    label, shortcut && h("kbd", { "aria-hidden": "true" }, shortcut));
  /** The requests that this screen saw running. */
  const running = new Set<string>();
  /** By item, which is the slot of its notice: the diagnosis that the notice tells of. */
  const told = new Map<CardId, string>();
  /** Draws the list again while it is open. */
  let redraw: (() => void) | undefined;

  const find = (id: CardId) => cards().find((card) => card.id === id);
  const entries = (): Entry[] => remaining(diagnosesOf(paper)).flatMap((entry) => {
    const card = find(entry.item.card);
    return card ? [{ ...entry, card }] : [];
  });

  function update(): void {
    watch();
    const waiting = entries();
    const count = (...states: DiagnosisState[]) => waiting.filter(({ state }) => states.includes(state)).length;
    const solvable = count("ready", "started");
    const parts = ([["남은 진단", solvable], ["작성 중", count("running")], ["작성 실패", count("failed"), "failed"]] as const)
      .filter(([, number]) => number > 0)
      .map(([text, number, kind]) => h("span", { class: kind }, `${text} ${number}개`));
    if (parts.length > 0) label.replaceChildren(...parts.flatMap((part, i) => i ? [", ", part] : [part]));
    // An open dialog gives the focus back to this button, which has to stay for that.
    const hidden = waiting.length === 0 && (button.hidden || !document.querySelector("dialog[open]"));
    if (hidden && document.activeElement === button) goHome();
    button.hidden = hidden;
    button.toggleAttribute("data-solvable", solvable > 0);
    redraw?.();
  }

  function watch(): void {
    const { records, requests } = diagnosesOf(paper);
    for (const id of running) {
      const failed = requests.find((other) => other.id === id);
      if (failed && isRunning(failed)) continue;
      running.delete(id);
      // Neither of the two means that the reader has seen the failure in another tab.
      const ended = records.find((record) => record.id === id) ?? failed;
      if (ended) tell(ended);
    }
    for (const { id } of requests.filter(isRunning)) running.add(id);
    // The news is old when the diagnosis was solved, dismissed or asked again, also in another tab.
    const waiting = new Set(remaining(diagnosesOf(paper)).map(({ item }) => item.id));
    for (const [card, id] of told) if (!waiting.has(id)) forget(card);
  }

  function forget(card: CardId): void {
    notice.clear(card);
    told.delete(card);
  }

  function tell(item: DiagnosisRecord | DiagnosisRequest): void {
    const card = find(item.card);
    if (!card || document.querySelector(`dialog.diagnosis[open][data-diagnosis="${item.id}"]`)) return;
    const done = "result" in item;
    told.set(card.id, item.id);
    notice.show(card.id, {
      tone: done ? undefined : "error",
      lines: [done ? "이해도 진단 문제가 완성되었습니다." : "이해도 진단 문제를 작성하지 못했습니다.", h("span", {}, ...itemName(card))],
      action: {
        label: done ? "풀기" : "확인",
        run: () => {
          forget(card.id);
          openDiagnosis(paper, card, item);
        },
      },
    });
    // The button keeps the information, so this notice need not stay.
    if (done) expire(card.id, item.id, TOAST_SECONDS);
  }

  /** Counts only the seconds in which the reader can see and use the notice, and never takes it from under the focus. */
  function expire(card: CardId, id: string, seconds: number): void {
    setTimeout(() => {
      if (signal.aborted || told.get(card) !== id) return;
      const usable = !document.hidden && !document.querySelector("dialog[open]");
      const left = usable ? seconds - 1 : seconds;
      if (left > 0 || notice.element.contains(document.activeElement)) expire(card, id, left);
      else forget(card);
    }, 1_000);
  }

  /** The only entry at once, or else the list. */
  function open(): void {
    const waiting = entries();
    if (waiting.length === 0) return;
    if (waiting.length === 1) return openDiagnosis(paper, waiting[0].card, waiting[0].item);

    const rows = h("ul", { class: "tray-rows" });
    const dialog = h("dialog", { class: "request-dialog", closedby: "any", "aria-label": "이해도 진단" },
      h("form", { method: "dialog" }, h("h2", {}, "이해도 진단"), closeButton()),
      h("div", { class: "request-body" }, rows));
    const buttons = () => [...rows.querySelectorAll("button")];

    function row({ card, state, item }: Entry): HTMLLIElement {
      const meta = card.type === "term" ? KIND_NAMES[kindOf(card)] : card.places.length > 0 && `${card.places[0].page}쪽`;
      const choose = () => {
        dialog.close();
        openDiagnosis(paper, card, item);
      };
      return h("li", {}, h("button", { "data-id": item.id, "data-state": state, onclick: choose },
        h("span", {}, ...(card.type === "term" ? itemName(card) : [h("strong", {}, card.section)])),
        h("span", { class: "meta" }, meta),
        item.note.trim() !== "" && h("span", { class: "note" }, item.note),
        h("span", { class: "state" }, STATE_NAMES[state])));
    }

    function draw(): void {
      const next = entries();
      if (next.length === 0) return dialog.close();
      const focused = rows.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.id : undefined;
      rows.replaceChildren(...next.map(row));
      if (focused) (buttons().find((other) => other.dataset.id === focused) ?? buttons()[0]).focus({ preventScroll: true });
    }

    dialog.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const all = buttons();
      const index = all.indexOf(document.activeElement as HTMLButtonElement);
      const next = all[event.key === "ArrowDown" ? index + 1 : Math.max(index - 1, 0)];
      next?.focus({ preventScroll: true });
      next?.scrollIntoView({ block: "nearest" });
    });
    dialog.addEventListener("close", () => {
      redraw = undefined;
      dialog.remove();
    }, { once: true });
    redraw = draw;
    draw();
    document.body.append(dialog);
    dialog.showModal();
    buttons()[0].focus();
  }

  const load = () => void loadDiagnoses(paper).catch(() => {});
  changes.addEventListener("change", update, { signal });
  changes.addEventListener("present", (event) => {
    for (const [card, id] of told) if (id === (event as CustomEvent).detail) forget(card);
  }, { signal });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) load();
  }, { signal });
  signal.addEventListener("abort", () => document.querySelector<HTMLDialogElement>("dialog:has(.tray-rows)")?.close());
  update();
  load();
  return { button, toasts: notice.element, open, update };
}
