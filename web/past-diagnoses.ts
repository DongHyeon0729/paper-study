// The diagnosis buttons of one item, and its other diagnoses, the finished ones to read without solving them again.
import type { Card, DiagnosisAnswer, DiagnosisRecord } from "../src/model.ts";
import {
  attempt, currentOf, dateText, diagnosesOf, diagnosisState, isFinished, momentText, resultText, STATE_NAMES, type Step,
} from "./diagnoses.ts";
import { choiceLabel, choiceReason, openDiagnosis } from "./diagnosis.ts";
import { enter, h, rich } from "./dom.ts";
import { modelText } from "./paper.ts";

/** Of a finished record. An unfinished one opens in the dialog instead. */
export function recordView(record: DiagnosisRecord): HTMLElement {
  function review(step: Step): HTMLElement {
    const item = record.result[step];
    const { tried } = attempt(record, step);
    const right = item.choices.findIndex((choice) => choice.correct);
    const answer = (choice: DiagnosisAnswer["choice"]) => h("div", { class: "diagnosis-answer" },
      ...choiceLabel(item, choice, tried.has(choice)), choiceReason(item, choice));
    const summary = h("summary", {}, "다른 답 보기");
    const others = h("details", { class: "diagnosis-others" }, summary,
      ...[...item.choices.keys(), null].filter((choice) => choice !== right).map(answer));
    others.addEventListener("toggle", () => {
      summary.textContent = others.open ? "다른 답 닫기" : "다른 답 보기";
      if (others.open) {
        enter(...others.querySelectorAll(".diagnosis-answer"));
        others.scrollIntoView({ block: "nearest" });
      }
    });
    return h("section", { class: "diagnosis-review" },
      h("p", { class: "diagnosis-text" }, h("span", { class: "muted" }, step === "probe" ? "문제 1" : "문제 2"), rich(item.question)),
      answer(right), others);
  }

  const model = modelText([record.responseModel ?? null]);
  return h("div", { class: "record" },
    record.note.trim() !== "" && h("p", { class: "diagnosis-note" }, h("span", { class: "muted" }, "입력한 내용"), record.note),
    review("probe"), review("check"),
    model && h("p", { class: "muted diagnosis-model" }, `작성 모델 ${model}`));
}

/** Says on the front of a card that its item has a diagnosis to go to. No note, which could give the answer away. */
export function diagnosisMark(paper: string, card: Card) {
  const button = h("button", {
    class: "diagnosis-mark", hidden: true, "aria-haspopup": "dialog", "aria-keyshortcuts": "D",
    onclick: () => openDiagnosis(paper, card),
  });

  function update(): void {
    const current = currentOf(diagnosesOf(paper), card.id);
    const appears = current && button.hidden;
    button.hidden = !current;
    if (!current) return;
    button.dataset.state = diagnosisState(current);
    button.textContent = `이해도 진단 ${STATE_NAMES[diagnosisState(current)]}`;
    if (appears) enter(button);
  }

  update();
  return { button, update };
}

/** The 이해도 진단 button, the 지난 진단 button and the list it opens. The owner places them and calls update(). */
export function cardDiagnoses(paper: string, card: Card) {
  const action = h("span");
  const diagnose = h("button", { class: "diagnose", "aria-haspopup": "dialog", onclick: () => openDiagnosis(paper, card) }, action);
  /** When the diagnosis that waits was made, and what the reader asked. */
  const asked = h("p", { class: "muted diagnosis-asked" });
  const label = h("span");
  const list = h("div", { class: "history", hidden: true });
  const button = h("button", { class: "past", "aria-expanded": "false" }, label);
  const shown = new Map<DiagnosisRecord, { node: HTMLElement; answers: number }>();

  button.addEventListener("click", () => {
    const focused = list.contains(document.activeElement);
    list.hidden = !list.hidden;
    // The study screen scrolls with the arrow keys only while its stage has the focus.
    if (focused) (list.closest<HTMLElement>("[tabindex]") ?? button).focus({ preventScroll: true });
    button.setAttribute("aria-expanded", String(!list.hidden));
    if (list.hidden) return;
    enter(list);
    list.scrollIntoView({ block: "nearest" });
  });

  /** A finished record unfolds here. An unfinished one is a button to its question. */
  function entry(record: DiagnosisRecord, first: boolean): HTMLElement {
    const finished = isFinished(record);
    let item = shown.get(record);
    if (!item || finished !== item.node.matches("details")) {
      const node = finished
        ? h("details", { open: first }, h("summary"))
        : h("button", { id: `open-${record.id}`, "aria-haspopup": "dialog", onclick: () => openDiagnosis(paper, card, record) });
      node.dataset.record = record.id;
      item = { node, answers: -1 };
      shown.set(record, item);
    }
    if (item.answers !== record.answers.length) {
      item.answers = record.answers.length;
      const date = h("time", { datetime: record.at }, dateText(record.at));
      const result = h("span", {}, resultText(record));
      if (finished) {
        // The summary stays in place, because taking it out would drop its focus.
        const summary = item.node.querySelector("summary")!;
        summary.replaceChildren(date, result);
        summary.nextElementSibling?.remove();
        item.node.append(recordView(record));
      } else item.node.replaceChildren(date, result);
    }
    return item.node;
  }

  function update(): void {
    // An open dialog returns the focus to its opener, which a rebuild under it would remove.
    if (document.querySelector("dialog.diagnosis[open]")) return;
    const diagnoses = diagnosesOf(paper);
    const current = currentOf(diagnoses, card.id);
    const solving = current && "result" in current ? current : undefined;
    action.textContent = solving ? "진단 문제 풀기"
      : current && diagnosisState(current) === "running" ? "진단 문제 작성 중" : "이해도 진단";
    diagnose.classList.toggle("primary", Boolean(solving));
    asked.hidden = !solving;
    asked.replaceChildren();
    if (solving) asked.append(h("time", { datetime: solving.at }, momentText(solving.at)), solving.note.trim());

    const records = diagnoses.records.filter((record) => record.card === card.id && record !== current).toReversed();
    button.hidden = records.length === 0;
    label.textContent = `지난 진단 ${records.length}건`;
    const focused = list.contains(document.activeElement) ? document.activeElement!.closest<HTMLElement>("[data-record]") : null;
    const nodes = records.map((record, i) => entry(record, i === 0));
    for (const child of [...list.children]) if (!nodes.includes(child as HTMLElement)) child.remove();
    nodes.forEach((node, i) => {
      if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null);
    });
    if (focused && !focused.isConnected) {
      const next = nodes.find((node) => node.dataset.record === focused.dataset.record);
      (next?.querySelector("summary") ?? next)?.focus({ preventScroll: true });
    }
  }

  update();
  return { asked, diagnose, button, list, update };
}
