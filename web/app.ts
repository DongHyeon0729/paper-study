// Routing between the screens, and the one status line above them.
import { keepAlive, onConnection } from "./backend.ts";
import { hasUnsaved } from "./diagnoses.ts";
import { enter, h } from "./dom.ts";
import { showItems } from "./items.ts";
import { showLibrary } from "./library.ts";
import type { StudySelection } from "./locate.ts";
import { showStudy } from "./study-view.ts";
import { loadVerdicts, onSaveState, type SaveState } from "./verdicts.ts";

const root = document.getElementById("view")!;
const status = document.getElementById("status")!;

let connected = true;
let save: SaveState = { unsent: 0, failing: false };

function showStatus(): void {
  const waiting = save.failing && save.unsent > 0;
  status.hidden = connected && !waiting;
  if (!connected) {
    status.textContent = "논문 학습 앱과 연결이 끊어졌습니다. 앱을 다시 실행하세요.";
    if (save.unsent > 0) status.textContent += ` (저장하지 못한 학습 기록 ${save.unsent}건)`;
  } else if (waiting) {
    status.textContent = `학습 기록 ${save.unsent}건을 저장하지 못했습니다. 자동으로 다시 시도합니다.`;
  }
}

onConnection((next) => {
  connected = next;
  showStatus();
});
onSaveState((next) => {
  save = next;
  showStatus();
});
addEventListener("beforeunload", (event) => {
  if (save.unsent > 0 || hasUnsaved()) event.preventDefault();
});

let screen = new AbortController();

function route(selection?: StudySelection): void {
  screen.abort();
  screen = new AbortController();
  const { signal } = screen;
  document.querySelector<HTMLDialogElement>("dialog[open]")?.close();
  root.replaceChildren();
  scrollTo(0, 0);
  const match = location.hash.match(/^#\/paper\/([^/]+)(\/items|\/diagnoses)?$/);
  if (!match) return showLibrary(root, signal);
  const id = decodeURIComponent(match[1]);
  const list = match[2];
  const notice = h("p", { class: "notice muted", role: "status" }, "논문을 불러오는 중입니다.");
  const timer = setTimeout(() => {
    if (signal.aborted) return;
    root.append(notice);
    enter(notice);
  }, 250);
  const show = list
    ? showItems(root, id, signal, list === "/diagnoses" ? "diagnosis" : "term", (chosen) => {
      history.pushState(null, "", `#/paper/${encodeURIComponent(id)}`);
      route(chosen);
    })
    : showStudy(root, id, signal, selection);
  show.finally(() => {
    clearTimeout(timer);
    notice.remove();
  }).catch(() => {
    if (signal.aborted || root.childElementCount > 0) return;
    root.append(
      h("main", { class: "message" },
        h("h1", {}, "논문을 불러오지 못했습니다."),
        h("p", {}, h("button", { class: "primary", onclick: () => route(selection) }, "다시 시도"), " ", h("a", { class: "button", href: "#/" }, "내 논문"))),
    );
  });
}

addEventListener("mousedown", (event) => {
  if ((event.target as Element).closest("button") && root.querySelector(".study")) event.preventDefault();
});
addEventListener("hashchange", () => route());
keepAlive();
// Opening a paper loads the log again if this fails.
loadVerdicts().catch(() => {});
route();
