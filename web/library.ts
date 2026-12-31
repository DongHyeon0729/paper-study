import { PDF_LIMIT, type FolderProblem, type Library, type LibraryEntry, type Preparation, type Settings } from "../src/model.ts";
import { nextStudyDayStart } from "../src/study.ts";
import { request, UserFacingError } from "./backend.ts";
import { selectPapers, type Group, type Order } from "./catalog.ts";
import { enter, h, inTextField } from "./dom.ts";
import { header, icon } from "./header.ts";
import { notices, type Notice } from "./notice.ts";
import { paperRow } from "./paper-row.ts";
import { openPreparation } from "./preparation.ts";
import { replaceRows, search, tabs } from "./search.ts";
import { openSettings } from "./settings.ts";

const POLL_MS = 2_000;
const RETRY_MS = 5_000;
const ORDER_KEY = "paper-study:order";
const ORDERS: [Order, string][] = [["next", "학습할 순서"], ["title", "제목순"], ["code", "코드순"]];

const HINTS: Partial<Record<Group | "all", string>> = {
  none: "'학습 준비'를 선택하면 Claude가 본문을 분석하고 한국어 설명을 작성합니다.",
  removed: "삭제한 논문의 PDF, 설명, 학습 기록은 그대로 보관합니다. '복원'을 선택하면 목록에 다시 표시됩니다.",
};
const EMPTY_TABS: Record<Group, string> = {
  active: "학습 중인 논문이 없습니다. '준비 전' 탭에서 '학습 준비'를 선택하세요.",
  none: "준비 전인 논문이 없습니다.",
  complete: "학습을 완료한 논문이 없습니다.",
  removed: "삭제한 논문이 없습니다.",
};
const FOLDER_PROBLEMS: Record<FolderProblem, string> = {
  missing: "논문 폴더를 찾을 수 없습니다. 폴더를 옮겼거나 외장 디스크를 분리했는지 확인하세요.",
  denied: "논문 폴더를 읽을 권한이 없습니다. 시스템 설정의 '개인정보 보호 및 보안'에서 '파일 및 폴더'를 열고 '논문 학습'을 허용하세요.",
};

/** What the list looked like when the reader left it. `entries` is null until the first load. */
const kept = { query: "", group: "all" as Group | "all", scroll: 0, entries: null as LibraryEntry[] | null };

/** Whether something still changes without the reader. */
const unsettled = (preparation: Preparation) =>
  preparation.step === "running" || (preparation.step === "stopped" && preparation.ending === true);

type Button = { label: string; primary?: boolean; run: () => void };

