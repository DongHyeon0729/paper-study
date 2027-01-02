// The introduction of a paper, and the button that starts the paper over.
import type { PaperView } from "../src/model.ts";
import { h, rich } from "./dom.ts";
import { closeButton } from "./header.ts";
import { modelText } from "./paper.ts";

export const storyParagraphs = (paper: PaperView) =>
  paper.story.split("\n").filter(Boolean).map((line) => h("p", {}, rich(line)));

/** `records` is how many verdicts `restart` cancels. */
export function openAbout(paper: PaperView, records: number, restart: () => void): void {
  const models = modelText(paper.responseModels);
  const dialog = h("dialog", { class: "about", closedby: "any", "aria-labelledby": "about-title" },
    h("form", { method: "dialog" },
      h("h2", { id: "about-title" }, "논문 소개"), closeButton()),
    ...storyParagraphs(paper),
    models && h("p", { class: "muted" }, `작성 모델 ${models}`));

  if (records > 0) {
    const section = h("div", { class: "restart" });
    section.append(h("button", {
      onclick: () => {
        const keep = h("button", { onclick: () => dialog.close() }, "취소");
        section.replaceChildren(
          h("p", {}, `이 논문의 학습 기록 ${records.toLocaleString("ko-KR")}건을 초기화하며, 복원할 수 없습니다. 단어 기록은 다른 논문에서도 사라집니다.`),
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
