// One card at a time, keyboard first.
import type { Card, PaperView } from "../src/model.ts";
import { count, nextCard, nextReview, schedule, SET_SIZE, setPauses, standing, studyDay, studyTrack } from "../src/study.ts";
import { openAbout, storyParagraphs } from "./about.ts";
import { inScope, KIND_NAMES, type Scope } from "./catalog.ts";
import { changes, loadDiagnoses } from "./diagnoses.ts";
import { diagnosisTray } from "./diagnosis-tray.ts";
import { enter, h, type Child } from "./dom.ts";
import { cardExplanation, koreanName, sentenceWhere, termName } from "./explanation.ts";
import { header, icon } from "./header.ts";
import { studyLocator, type StudySelection } from "./locate.ts";
import { pageViewer } from "./original.ts";
import { cardDiagnoses, diagnosisMark } from "./past-diagnoses.ts";
import { dayText, follow, introSeen, learnFirst, markIntroSeen, openPaper, progressNow, savedScope, saveScope, stageText, today, unknown } from "./paper.ts";
import { tabs } from "./search.ts";
import { trailAfterUndo } from "./trail.ts";
import { addVerdict, addVerdicts, verdictLog } from "./verdicts.ts";

/** "read" is a term missed from the front: the verdict is in, the explanation is being read. */
type Phase = "front" | "revealed" | "read";

type OpenCard = {
  card: Card;
  phase: Phase;
  /** From the explanation on. It holds what the reader opened in 지난 진단. */
  diagnoses?: ReturnType<typeof cardDiagnoses>;
};
/** A card as the reader left it. */
type Visit = OpenCard & { scroll: number };

type Screen =
  | { kind: "intro" }
  | { kind: "card"; trail: Visit[] } & OpenCard
  | { kind: "break" }
  | { kind: "done" };

const SCOPES: [Scope, string][] = [["all", "전체"], ["word", KIND_NAMES.word], ["symbol", KIND_NAMES.symbol], ["sentence", KIND_NAMES.sentence]];