export function showLibrary(root: HTMLElement, signal: AbortSignal): void {
  const find = search("제목 또는 코드 검색", signal, draw);
  find.query = kept.query;
  const filters = tabs<Group | "all">("학습 상태", [
    ["all", "전체"], ["active", "학습 중"], ["none", "준비 전"], ["complete", "완료"], ["removed", "삭제됨"],
  ], () => {
    draw();
    enter(blank, list);
  }, kept.group);
  let order = ORDERS.find(([value]) => value === localStorage.getItem(ORDER_KEY))?.[0] ?? "next";
  const sort = h("select", { title: "정렬", "aria-label": "정렬" }, ...ORDERS.map(([value, text]) => h("option", { value }, text)));
  sort.value = order;
  sort.addEventListener("change", () => {
    order = sort.value as Order;
    localStorage.setItem(ORDER_KEY, order);
    draw();
    enter(list);
  });
  const hint = h("p", { class: "hint" });
  const list = h("ul", { class: "papers" });
  const status = h("p", { role: "status" });
  const choices = h("div", { class: "choices" });
  const blank = h("div", { class: "blank muted" }, status, choices);
  const picker = h("input", { type: "file", accept: "application/pdf,.pdf", multiple: true, hidden: true });
  picker.addEventListener("change", () => {
    const files = [...picker.files!];
    // Choosing the same file again must count as a change.
    picker.value = "";
    addFiles(files);
  });
  const notice = notices(signal);
  const settings = (start: "reader" | "folder", then?: (next: Settings) => void) => openSettings(signal, start, (next) => {
    notice.show("settings", { lines: ["설정을 저장했습니다."] });
    then?.(next);
    void refresh();
  });
  root.append(header(undefined, () => settings("reader")), h("main", { class: "library" },
    h("div", { class: "heading" }, h("h1", {}, "내 논문"),
      h("div", { class: "find" }, find.element,
        h("button", {
          title: "PDF 파일을 선택하거나 이 화면에 끌어 놓으세요. (파일당 최대 200MB)",
          onclick: () => picker.click(),
        }, "논문 추가"), picker)),
    h("div", { class: "controls" }, filters.element, h("span", { class: "sort" }, sort, icon("down"))),
    hint, blank, list), notice.element);

  let entries = kept.entries;
  /** Why the list on screen may be missing or old. */
  let failed = false;
  let said = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;
  /** As last told, so that a notice the reader closed does not come back with the next look. */
  let folderProblem: FolderProblem | null = null;
  let adding = Promise.resolve();
  /** An added paper that is still to be brought into view. */
  let arrival: string | undefined;
  /** The paper that the notice in the slot "preparation" is about. */
  let prepared: string | undefined;
  let batches = 0;
  /** What "실행 취소" can still take back, the last removal at the end. */
  let removals: { entry: LibraryEntry; text: string }[] = [];
  signal.addEventListener("abort", () => {
    Object.assign(kept, { query: find.query, group: filters.active, scroll: scrollY, entries });
    clearTimeout(timer);
    highlight(false);
  });
  const highlight = (on: boolean) => document.body.classList.toggle("dropping", on);
  const dragged = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;
  document.addEventListener("dragover", (event) => {
    if (!dragged(event)) return;
    event.preventDefault();
    highlight(true);
  }, { signal });
  document.addEventListener("dragleave", (event) => {
    // No related target means that the drag left the window.
    if (!event.relatedTarget) highlight(false);
  }, { signal });
  document.addEventListener("drop", (event) => {
    if (!dragged(event)) return;
    event.preventDefault();
    highlight(false);
    addFiles([...event.dataTransfer!.files]);
  }, { signal });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refresh();
  }, { signal });
  document.addEventListener("keydown", moveBetweenRows, { signal });

  function moveBetweenRows(event: KeyboardEvent): void {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!(event.target instanceof Element) || document.querySelector("dialog[open]")) return;
    const down = event.key === "ArrowDown";
    const mains = [...list.querySelectorAll<HTMLElement>("[data-main]")];
    let next: HTMLElement | undefined;
    if (event.target === find.input) {
      if (down) next = mains[0];
    } else if (list.contains(event.target)) {
      const index = mains.indexOf(event.target.closest("li")!.querySelector<HTMLElement>("[data-main]")!);
      next = down ? mains[index + 1] : index === 0 ? find.input : mains[index - 1];
    } else if (!inTextField(event.target)) {
      const visible = mains.filter((main) => {
        const { top, bottom } = main.getBoundingClientRect();
        return top >= 0 && bottom <= innerHeight;
      });
      next = down ? visible[0] : visible.at(-1);
    }
    if (!next) return;
    event.preventDefault();
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: "nearest" });
  }

  function draw(): void {
    const { papers, totals } = selectPapers(entries ?? [], find.query, filters.active, order);
    filters.update(entries ? totals : { all: null, active: null, none: null, complete: null, removed: null });
    hint.textContent = (entries && HINTS[filters.active]) ?? "";
    replaceRows(list, papers.map(({ entry, group }) => paperRow(entry, group, actions)));

    if (failed) say("논문 목록을 불러오지 못했습니다. 자동으로 다시 시도합니다.", { label: "다시 시도", run: () => void refresh() });
    else if (!entries) say("논문 목록을 불러오는 중입니다.");
    else if (papers.length > 0) say("");
    else sayEmpty(totals);
  }

  function sayEmpty(totals: Record<Group | "all", number>): void {
    const { query } = find;
    const { active } = filters;
    if (query) {
      const elsewhere = ([["all", "전체 논문"], ["removed", "삭제한 논문"]] as const)
        .find(([tab]) => tab !== active && totals[tab] > 0);
      say(`'${query}' 검색 결과가 없습니다.`,
        ...(elsewhere ? [{ label: `${elsewhere[1]} ${totals[elsewhere[0]]}편 보기`, run: () => filters.select(elsewhere[0]) }] : []),
        {
          label: "검색어 삭제",
          run: () => {
            find.query = "";
            draw();
            find.input.focus();
          },
        });
    } else if (active === "all") {
      say("논문이 없습니다. '논문 추가'를 선택하거나 PDF 파일을 이 화면에 끌어 놓으세요.",
        { label: "논문 추가", primary: true, run: () => picker.click() },
        { label: "논문 폴더 선택", run: () => settings("folder") });
    } else {
      say(EMPTY_TABS[active], ...(totals.all > 0 ? [{ label: `전체 논문 ${totals.all}편 보기`, run: () => filters.select("all") }] : []));
    }
  }

  /** The text in place of the list. Unchanged text is left alone, so polling does not take the focus from its buttons. */
  function say(text: string, ...buttons: Button[]): void {
    const next = [text, ...buttons.map((button) => button.label)].join("\n");
    if (next === said) return;
    said = next;
    status.textContent = text;
    choices.replaceChildren(...buttons.map(({ label, primary, run }) =>
      h("button", { class: primary ? "primary" : undefined, onclick: run }, label)));
  }

  async function refresh(): Promise<void> {
    clearTimeout(timer);
    const current = ++latest;
    const nextDay = nextStudyDayStart(new Date());
    const library = await request<Library>("/api/library").catch(() => null);
    if (signal.aborted || current !== latest) return;
    if (!library) {
      failed = true;
      draw();
      timer = setTimeout(refresh, RETRY_MS);
      return;
    }
    const next = library.papers;
    tellFolder(library.folderProblem);
    if (failed || !entries || JSON.stringify(next) !== JSON.stringify(entries)) {
      const before = entries;
      failed = false;
      entries = next;
      draw();
      if (before) announce(before, next);
      else enter(list);
    }
    showArrival();
    const untilNextDay = nextDay - Date.now();
    const preparing = next.some((entry) => unsettled(entry.preparation));
    timer = setTimeout(refresh, preparing ? Math.min(POLL_MS, untilNextDay) : untilNextDay);
  }

  function tellFolder(problem: FolderProblem | null): void {
    if (problem === folderProblem) return;
    folderProblem = problem;
    if (!problem) return notice.clear("folder");
    notice.show("folder", {
      tone: "error",
      lines: [FOLDER_PROBLEMS[problem]],
      action: { label: "설정 열기", run: () => settings("folder") },
    });
  }

  /** Tells about preparations that ended since the last look. */
  function announce(before: LibraryEntry[], after: LibraryEntry[]): void {
    const reasons = new Set<string>();
    for (const entry of after) {
      const { preparation } = entry;
      const was = before.find(({ id }) => id === entry.id);
      if (entry.removed || !was || was.removed || !unsettled(was.preparation) || unsettled(preparation)) continue;
      if (preparation.step === "ready") tellReady(entry);
      else if (preparation.step === "stopped" && preparation.reason) {
        forget(was);
        reasons.add(preparation.reason);
      }
    }
    // A usage limit ends every preparation at about the same time, so papers with the same reason share a notice.
    for (const reason of reasons) {
      const titles = after.flatMap(({ title, removed, preparation }) =>
        !removed && preparation.step === "stopped" && preparation.reason === reason ? [title] : []);
      notice.show(reason, {
        tone: "error",
        lines: titles.length === 1 ? [`'${titles[0]}' 학습 준비가 중단되었습니다. ${reason}`]
          : [`논문 ${titles.length}편의 학습 준비가 중단되었습니다. ${reason}`, ...titles],
      });
    }
  }

  function tellReady(entry: LibraryEntry): void {
    forget(entry);
    const run = () => { location.hash = `#/paper/${encodeURIComponent(entry.id)}`; };
    notice.show(entry.id, { lines: [`'${entry.title}' 학습 준비를 완료했습니다.`], action: { label: "학습 시작", run } });
  }

  /** Drops what was said about the preparation of a paper, once it is no longer true. */
  function forget({ id, preparation }: LibraryEntry): void {
    notice.clear(id);
    if (prepared === id) notice.clear("preparation");
    if (preparation.step === "stopped" && preparation.reason) notice.clear(preparation.reason);
  }

  function change(id: string, changes: Partial<LibraryEntry>): void {
    entries = entries!.map((entry) => (entry.id === id ? { ...entry, ...changes } : entry));
    draw();
  }

  /**
   * Disables `button` during a request. Its row is then drawn again, moved or gone, so the returned function gives
   * the focus back to the same paper, or to the row that took its place.
   */
  function hold(button: HTMLButtonElement): () => void {
    const row = button === document.activeElement ? button.closest<HTMLElement>("[data-paper]") : null;
    const index = row ? [...list.children].indexOf(row) : -1;
    button.disabled = true;
    return () => {
      button.disabled = false;
      if (!row || (document.activeElement !== document.body && document.activeElement !== button)) return;
      const next = list.querySelector(`[data-paper="${row.dataset.paper}"]`) ?? list.children[Math.min(index, list.children.length - 1)];
      (next?.querySelector<HTMLElement>("[data-main]") ?? find.input).focus({ preventScroll: true });
    };
  }

  /** Starts or stops the preparation of a paper. */
  async function send(entry: LibraryEntry, verb: "prepare" | "stop", button: HTMLButtonElement, done: Notice, failure: string): Promise<void> {
    const release = hold(button);
    try {
      const preparation = await request<Preparation>(`/api/papers/${encodeURIComponent(entry.id)}/${verb}`, undefined, "POST");
      if (signal.aborted) return;
      // The answer counts as seen, so that a preparation that fails at once is still announced.
      change(entry.id, { preparation });
      release();
      // It may have been finished while the page still showed it as running or stopped.
      if (preparation.step === "ready") tellReady(entry);
      else {
        forget(entry);
        prepared = entry.id;
        notice.show("preparation", done);
      }
      await refresh();
    } catch {
      release();
      if (signal.aborted) return;
      prepared = entry.id;
      notice.show("preparation", { tone: "error", lines: [failure] });
    }
  }

  function prepare(entry: LibraryEntry, button: HTMLButtonElement): void {
    void send(entry, "prepare", button, {
      lines: [`'${entry.title}' 학습 준비를 시작했습니다. '학습 중' 탭에 표시됩니다.`],
      action: { label: "준비 중단", run: (own) => stop(entry, own) },
    }, `'${entry.title}' 학습 준비를 시작하지 못했습니다. 다시 시도하세요.`);
  }

  function askToPrepare(entry: LibraryEntry, button: HTMLButtonElement): void {
    openPreparation(entry, signal, {
      settings: (saved) => settings("reader", saved),
      start: () => {
        // The list can have been drawn again behind the dialog, with another button for the same paper.
        const current = list.querySelector<HTMLButtonElement>(`#prepare-${entry.id}`) ?? button;
        current.focus({ preventScroll: true });
        prepare(entry, current);
      },
    });
  }

  function stop(entry: LibraryEntry, button: HTMLButtonElement): void {
    void send(entry, "stop", button,
      { lines: [`'${entry.title}' 학습 준비를 중단했습니다. 이미 전송한 요청이 완료되면 그 설명도 저장합니다.`] },
      `'${entry.title}' 학습 준비를 중단하지 못했습니다. 다시 시도하세요.`);
  }

  function addFiles(files: File[]): void {
    // One batch after another, so that each reports its own outcome.
    if (files.length > 0) adding = adding.then(() => upload(files));
  }

  async function upload(files: File[]): Promise<void> {
    const added: string[] = [];
    const known: string[] = [];
    const failures: string[] = [];
    const retry: File[] = [];
    for (const [index, file] of files.entries()) {
      notice.show("adding", { tone: "busy", lines: [`논문을 추가하는 중입니다. (${index + 1}/${files.length}) ${file.name}`] });
      try {
        if (file.size > PDF_LIMIT) throw new UserFacingError("200MB보다 큰 파일은 추가할 수 없습니다.");
        const path = `/api/papers?name=${encodeURIComponent(file.name)}`;
        // Read first, so that a dropped folder does not look like a lost connection.
        const bytes = await file.arrayBuffer().catch(() => {
          throw new UserFacingError("파일을 읽을 수 없습니다. 폴더가 아닌 PDF 파일을 선택하세요.");
        });
        const result = await request<{ id: string; added: boolean }>(path, new Blob([bytes]), "POST", 60_000);
        (result.added ? added : known).push(result.id);
      } catch (error) {
        // A reason of its own would be the same the next time.
        if (!(error instanceof UserFacingError)) retry.push(file);
        const reason = error instanceof UserFacingError ? error.message : "추가하지 못했습니다. 다시 시도하세요.";
        failures.push(`${file.name}: ${reason}`);
      }
    }
    if (signal.aborted) return;
    const summary = [
      added.length > 0 && `논문 ${added.length}편을 추가했습니다.`,
      known.length > 0 && `이미 목록에 있는 논문 ${known.length}편은 그대로 유지했습니다.`,
    ].filter((sentence) => sentence !== false).join(" ");
    notice.clear("adding");
    // Failures keep a slot of their own, so that the next batch does not take them away.
    const slot = failures.length > 0 ? `batch ${++batches}` : "adding";
    notice.show(slot, {
      tone: failures.length > 0 ? "error" : undefined,
      lines: summary ? [summary, ...failures] : failures,
      action: retry.length > 0 ? { label: "다시 시도", run: () => { notice.clear(slot); addFiles(retry); } } : undefined,
    });
    arrival = added.at(-1) ?? known.at(-1);
    await refresh();
  }

  function showArrival(): void {
    const entry = entries?.find((item) => item.id === arrival && !item.removed);
    if (!entry) return;
    arrival = undefined;
    if (!selectPapers(entries!, find.query, filters.active).papers.some((paper) => paper.entry === entry)) {
      find.query = "";
      filters.select("all");
      draw();
    }
    const item = list.querySelector(`[data-paper="${entry.id}"]`)!;
    item.scrollIntoView({ block: "center" });
    item.querySelector<HTMLElement>("[data-main]")!.focus({ preventScroll: true });
  }

  async function setRemoved(entry: LibraryEntry, removed: boolean, button: HTMLButtonElement): Promise<boolean> {
    const release = hold(button);
    try {
      await request(`/api/papers/${encodeURIComponent(entry.id)}/removed`, removed, "PUT");
    } catch {
      release();
      if (signal.aborted) return false;
      notice.show("list", {
        tone: "error",
        lines: [`'${entry.title}' 논문을 ${removed ? "삭제" : "복원"}하지 못했습니다.`],
        action: { label: "다시 시도", undo: !removed, run: (own) => void (removed ? remove(entry, own) : restore(entry, own)) },
      });
      void refresh();
      return false;
    }
    if (signal.aborted) return false;
    change(entry.id, { removed });
    release();
    void refresh();
    return true;
  }

  async function remove(entry: LibraryEntry, button: HTMLButtonElement): Promise<void> {
    if (!(await setRemoved(entry, true, button))) return;
    forget(entry);
    // Closing the notice gives up what it could take back.
    if (!notice.shown("list")) removals = [];
    const what = entry.preparation.step === "running" ? "목록에서 삭제하고 학습 준비를 중단했습니다." : "목록에서 삭제했습니다.";
    removals.push({ entry, text: `'${entry.title}' 논문을 ${what}` });
    offerUndo();
    notice.focusUndo();
  }

  async function restore(entry: LibraryEntry, button: HTMLButtonElement): Promise<void> {
    if (!(await setRemoved(entry, false, button))) return;
    removals = removals.filter((removal) => removal.entry.id !== entry.id);
    offerUndo(`'${entry.title}' 논문을 복원했습니다.`);
  }

  /** Says `news` and what "실행 취소" takes back next, if anything. */
  function offerUndo(...news: string[]): void {
    const last = removals.at(-1);
    notice.show("list", {
      lines: last ? [...news, last.text] : news,
      action: last && {
        label: "실행 취소",
        undo: true,
        run: async (own) => {
          await restore(last.entry, own);
          document.getElementById(`remove-${last.entry.id}`)?.focus();
        },
      },
    });
  }

  const actions = {
    ask: askToPrepare,
    prepare,
    stop,
    remove: (entry: LibraryEntry, button: HTMLButtonElement) => void remove(entry, button),
    restore: (entry: LibraryEntry, button: HTMLButtonElement) => void restore(entry, button),
  };

  draw();
  scrollTo(0, kept.scroll);
  void refresh();
}
