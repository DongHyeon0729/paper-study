// One row of the list of papers.
import type { LibraryEntry } from "../src/model.ts";
import type { Group } from "./catalog.ts";
import { h, type Child } from "./dom.ts";
import { icon } from "./header.ts";
import { introSeen, remainingText, saveScope, STAGES } from "./paper.ts";

type Act = (entry: LibraryEntry, button: HTMLButtonElement) => void;
/** `ask` shows what a first preparation costs, `prepare` starts or resumes one. */
type Actions = { ask: Act; prepare: Act; stop: Act; remove: Act; restore: Act };

/** `data-main` marks the one control of a row that the arrow keys go to. */
export function paperRow(entry: LibraryEntry, group: Group, on: Actions): HTMLLIElement {
  const { id, code, title, preparation, counts } = entry;
  const named = (label: string) => ({ "aria-label": `${label}: ${title}` });
  const act = (name: string, label: string, run: Act, props = {}) => {
    const button: HTMLButtonElement = h("button", {
      id: `${name}-${id}`,
      // A double click acts once. The second click would hit what has taken the place of the first.
      onclick: (event) => {
        if (event.detail <= 1) run(entry, button);
      },
      ...named(label),
      ...props,
    }, label);
    return button;
  };
  const codeText = code !== title && h("span", { class: "code" }, code);

  if (group === "removed") {
    return h("li", { "data-phase": "removed", "data-paper": id },
      h("div", { class: "info" }, h("p", { class: "title" }, title), h("p", { class: "state" }, codeText)),
      h("div", { class: "actions" }, act("restore", "복원", on.restore, { "data-main": true })));
  }

  const studyable = counts !== null && counts.total > 0;
  const actionable = counts !== null && (counts.remaining > 0 || counts.due > 0);
  const href = `#/paper/${encodeURIComponent(id)}${actionable ? "" : "/items"}`;
  // The kind chosen last could hide the reviews that the row announces.
  const onclick = counts?.due ? () => saveScope(id, "all") : undefined;
  const state: Child[] = [codeText];
  const actions: HTMLElement[] = [];
  let reason: HTMLElement | undefined;

  if (preparation.step === "running") {
    const { stage, done, total } = preparation;
    const number = Object.keys(STAGES).indexOf(stage) + 1;
    // Only the last stage counts something. The others would show 0 of 1 for minutes.
    const counted = stage === "sentences";
    state.push(
      h("span", {}, `준비 ${number}/3단계: ${STAGES[stage]}${counted ? ` (${done}/${total})` : ""}`),
      h("progress", counted ? { max: total, value: done, "aria-label": "학습 준비" } : { "aria-label": "학습 준비" }));
  } else if (preparation.step === "stopped") {
    reason = h("span", { class: "reason" },
      preparation.ending ? "준비가 중단되었습니다. 이미 전송한 요청이 완료되면 그 설명도 저장합니다."
        : preparation.reason ?? "준비가 중단되었습니다. '준비 재개'를 선택하면 이어서 준비합니다.");
  } else if (preparation.step === "ready" && !studyable) {
    state.push(h("span", {}, "학습할 항목이 없습니다."));
  }

  if (studyable) {
    if (counts.remaining > 0) state.push(h("span", { class: "counts" }, remainingText(counts.remaining)));
    if (group !== "complete" && preparation.step !== "running") {
      const learned = counts.total - counts.remaining - counts.due;
      state.push(
        h("progress", { max: counts.total, value: learned, "aria-label": "학습 진행률" }),
        h("span", {}, `진행률 ${Math.floor((100 * learned) / counts.total)}%`));
    }
    if (counts.due > 0) state.push(h("span", { class: "due" }, `오늘 복습 ${counts.due}개`));
    if (group === "complete") {
      state.push(h("span", {}, counts.later ? `오늘 학습 완료 (복습 예정 ${counts.later}개)` : "학습 완료"));
    }
    // Terms are shared between papers, so a verdict alone does not tell that this paper was opened.
    const label = counts.due ? "복습 시작" : !counts.remaining ? "전체 항목"
      : counts.judged > 0 && introSeen(id) ? "이어서 학습" : "학습 시작";
    actions.push(h("a", { id: `study-${id}`, href, onclick, class: actionable ? "button primary" : "button", ...named(label) }, label));
  } else if (preparation.step !== "ready") {
    actions.push(h("a", {
      id: `original-${id}`,
      class: "button quiet",
      href: `/api/papers/${encodeURIComponent(id)}/original.pdf`,
      target: "_blank",
      rel: "noopener",
      title: "PDF를 새 탭에서 엽니다.",
      ...named("원문 보기"),
    }, "원문 보기"));
  }

  if (preparation.step === "running") actions.push(act("stop", "준비 중단", on.stop));
  else if (preparation.step === "none") actions.push(act("prepare", "학습 준비", on.ask, { "aria-haspopup": "dialog" }));
  else if (preparation.step === "stopped") actions.push(act("prepare", "준비 재개", on.prepare, { title: "Claude 사용 한도가 적용됩니다." }));

  const trash = act("remove", "", on.remove, {
    class: "remove",
    title: "목록에서 삭제 (PDF, 설명, 학습 기록은 보관)",
    "aria-label": `${title} 목록에서 삭제`,
  });
  trash.append(icon("trash"));
  actions.push(trash);
  // "원문 보기" comes first in the row but is not what the row is for.
  (actions.find((action) => !action.classList.contains("quiet")) ?? trash).setAttribute("data-main", "");
  state.push(reason);

  return h("li", { "data-phase": preparation.step, "data-paper": id },
    h("div", { class: "info" },
      h("p", { class: "title" }, studyable ? h("a", { href, onclick, id: `title-${id}` }, title) : title),
      h("p", { class: "state" }, ...state)),
    h("div", { class: "actions" }, ...actions));
}