export async function showStudy(root: HTMLElement, id: string, signal: AbortSignal, selection?: StudySelection): Promise<void> {
  let paper = await openPaper(id);
  if (signal.aborted) return;
  let needsOf = learnFirst(paper.cards);
  let screen: Screen = { kind: "done" };
  /** Of the card on screen. */
  let marks: { update: () => void }[] = [];
  /** The way back at each verdict given on this screen, for an undo. */
  let judgedFrom: Visit[][] = [];

  const summary = h("div", { class: "summary" });
  const bar = h("progress", { "aria-label": "이번 학습 진행률" });
  const scheduleNow = () => schedule(paper.cards, progressNow(), today());
  const cardsIn = (value: Scope, cards = scheduleNow()) => cards.filter(({ card }) => inScope(value, card));
  const nextIn = (value: Scope) => nextCard(cardsIn(value));
  const remembered = SCOPES.find(([value]) => value === savedScope(id))?.[0] ?? "all";
  const scope = tabs<Scope>("학습할 유형", SCOPES, changeScope, nextIn(remembered) ? remembered : "all");
  const stage = h("section", { class: "stage", "aria-live": "polite", tabindex: -1 });
  const resized = new ResizeObserver(holdSource);
  resized.observe(stage);
  signal.addEventListener("abort", () => resized.disconnect());
  const viewer = pageViewer();
  const locator = studyLocator(paper, study, selection);
  const overlay = viewer.dialog;
  const tray = diagnosisTray(id, () => paper.cards, () => stage, signal, "L");

  const key = (name: string | SVGElement, label: string, run: () => void, extra: string) =>
    h("button", { class: extra, onclick: run }, h("span", {}, label), h("kbd", { "aria-hidden": "true" }, name));

  const undoKey = key("Z", "실행 취소", undo, "side undo");
  undoKey.title = "실행 취소 (Z)";
  undoKey.prepend(icon("undo"));
  const undoTarget = h("span", { class: "last" });
  undoKey.querySelector("kbd")!.before(undoTarget);
  const dontKey = key(icon("back"), "모른다", () => judge("dont"), "dont");
  const spaceKey = key("Space", "설명 보기", space, "primary space");
  const knowKey = key(icon("forward"), "안다", () => judge("know"), "know");
  const pageKey = key("P", "원문 보기", togglePage, "side page-key");
  pageKey.title = "원문 보기 (P)";
  pageKey.prepend(icon("expand"));
  const returnKey = key("B", "돌아가기", () => goBack(), "return");
  returnKey.setAttribute("aria-keyshortcuts", "B");
  const visits = h("ol", {});
  const wayBack = h("nav", { class: "trail", "aria-label": "돌아갈 항목", hidden: true }, returnKey, visits);
  /** The trail that `wayBack` shows. It is rebuilt only for another one, so that its buttons keep the focus. */
  let shownTrail: Visit[] = [];

  root.append(
    header({ paper, view: "study", about, locate: locator.open }),
    locator.dialog,
    h("main", { class: "study" },
      h("div", { class: "track" },
        h("div", { class: "scope" }, scope.element, tray.button),
        summary, bar, wayBack),
      stage,
      tray.toasts,
      overlay,
      h("footer", {}, undoKey, h("div", { class: "judge" }, dontKey, spaceKey, knowKey), pageKey)));

  function study({ card }: StudySelection): void {
    open(card);
    stage.focus({ preventScroll: true });
  }

  function open(card: Card, trail: Visit[] = []): void {
    show({ kind: "card", card, phase: "front", trail });
  }

  /** The card on screen as the reader leaves it, and the way back from it. */
  function leaving(): { visit: Visit; trail: Visit[] } | null {
    if (screen.kind !== "card") return null;
    const { card, phase, diagnoses, trail } = screen;
    return { visit: { card, phase, diagnoses, scroll: stage.scrollTop }, trail };
  }

  function visit(term: Card): void {
    const left = leaving();
    if (!left) return;
    // Two terms that explain each other must not grow the trail round and round.
    const at = left.trail.findIndex((earlier) => earlier.card.id === term.id);
    if (at >= 0) goBack(at);
    else open(term, [...left.trail, left.visit]);
  }

  /** To the card at `to` on the trail, as the reader left it. */
  function goBack(to = -1): void {
    if (screen.kind !== "card") return;
    const earlier = screen.trail.at(to);
    if (!earlier) return;
    const { scroll, phase, ...left } = earlier;
    show({ kind: "card", ...left, phase: "front", trail: screen.trail.slice(0, to) });
    if (phase !== "front") reveal(left.card, phase);
    stage.scrollTop = scroll;
  }

  function judge(verdict: "know" | "dont"): void {
    if (screen.kind !== "card" || overlay.open) return;
    const { card, phase, trail } = screen;
    if (phase === "read") return;
    // A sentence cannot be judged before its explanation is shown.
    if (card.type === "sentence" && phase === "front") return;
    pauses.beforeVerdict();
    addVerdict(card.id, verdict);
    judgedFrom.push(trail);
    if (card.type === "term" && phase === "front" && verdict === "dont") {
      reveal(card, "read");
    } else {
      moveOn();
    }
  }

  // A click on a closed card shows its explanation, unless the click ends a text selection.
  stage.addEventListener("click", (event) => {
    if (screen.kind !== "card" || screen.phase !== "front" || !getSelection()?.isCollapsed) return;
    if ((event.target as Element).closest(".card, button")?.matches(".card")) reveal(screen.card, "revealed");
  });

  function space(): void {
    if (overlay.open) return;
    if (screen.kind === "intro") {
      markIntroSeen(paper.id);
      advance();
    } else if (screen.kind === "break") {
      advance();
    } else if (widens()) {
      scope.select("all");
    } else if (screen.kind === "card") {
      if (screen.phase === "front") reveal(screen.card, "revealed");
      else if (screen.phase === "read") moveOn();
    }
  }

  const records = () => standing(verdictLog(), new Set(paper.cards.map((card) => card.id)));
  const todays = () => records().filter((event) => studyDay(new Date(event.at)) === today());
  const pauses = setPauses(() => todays().length);

  function undo(): void {
    const id = todays().at(-1)?.card;
    const card = paper.cards.find((other) => other.id === id);
    if (!card || screen.kind === "intro") return;
    addVerdict(card.id, "undo");
    open(card, trailAfterUndo(card, leaving(), judgedFrom.pop() ?? []));
  }

  function about(): void {
    openAbout(paper, records().length, () => {
      addVerdicts(records().reverse().map(({ card }) => ({ card, verdict: "undo" })));
      judgedFrom = [];
      advance();
    });
  }

  // The page would give away what a term means before the reader has recalled it.
  const hasOriginal = (card: Card, phase: Phase) => card.places.length > 0 && (card.type === "sentence" || phase !== "front");

  function togglePage(): void {
    if (overlay.open) {
      overlay.close();
    } else if (screen.kind === "card" && hasOriginal(screen.card, screen.phase)) {
      viewer.show(paper, screen.card.places);
    }
  }

  /** The chosen kind is done for today while other kinds are not. */
  const widens = () => screen.kind === "done" && scope.active !== "all" && nextIn("all") !== null;

  function changeScope(): void {
    saveScope(id, scope.active);
    if (screen.kind === "card" && inScope(scope.active, screen.card)) {
      focusStage();
      return updateChrome();
    }
    if (screen.kind === "intro") markIntroSeen(paper.id);
    // Leaving the card for another kind also leaves the way back.
    if (screen.kind === "card") screen = { ...screen, trail: [] };
    if (screen.kind === "card" && screen.phase === "read") moveOn();
    else advance();
  }

  function advance(): void {
    const card = nextIn(scope.active);
    if (card) open(card);
    else show({ kind: "done" });
  }

  // Study pauses after a full set, unless no card is left for today. A detour is not interrupted.
  function moveOn(): void {
    if (screen.kind === "card" && screen.trail.length) return goBack();
    const due = pauses.due();
    pauses.taken();
    if (due && nextIn(scope.active)) show({ kind: "break" });
    else advance();
  }

  function show(next: Screen): void {
    // The done screen is rebuilt while a paper is being prepared. `screen` starts as done over an empty stage.
    const redrawn = screen.kind === "done" && next.kind === "done" && stage.childElementCount > 0;
    screen = next;
    overlay.close();
    const view = next.kind === "intro" ? intro()
      : next.kind === "done" ? done()
      : next.kind === "break" ? pause()
      : face(next.card);
    stage.replaceChildren(view);
    if (!redrawn) enter(view);
    stage.scrollTop = 0;
    holdSource();
    // The way back is drawn first, because drawing it can drop the focus.
    updateChrome();
    focusStage();
  }

  /** Where the original of a sentence stops scrolling: at its top, or at its end when it is taller than the stage. */
  function holdSource(): void {
    const source = stage.querySelector<HTMLElement>(".sentence .source");
    const { paddingTop, paddingBottom } = getComputedStyle(stage);
    const room = stage.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
    source?.style.setProperty("top", `${Math.min(0, room - source.offsetHeight)}px`);
  }

  // Arrow and page keys scroll only the focused area. A control reached with Tab keeps its focus.
  function focusStage(): void {
    const focused = document.activeElement;
    // The browser takes the focus from a button that is now hidden only later.
    if (focused === document.body || focused?.matches("footer [hidden]")) stage.focus({ preventScroll: true });
  }

  // Fills the answer side only, so the original and the term stay where they are.
  function reveal(card: Card, phase: "revealed" | "read"): void {
    if (screen.kind !== "card") return;
    const { diagnoses = keyedDiagnoses(card) } = screen;
    screen = { ...screen, phase, diagnoses };
    // On a card the reader comes back to, they are as old as the visit.
    diagnoses.update();
    const answer = cardExplanation(card, needsOf(card), visit, ...(card.type === "term" ? source(card) : []));
    answer.querySelectorAll(".learn").forEach((button, i) => {
      if (i >= 9) return;
      button.setAttribute("aria-keyshortcuts", String(i + 1));
      button.append(h("kbd", { "aria-hidden": "true" }, String(i + 1)));
    });
    const slot = stage.querySelector<HTMLElement>(".answer")!;
    const { asked, diagnose, button: past, list } = diagnoses;
    slot.replaceChildren(answer, asked, diagnose, past, list);
    stage.querySelector(".marks")?.remove();
    enter(answer, asked, diagnose, past);
    // A diagnosis can have finished meanwhile. Studying goes on without it when this fails.
    loadDiagnoses(id).catch(() => {});
    // A card that is still rising would be measured up to 6px too low.
    for (const animation of stage.firstElementChild!.getAnimations()) animation.finish();
    if (slot.getBoundingClientRect().top > stage.getBoundingClientRect().bottom - 100) {
      slot.scrollIntoView({ block: "start" });
    }
    updateChrome();
    focusStage();
  }

  function keyedDiagnoses(card: Card) {
    const diagnoses = cardDiagnoses(id, card);
    for (const [button, name] of [[diagnoses.diagnose, "D"], [diagnoses.button, "H"]] as const) {
      button.setAttribute("aria-keyshortcuts", name);
      button.append(h("kbd", { "aria-hidden": "true" }, name));
    }
    return diagnoses;
  }

  function face(card: Card): HTMLElement {
    const needs = needsMark(card);
    const diagnosis = diagnosisMark(id, card);
    marks = [needs, diagnosis];
    const row = h("div", { class: "marks" }, needs.button, diagnosis.button);
    if (card.type === "term") {
      return h("article", { class: "card term" },
        h("div", { class: "question" },
          h("h1", { class: card.symbol ? "word symbol" : "word" }, termName(card)),
          h("p", { class: "translation" }, koreanName(card)),
          row),
        h("div", { class: "answer" }));
    }
    return h("article", { class: "card sentence" },
      h("div", { class: "source" }, ...source(card), row),
      h("div", { class: "answer" }, h("p", { class: "prompt" }, "문장의 뜻을 직접 설명해 보세요.")));
  }

  /** How much there is to learn first, until the list says it. No names, which could give away what the card means. */
  function needsMark(card: Card) {
    const button = h("button", {
      class: "needs-mark",
      onclick: () => {
        reveal(card, "revealed");
        stage.querySelector(".needs")!.scrollIntoView({ block: "nearest" });
      },
    });
    function update(): void {
      const left = needsOf(card).length;
      button.hidden = left === 0;
      button.textContent = `먼저 학습할 항목 ${left}개`;
    }
    update();
    return { button, update };
  }

  // The explanation comes from an AI, so the original is always there to compare.
  function source(card: Card): Child[] {
    if (card.places.length === 0) return [];
    const where = card.places.map((place) => `${place.page}쪽`).join(", ");
    return [
      h("p", { class: "muted where" }, card.type === "sentence" ? `${card.section} (${where})` : `원문 ${where}`),
      ...viewer.excerpts(paper, card.places),
    ];
  }

  function intro(): HTMLElement {
    return h("article", { class: "message story" },
      h("h1", {}, paper.title),
      ...storyParagraphs(paper));
  }

  function pause(): HTMLElement {
    const latest = new Map(todays().map((event) => [event.card, event.verdict]));
    const known = [...latest.values()].filter((verdict) => verdict === "know").length;
    return h("article", { class: "message done" },
      h("h1", {}, "이번 학습을 완료했습니다."),
      h("p", {}, `오늘 학습한 항목 ${latest.size}개 (안다 ${known}개, 모른다 ${latest.size - known}개)`));
  }

  function done(): HTMLElement {
    const cards = cardsIn(scope.active);
    const counts = count(cards);
    const { preparation } = paper;
    const name = scope.active === "all" ? null : KIND_NAMES[scope.active];
    const lines: Child[] = [];
    let title = name ? `오늘 ${name} 학습을 완료했습니다.` : "오늘 학습을 완료했습니다.";

    if (preparation.step === "running") {
      title = "다음 항목이 준비되면 학습을 계속합니다.";
      lines.push(h("p", {}, stageText(preparation)));
    } else if (preparation.step === "stopped") {
      title = "학습 준비가 중단되었습니다.";
      lines.push(h("p", {}, preparation.reason ?? "'내 논문'에서 '준비 재개'를 선택하세요."));
    } else if (name && cards.length === 0) {
      title = `학습할 ${name} 항목이 없습니다.`;
    } else if (counts.remaining === 0 && counts.later === 0) {
      title = name ? `${name} 학습을 모두 완료했습니다.` : "모든 항목을 학습했습니다.";
    }

    const widen = widens();
    const review = widen ? null : nextReview(cards);
    if (review) {
      lines.push(h("p", { class: "muted" }, `${dayText(review.day)} ${review.count}개 항목을 복습합니다.`));
    }

    return h("article", { class: "message done" },
      h("h1", {}, title), ...lines, !widen && h("a", { class: "button primary", href: "#/" }, "내 논문"));
  }

  function updateTrack() {
    const judged = todays().length;
    const current = screen.kind === "card" && screen.phase !== "read" ? screen.card : undefined;
    const cards = scheduleNow();
    const { counts, set } = studyTrack(cardsIn(scope.active, cards), judged, current);
    // A full set stays full until its pause is over. A detour can delay the pause.
    if (screen.kind === "break" || pauses.due()) {
      set.done = set.size = SET_SIZE;
    }
    const finished = screen.kind === "done";
    bar.max = finished ? 1 : Math.max(set.size, 1);
    bar.value = finished ? 1 : set.done;
    summary.replaceChildren();
    if (!finished) summary.append(h("span", {}, `이번 학습 ${set.done}/${set.size}`));
    if (counts.due) summary.append(h("span", { class: "due" }, `오늘 복습 ${counts.due}개`));
    const left = (value: Scope) => {
      const { remaining, due } = count(cardsIn(value, cards));
      return remaining + due;
    };
    scope.update({ all: left("all"), word: left("word"), symbol: left("symbol"), sentence: left("sentence") });
    return counts;
  }

  function updateUndo(): void {
    const last = todays().at(-1);
    const card = paper.cards.find((other) => other.id === last?.card);
    undoKey.hidden = screen.kind === "intro" || !card;
    undoTarget.replaceChildren();
    if (undoKey.hidden || !card) return;
    const page = card.places[0]?.page;
    undoTarget.append(card.type === "term" ? termName(card) : page ? `문장 (${page}쪽)` : "문장");
  }

  function updateWayBack(): void {
    const trail = screen.kind === "card" ? screen.trail : [];
    if (trail === shownTrail) return;
    shownTrail = trail;
    const appears = wayBack.hidden && trail.length > 0;
    // A hidden button would keep the focus and with it the arrow keys.
    if (!trail.length && wayBack.contains(document.activeElement)) stage.focus({ preventScroll: true });
    wayBack.hidden = trail.length === 0;
    visits.replaceChildren(...trail.map(({ card }, i) => h("li", {},
      h("button", { class: "visit", onclick: () => goBack(i) }, card.type === "term" ? termName(card) : sentenceWhere(card)))));
    if (appears) enter(wayBack);
  }

  function updateChrome(): void {
    updateWayBack();
    const counts = updateTrack();
    updateUndo();

    const current = screen.kind === "card" ? screen : null;
    const judgeable = current && (current.phase === "revealed" || (current.phase === "front" && current.card.type === "term"));
    dontKey.hidden = knowKey.hidden = !judgeable;
    const widen = widens();
    spaceKey.hidden = (screen.kind === "done" && !widen) || current?.phase === "revealed";
    const startLabel = counts.due ? "복습 시작" : "학습 시작";
    spaceKey.firstElementChild!.textContent = screen.kind === "intro" ? startLabel
      : screen.kind === "break" ? "계속 학습"
      : widen ? "전체 학습"
      : current?.phase !== "read" ? "설명 보기" : current.trail.length ? "돌아가기" : "다음 항목";
    pageKey.hidden = !current || !hasOriginal(current.card, current.phase);
  }

  const keys: Record<string, () => void> = {
    ArrowLeft: () => judge("dont"),
    ArrowRight: () => judge("know"),
    Space: space,
    KeyD: () => stage.querySelector<HTMLButtonElement>(".diagnose, .diagnosis-mark:not([hidden])")?.click(),
    KeyH: () => stage.querySelector<HTMLButtonElement>(".past:not([hidden])")?.click(),
    KeyZ: undo,
    KeyP: togglePage,
    KeyL: tray.open,
    Slash: locator.open,
    KeyB: () => goBack(),
  };
  for (let n = 1; n <= 9; n++) {
    keys[`Digit${n}`] = () => stage.querySelectorAll<HTMLButtonElement>(".learn")[n - 1]?.click();
  }
  // `code` rather than `key`, so the Korean input source does not disable Z and P.
  document.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    if (document.querySelector("dialog[open]") && !(overlay.open && event.code === "KeyP")) return;
    const run = keys[event.code];
    // Shift makes it "?", which shows the shortcuts.
    if (!run || (event.code === "Slash" && event.shiftKey)) return;
    // A control reached with Tab keeps its own Space.
    if (event.code === "Space" && document.activeElement?.matches("button:focus-visible, a:focus-visible, summary:focus-visible")) return;
    event.preventDefault();
    // A held key must not judge card after card.
    if (!event.repeat) run();
  }, { signal });

  // A tab left open overnight has reviews the next morning, and its pause is about yesterday.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (screen.kind === "done" || (screen.kind === "break" && todays().length === 0)) advance();
  }, { signal });

  changes.addEventListener("change", () => {
    for (const mark of marks) mark.update();
    if (screen.kind === "card") screen.diagnoses?.update();
    focusStage();
  }, { signal });

  follow(paper, signal, (next: PaperView) => {
    paper = next;
    needsOf = learnFirst(next.cards);
    for (const mark of marks) mark.update();
    locator.update(next);
    tray.update();
    if (screen.kind === "done") advance();
    else updateChrome();
  });

  if (selection) return study(selection);

  // Terms are shared between papers, so only this paper's own cards tell whether it was opened before.
  const judged = progressNow().states;
  const visited = introSeen(paper.id) ||
    paper.cards.some((card) => !card.id.startsWith("term:") && judged.has(card.id));
  if (visited) markIntroSeen(paper.id);
  if (paper.story && !visited && paper.cards.some((card) => unknown(judged.get(card.id) ?? { kind: "new" }))) show({ kind: "intro" });
  else advance();
}
