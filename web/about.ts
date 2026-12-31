// The introduction of a paper, and the button that starts the paper over.
import type { PaperView } from "../src/model.ts";
import { h, rich } from "./dom.ts";
import { modelText } from "./paper.ts";

export const storyParagraphs = (paper: PaperView) =>
  paper.story.split("\n").filter(Boolean).map((line) => h("p", {}, rich(line)));

/** `records` is how many verdicts `restart` cancels. */
export function openAbout(paper: PaperView, records: number, restart: () => void): void {
  const dialog = h("dialog", { class: "about", closedby: "any", "aria-labelledby": "about-title" },
    h("form", { method: "dialog" },
      h("h2", { id: "about-title" }, "논문 소개"),
      h("button", { autofocus: true }, "닫기", h("kbd", {}, "Esc"))),
    ...storyParagraphs(paper),
    h("p", { class: "muted" }, "학습 자료 생성 모델 | ", modelText(paper.responseModels)));

  if (records > 0) {
    const section = h("div", { class: "restart" });
    section.append(h("button", {
      onclick: () => {
        const keep = h("button", { onclick: () => dialog.close() }, "기록 유지");
        section.replaceChildren(
          h("p", {}, `이 논문의 학습 기록 ${records.toLocaleString("ko-KR")}건을 모두 초기화합니다. 단어의 학습 기록은 다른 논문에서도 초기화됩니다. 초기화한 기록은 복원할 수 없습니다.`),
          h("button", {
            onclick: () => {
              dialog.close();
              restart();
            },
          }, "기록 초기화"),
          keep);
        keep.focus();
      },
    }, "처음부터 다시 학습"));
    dialog.append(section);
  }

  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}
