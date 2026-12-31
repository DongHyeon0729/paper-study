// The dialog before a preparation: what it costs and who the explanations are for.
import type { Estimate, LibraryEntry, Reader, Settings } from "../src/model.ts";
import { request, UserFacingError } from "./backend.ts";
import { enter, h, showDialog } from "./dom.ts";
import { icon } from "./header.ts";

const CHECKING = "확인 중";

type Actions = {
  /** Opens the settings on top and tells what was saved there. */
  settings: (saved: (next: Settings) => void) => void;
  start: () => void;
};

export function openPreparation(entry: LibraryEntry, signal: AbortSignal, on: Actions): void {
  const pages = h("dd", {}, CHECKING);
  const requests = h("dd", {}, CHECKING);
  const level = h("span", { class: "level" }, CHECKING);
  const change = h("button", {
    hidden: true,
    "aria-haspopup": "dialog",
    onclick: () => on.settings((next) => showReader(next.reader)),
  });
  const unset = h("p", { class: "muted", hidden: true }, "지식수준을 입력하지 않으면 모든 단어를 처음 배우는 단어로 설명합니다.");
  const failure = h("p", { role: "alert" });
  // Not `disabled`, so that the button can hold the focus while the estimate is on its way.
  const submit = h("button", {
    class: "primary",
    "aria-disabled": "true",
    onclick: () => {
      if (submit.ariaDisabled === "true") return;
      dialog.close();
      on.start();
    },
  }, "준비 시작", h("kbd", { "aria-hidden": "true" }, "Enter"));
  // A held Enter that opened this dialog must not start the preparation as well.
  submit.addEventListener("keydown", (event) => {
    if (event.repeat) event.preventDefault();
  });

  const dialog = h("dialog", { class: "request-dialog preparation", "aria-labelledby": "preparation-title" },
    h("form", { method: "dialog" }, h("h2", { id: "preparation-title" }, "학습 준비"),
      h("button", { class: "icon-button close", "aria-label": "닫기", title: "닫기 (Esc)" }, icon("close"))),
    h("div", { class: "request-body" },
      h("p", {}, h("strong", {}, entry.title)),
      h("dl", { class: "facts" },
        h("dt", {}, "분량"), pages,
        h("dt", {}, "Claude 요청"), requests,
        h("dt", {}, "준비 시간"), h("dd", {}, "약 10분 (89쪽 논문 기준)"),
        h("dt", {}, "지식수준"), h("dd", { class: "reader" }, level, change)),
      h("p", {}, "논문의 글 전체와 본문 쪽 이미지, 지식수준을 Claude에 전송합니다. 공개되지 않은 논문은 전송해도 되는지 먼저 확인하세요."),
      h("p", { class: "muted" }, "Claude 구독의 사용 한도에서 차감됩니다. 빠진 설명을 다시 요청하면 횟수가 늘어날 수 있습니다. 한도에 도달하면 준비가 중단되며, 한도가 초기화된 후 이어서 준비할 수 있습니다."),
      unset, failure, submit));
  showDialog(dialog, signal);
  submit.focus();

  function showReader({ field, knows, learning }: Reader): void {
    const first = [field, knows, learning].find(Boolean);
    level.textContent = first ?? "입력하지 않음";
    level.title = first ?? "";
    change.textContent = first ? "수정" : "입력";
    change.setAttribute("aria-label", `지식수준 ${change.textContent}`);
    change.hidden = false;
    unset.hidden = first !== undefined;
  }

  function enable(): void {
    submit.removeAttribute("aria-disabled");
  }

  request<Settings>("/api/settings").then((settings) => showReader(settings.reader), () => {
    level.textContent = "확인하지 못했습니다.";
    change.textContent = "수정";
    change.hidden = false;
  });

  request<Estimate>(`/api/papers/${encodeURIComponent(entry.id)}/estimate`).then(
    (estimate) => {
      pages.textContent = `${estimate.pages.toLocaleString("ko-KR")}쪽`;
      requests.textContent = `많으면 약 ${(Math.ceil(estimate.requests / 10) * 10).toLocaleString("ko-KR")}회`;
      enter(pages, requests);
      enable();
    },
    (error) => {
      pages.textContent = requests.textContent = "알 수 없음";
      // A reason of the server, such as a scanned PDF, would stop the preparation as well.
      const known = error instanceof UserFacingError;
      failure.textContent = known ? error.message : "분량을 확인하지 못했습니다.";
      enter(failure);
      if (!known) enable();
    },
  );
}
