import {
  NOTE_LIMIT, UNSURE, type Card, type DiagnosisAnswer, type DiagnosisQuestion, type DiagnosisRecord, type DiagnosisRequest,
} from "../src/model.ts";
import { UserFacingError } from "./backend.ts";
import {
  askDiagnosis, attempt, changes, currentOf, diagnosesOf, dismiss, isFailing, isRight, isRunning, loadDiagnoses, saveAnswers,
  type Step,
} from "./diagnoses.ts";
import { enter, h, rich } from "./dom.ts";
import { itemName } from "./explanation.ts";
import { icon } from "./header.ts";

type Choice = DiagnosisAnswer["choice"];

/** The note for the next diagnosis of an item. */
const drafts = new Map<string, string>();

/** Opens on `chosen`, or else where the reader left this item. */
export function openDiagnosis(paper: string, card: Card, chosen?: DiagnosisRecord | DiagnosisRequest): void {
  const key = `${paper}:${card.id}`;
  let shown: DiagnosisRecord | undefined;
  /** The running request that the dialog waits for. */
  let awaited: DiagnosisRequest | undefined;
  const unsaved = h("div", { class: "diagnosis-unsaved", role: "alert", hidden: true },
    "선택한 답을 저장하지 못했습니다. 자동으로 다시 시도합니다.");
  const body = h("div", { class: "request-body" });
  const progress = h("span", { class: "diagnosis-progress muted", id: "diagnosis-progress" });
  // The dialog can open away from its card.
  const toggle = h("span", {}, "설명 보기");
  const submitted = h("p", { class: "diagnosis-note" });
  const about = h("details", { class: "diagnosis-item" },
    h("summary", {}, h("span", {}, ...itemName(card)), toggle),
    h("p", {}, rich(card.explain)), submitted);
  about.addEventListener("toggle", () => {
    toggle.textContent = about.open ? "설명 닫기" : "설명 보기";
    if (about.open) enter(...about.querySelectorAll("p"));
  });
  const dialog = h("dialog", { class: "request-dialog diagnosis", closedby: "any", "aria-label": "이해도 진단" },
    h("form", { method: "dialog" }, h("h2", {}, "이해도 진단", progress),
      h("button", { class: "icon-button close", "aria-label": "닫기", title: "닫기 (Esc)" }, icon("close"))),
    unsaved, body);
  const showUnsaved = () => { unsaved.hidden = !(shown && isFailing(shown)); };
  const closed = new AbortController();
  changes.addEventListener("change", () => {
    showUnsaved();
    if (awaited && !diagnosesOf(paper).requests.some((other) => other.id === awaited!.id && isRunning(other))) follow(awaited);
  }, { signal: closed.signal });
  dialog.addEventListener("close", () => {
    closed.abort();
    dialog.remove();
    changes.dispatchEvent(new Event("change"));
  }, { once: true });
  // On the document, because a click between the choices takes the focus out of the dialog.
  document.addEventListener("keydown", (event) => {
    if (!dialog.open || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing || event.repeat) return;
    if (!/^[1-4]$/.test(event.key)) return;
    body.querySelector<HTMLElement>(`[data-key="${event.key}"]`)?.click();
  }, { signal: closed.signal });
  document.body.append(dialog);
  dialog.showModal();

  /** Tells the tray that the reader has this diagnosis in view, so that its notice can go. */
  const present = (id: string) => changes.dispatchEvent(new CustomEvent("present", { detail: id }));

  function show(focus: HTMLElement, ...children: (Node | false)[]): void {
    showUnsaved();
    if (!shown) progress.replaceChildren();
    const note = (awaited ?? shown)?.note.trim();
    submitted.replaceChildren();
    if (note) submitted.append(h("span", { class: "muted" }, "입력한 내용"), note);
    about.open = false;
    body.replaceChildren(about, ...children.filter((child) => child !== false));
    // The item stays, so it does not move in again.
    enter(...[...body.children].slice(1));
    body.scrollTop = 0;
    focus.focus({ preventScroll: true });
  }

  function start(error?: string): void {
    shown = undefined;
    awaited = undefined;
    delete dialog.dataset.diagnosis;
    const note = h("textarea", { maxlength: NOTE_LIMIT, rows: 2, autocomplete: "off", placeholder: "입력하지 않아도 됩니다." });
    note.value = drafts.get(key) ?? "";
    const submit = async () => {
      drafts.set(key, note.value);
      writing();
      try {
        const asked = await askDiagnosis(paper, card.id, note.value);
        // Another tab can have asked already, and then the server has not taken this note.
        if (asked.note === note.value) drafts.delete(key);
        if (dialog.open) follow(asked);
      } catch (reason) {
        if (dialog.open) start(reason instanceof UserFacingError ? reason.message : "진단 문제를 불러오지 못했습니다. 잠시 후 다시 시도하세요.");
      }
    };
    note.addEventListener("input", () => drafts.set(key, note.value));
    note.addEventListener("keydown", (event) => {
      // An Enter that ends an IME composition belongs to the text.
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      if (!event.repeat) void submit();
    });
    show(note,
      h("label", {}, "어떤 부분이 어렵습니까?", note),
      Boolean(error) && h("p", { role: "alert" }, error),
      h("button", { class: "primary", onclick: submit }, error ? "다시 시도" : "진단 시작", h("kbd", { "aria-hidden": "true" }, "Enter")),
      h("p", { class: "muted diagnosis-sent" }, "이 항목의 설명과 원문, 관련 항목의 설명, 이전 진단, 입력한 내용, 설정의 지식수준을 Claude에 전송합니다."));
  }

  /** Without `asked`, the server has not taken the request yet, so nothing would tell the reader of its end. */
  function writing(asked?: DiagnosisRequest): void {
    shown = undefined;
    const status = h("p", { tabindex: -1 }, "Claude가 문제를 작성하고 있습니다.");
    show(status, status,
      h("progress", { "aria-label": "진단 문제 작성 중" }),
      Boolean(asked) && h("p", { class: "muted" }, "창을 닫고 학습을 계속해도 됩니다. 완성되면 알려 드립니다."));
  }

  /** Shows what has become of a request: its questions, the wait for them, or the form to ask again. */
  function follow(asked: DiagnosisRequest): void {
    present(asked.id);
    const { records, requests } = diagnosesOf(paper);
    const record = records.find((other) => other.id === asked.id);
    if (record) return open(record, false);
    const now = requests.find((other) => other.id === asked.id);
    if (now && isRunning(now)) {
      awaited = now;
      dialog.dataset.diagnosis = now.id;
      return writing(now);
    }
    drafts.set(key, drafts.get(key) || asked.note);
    start(now?.error ?? asked.error ?? undefined);
    // The reader has seen the error, so the tray need not keep it.
    if (now) dismiss(paper, now);
  }

  const choose = (item: DiagnosisRecord | DiagnosisRequest) => "result" in item ? open(item, true) : follow(item);

  async function openCurrent(): Promise<void> {
    try {
      await loadDiagnoses(paper);
    } catch {
      if (dialog.open) {
        const retry = h("button", { class: "primary", onclick: () => void openCurrent() }, "다시 시도");
        show(retry, h("p", {}, "이전 진단을 불러오지 못했습니다."), retry);
      }
      return;
    }
    if (!dialog.open) return;
    const current = currentOf(diagnosesOf(paper), card.id);
    if (current) choose(current);
    else start();
  }

  /** `resumed` is a record from before, which the reader may rather replace than finish. */
  function open(record: DiagnosisRecord, resumed: boolean): void {
    shown = record;
    awaited = undefined;
    dialog.dataset.diagnosis = record.id;
    present(record.id);

    function restart(): void {
      const running = diagnosesOf(paper).requests.find((other) => other.card === card.id && isRunning(other));
      if (running) return follow(running);
      const miss = record.answers.findLast(({ step, choice }) => !isRight(record.result[step], choice));
      if (miss && !drafts.get(key)) {
        const { cause } = feedback(record.result[miss.step], miss.choice);
        drafts.set(key, `다음 내용을 기초부터 이해하고 싶습니다.\n${cause}`.slice(0, NOTE_LIMIT));
      }
      start();
    }

    function showStep(step: Step): void {
      const first = step === "probe";
      const item = record.result[step];
      const number = first ? 1 : 2;
      progress.replaceChildren(
        h("span", { "aria-hidden": "true" }, `${number} / 2`),
        h("span", { class: "sr-only" }, `총 2문제 중 ${number}번째 문제`));
      const text = h("p", { class: "diagnosis-text", tabindex: -1, "aria-describedby": progress.id }, rich(item.question));
      const question = h("section", { class: "diagnosis-question" }, text);
      const next = h("button", { class: "primary", onclick: first ? () => showStep("check") : () => dialog.close() },
        first ? "다음 문제" : "완료");
      const again = h("button", { onclick: restart }, "새 문제 풀기");
      const actions = h("div", { class: "diagnosis-actions" },
        !first && h("button", { class: "previous", onclick: () => showStep("probe") }, icon("back"), "이전 문제"),
        again, next);

      let expanded = record.answers.findLast((answer) => answer.step === step)?.choice;
      const options = [...item.choices.keys(), null].map((choice, i) => {
        const button = h("button", {
          class: "diagnosis-choice", id: `diagnosis-choice-${i + 1}`, "data-key": i + 1, "aria-keyshortcuts": i + 1,
          onclick: (event) => {
            if (event.detail <= 1) select(choice, button);
          },
        });
        const row = h("div", { class: "diagnosis-option" }, button);
        question.append(row);
        return { choice, button, row };
      });

      function draw(): HTMLElement | undefined {
        const { tried, solved } = attempt(record, step);
        next.hidden = !solved;
        again.hidden = !resumed && (first || !solved);
        next.removeAttribute("aria-describedby");
        question.querySelector(".diagnosis-reason")?.remove();
        const reason = expanded === undefined ? undefined : choiceReason(item, expanded);
        for (const { choice, button, row } of options) {
          const marked = tried.has(choice);
          button.replaceChildren(...choiceLabel(item, choice, marked));
          if (marked || solved) button.setAttribute("aria-expanded", String(choice === expanded));
          button.removeAttribute("aria-describedby");
          if (choice === expanded && reason) {
            reason.id = "diagnosis-reason";
            row.append(reason);
            button.setAttribute("aria-describedby", reason.id);
          }
        }
        return reason;
      }

      function select(choice: Choice, button: HTMLButtonElement): void {
        const { solved, tried } = attempt(record, step);
        const answering = !solved && !tried.has(choice);
        if (answering) {
          record.answers.push({ at: new Date().toISOString(), step, choice });
          void saveAnswers(paper, record);
        }
        expanded = choice === expanded ? undefined : choice;
        const reason = draw();
        const advance = answering && isRight(item, choice);
        if (advance && reason) next.setAttribute("aria-describedby", `${button.id} ${reason.id}`);
        (advance ? next : button).focus({ preventScroll: true });
        if (reason) enter(reason, ...(advance ? [next] : []));
        if (advance) actions.scrollIntoView({ block: "nearest" });
        (reason ?? button).scrollIntoView({ block: "nearest" });
      }

      draw();
      show(text, question, actions);
    }

    showStep(attempt(record, "probe").solved ? "check" : "probe");
  }

  if (chosen) choose(chosen);
  else void openCurrent();
}

const feedback = ({ choices, unsure }: DiagnosisQuestion, choice: Choice) => choice === null ? unsure : choices[choice];

export function choiceLabel(item: DiagnosisQuestion, choice: Choice, marked: boolean): HTMLElement[] {
  const [grade, mark, spoken] = choice === null ? ["unsure", "?", "모름"] : isRight(item, choice)
    ? ["right", "✓", "정답"] : ["wrong", "✕", "오답"];
  const number = (choice ?? item.choices.length) + 1;
  return [
    h("span", { class: marked ? `diagnosis-marker ${grade}` : "diagnosis-marker", "aria-hidden": marked && "true" },
      marked ? mark : String(number)),
    h("span", {}, marked && h("span", { class: "sr-only" }, spoken, " "), choice === null ? UNSURE : rich(item.choices[choice].text)),
  ];
}

export function choiceReason(item: DiagnosisQuestion, choice: Choice): HTMLElement {
  const { cause, explain } = feedback(item, choice);
  return h("div", { class: "diagnosis-reason" },
    !isRight(item, choice) && h("p", {}, h("strong", {}, rich(cause))),
    h("p", {}, rich(explain)));
}
