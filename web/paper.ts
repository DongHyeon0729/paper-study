// What both paper screens share: loading, polling while cards are still being
// made, and words for a card's state.
import type { Card, PaperView, Preparation, TermCard } from "../src/model.ts";
import { prerequisites } from "../src/prerequisites.ts";
import { replay, stateOf, studyDay, type CardState, type Progress } from "../src/study.ts";
import { request } from "./backend.ts";
import type { Scope } from "./catalog.ts";
import { loadVerdicts, verdictLog } from "./verdicts.ts";

const POLL_MS = 3_000;

/** In the order in which they run. */
export const STAGES = { structure: "논문 구조 분석 중", terms: "단어와 기호 정리 중", sentences: "문장 설명 작성 중" };

export function stageText(preparation: Extract<Preparation, { step: "running" }>): string {
  const { stage, done, total } = preparation;
  return `${STAGES[stage]} (${done}/${total})`;
}

const INTRO_KEY = "paper-study:introduced:";
export const introSeen = (id: string) => localStorage.getItem(INTRO_KEY + id) !== null;
export const markIntroSeen = (id: string) => localStorage.setItem(INTRO_KEY + id, "1");

const SCOPE_KEY = "paper-study:scope:";
export const savedScope = (id: string) => localStorage.getItem(SCOPE_KEY + id);
export const saveScope = (id: string, scope: Scope) => localStorage.setItem(SCOPE_KEY + id, scope);

export const remainingText = (remaining: number) => `남은 항목 ${remaining.toLocaleString("ko-KR")}개`;

export function modelText(models: (string | null)[]): string {
  const names = models.filter((id) => id !== null).map((id) =>
    id.replace(/^claude-(opus|sonnet|haiku)-(\d+)-(\d{1,3})$/, (_, family: string, major, minor) =>
      `${family[0].toUpperCase()}${family.slice(1)} ${major}.${minor}`));
  if (!names.length) return "기록 없음";
  return names.join(", ") + (models.includes(null) ? " (일부 기록 없음)" : "");
}

const fetchPaper = (id: string) => request<PaperView>(`/api/papers/${encodeURIComponent(id)}`);

export async function openPaper(id: string): Promise<PaperView> {
  const [paper] = await Promise.all([fetchPaper(id), loadVerdicts()]);
  return paper;
}

/** Calls `update` with fresh data for as long as the preparation runs. */
export function follow(paper: PaperView, signal: AbortSignal, update: (next: PaperView) => void): void {
  if (paper.preparation.step !== "running") return;
  const timer = setTimeout(async () => {
    const next = await fetchPaper(paper.id).catch(() => paper);
    if (signal.aborted) return;
    if (next !== paper) update(next);
    follow(next, signal, update);
  }, POLL_MS);
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
}

export const progressNow = (): Progress => replay(verdictLog());
export const today = (): number => studyDay(new Date());

export function dayText(day: number): string {
  if (day <= today()) return "오늘";
  if (day === today() + 1) return "내일";
  const date = new Date(day * 86_400_000);
  return `${date.getUTCMonth() + 1}월 ${date.getUTCDate()}일`;
}

export const unknown = (state: CardState) => state.kind === "new" || state.kind === "missed";

/** The prerequisites of a card that the reader does not know yet. */
export function learnFirst(cards: Card[]): (card: Card) => TermCard[] {
  const needsOf = prerequisites(cards);
  return (card) => {
    const progress = progressNow();
    return needsOf(card).filter((term) => unknown(stateOf(term, progress)));
  };
}

export function stateText(card: Card, progress: Progress): string {
  if (card.type === "term" && card.assumed && !progress.states.has(card.id)) {
    return card.symbol ? "이미 아는 기호" : "이미 아는 단어";
  }
  const state = stateOf(card, progress);
  switch (state.kind) {
    case "new":
      return "학습 전";
    case "missed":
      return "모름";
    case "known":
      return "학습 완료";
    case "review":
      return `${dayText(state.due)} 복습`;
  }
}
