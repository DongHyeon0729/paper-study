// The dialog for what the reader set up: their level and the folder with their PDFs.
import { mergeSettings, READER_LIMIT, type Reader, type Settings, type SettingsChange } from "../src/model.ts";
import { request, UserFacingError } from "./backend.ts";
import { enter, h, showDialog } from "./dom.ts";
import { icon } from "./header.ts";

/** The window of the server stays until the reader answers it. */
const CHOOSE_TIMEOUT = 60 * 60_000;

const FIELDS: [keyof Reader, string, string][] = [
  ["field", "전공 분야", "예: 컴퓨터공학 학부 3학년"],
  ["knows", "이미 아는 내용", "예: 선형대수, 확률, 파이썬"],
  ["learning", "기초부터 설명할 내용", "예: 신경망, 최적화 이론"],
];

/** What the reader typed or chose and has not saved. */
let draft: SettingsChange = {};

function changes(from: Settings, to: Settings): SettingsChange {
  const words = FIELDS.map(([key]) => key).filter((key) => from.reader[key].trim() !== to.reader[key].trim());
  return {
    ...(words.length > 0 && { reader: Object.fromEntries(words.map((key) => [key, to.reader[key]])) }),
    ...(from.folder !== to.folder && { folder: to.folder }),
  };
}
const isEmpty = (change: SettingsChange) => Object.keys(change).length === 0;

export function openSettings(signal: AbortSignal, start: "reader" | "folder", saved: (next: Settings) => void): void {
  const body = h("div", { class: "request-body" });
  const dialog = h("dialog", { class: "request-dialog settings", "aria-labelledby": "settings-title" },
    h("form", { method: "dialog" }, h("h2", { id: "settings-title" }, "설정"),
      h("button", { class: "icon-button close", "aria-label": "닫기", title: "닫기 (Esc)" }, icon("close"))),
    body);
  showDialog(dialog, signal);

  async function load(): Promise<void> {
    body.replaceChildren(h("p", { class: "muted", role: "status" }, "설정을 불러오는 중입니다."));
    try {
      const stored = await request<Settings>("/api/settings");
      if (dialog.open) edit(stored);
    } catch (error) {
      if (!dialog.open) return;
      const retry = h("button", { class: "primary", onclick: () => void load() }, "다시 시도");
      body.replaceChildren(h("p", { role: "alert" },
        error instanceof UserFacingError ? error.message : "설정을 불러오지 못했습니다."), retry);
      retry.focus();
    }
  }

  function edit(stored: Settings): void {
    let current = mergeSettings(stored, draft);
    draft = changes(stored, current);
    let saving = false;
    let choosing = false;

    const inputs = FIELDS.map(([key, label, placeholder]) => {
      const props = { maxlength: READER_LIMIT, placeholder, autocomplete: "off" };
      const input = key === "field" ? h("input", { type: "text", ...props }) : h("textarea", { rows: 2, ...props });
      input.value = current.reader[key];
      input.addEventListener("input", () => change({ ...current, reader: { ...current.reader, [key]: input.value } }));
      if (input instanceof HTMLInputElement) input.addEventListener("keydown", (event) => {
        // An Enter that ends an IME composition belongs to the text.
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        if (!event.repeat) void save();
      });
      return { input, label: h("label", {}, label, input) };
    });

    const path = h("p", { class: "folder" });
    const choose = h("button", { onclick: () => void chooseFolder() }, "폴더 선택");
    const clear = h("button", {
      onclick: () => {
        change({ ...current, folder: null });
        choose.focus();
      },
    }, "선택 해제");
    const waiting = h("p", { class: "muted", role: "status" });
    const replaced = h("p", { class: "replaced" }, "이전 폴더의 논문은 목록에서 사라지고, 진행 중인 준비는 중단됩니다. 설명과 학습 기록은 보관합니다.");
    const unsaved = h("p", { class: "muted", role: "status" });
    const failure = h("p", { role: "alert" });
    const submit = h("button", { class: "primary", onclick: () => void save() }, "저장");

    function draw(): void {
      path.textContent = current.folder ?? "선택한 폴더가 없습니다.";
      path.classList.toggle("muted", current.folder === null);
      clear.hidden = current.folder === null;
      choose.disabled = choosing;
      waiting.textContent = choosing ? "열린 창에서 폴더를 선택하세요." : "";
      replaced.hidden = stored.folder === null || current.folder === stored.folder;
      submit.disabled = saving || isEmpty(draft);
    }

    function change(next: Settings): void {
      current = next;
      draft = changes(stored, current);
      unsaved.textContent = "";
      failure.textContent = "";
      draw();
    }

    function fail(error: unknown, otherwise: string): void {
      failure.textContent = error instanceof UserFacingError ? error.message : otherwise;
      enter(failure);
    }

    async function chooseFolder(): Promise<void> {
      choosing = true;
      failure.textContent = "";
      draw();
      enter(waiting);
      // A click beside this dialog, on the way to the window, must not close it.
      dialog.setAttribute("closedby", "closerequest");
      try {
        const { path: chosen } = await request<{ path: string | null }>("/api/folder", undefined, "POST", CHOOSE_TIMEOUT);
        choosing = false;
        if (!dialog.open) {
          if (chosen !== null) draft = { ...draft, folder: chosen };
          return;
        }
        if (chosen === null) draw();
        else {
          change({ ...current, folder: chosen });
          enter(path);
        }
      } catch (error) {
        choosing = false;
        draw();
        fail(error, "폴더 선택 창을 열지 못했습니다. 다시 시도하세요.");
      }
      dialog.setAttribute("closedby", "any");
      // The button was disabled meanwhile and has lost the focus.
      if (document.activeElement === document.body || document.activeElement === dialog) choose.focus();
    }

    async function save(): Promise<void> {
      if (submit.disabled) return;
      saving = true;
      failure.textContent = "";
      draw();
      const sent = draft;
      try {
        const next = await request<Settings>("/api/settings", sent, "PATCH");
        // What was typed during the request is still unsaved.
        if (draft === sent) draft = {};
        if (dialog.open) dialog.close();
        saved(next);
      } catch (error) {
        saving = false;
        draw();
        fail(error, "설정을 저장하지 못했습니다. 다시 시도하세요.");
        if (document.activeElement === document.body || document.activeElement === dialog) submit.focus();
      }
    }

    body.replaceChildren(
      h("section", {}, h("h3", {}, "지식수준"), ...inputs.map(({ label }) => label),
        h("p", { class: "muted" }, "설명과 진단 문제를 새로 작성할 때 Claude에 전송합니다. 이미 작성한 설명은 바뀌지 않습니다.")),
      h("section", {}, h("h3", {}, "논문 폴더"), path, h("div", { class: "folder-actions" }, choose, clear), waiting,
        h("p", { class: "muted" }, "폴더에 있는 PDF가 '내 논문'에 표시됩니다. 하위 폴더는 제외하며, 파일은 변경하거나 삭제하지 않습니다."),
        replaced),
      unsaved, failure, submit);
    draw();
    if (!isEmpty(draft)) unsaved.textContent = "저장하지 않은 내용이 있습니다.";
    enter(body);
    if (start === "folder") choose.focus();
    else inputs[0].input.focus({ preventScroll: true });
  }

  void load();
}
