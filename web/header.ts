import type { PaperView } from "../src/model.ts";
import { h } from "./dom.ts";

const paths = {
  pin: "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Zm-5 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  back: "M19 12H5m7-7-7 7 7 7",
  forward: "M5 12h14m-7-7 7 7-7 7",
  list: "M9 6h12M9 12h12M9 18h12M3 6h.8M3 12h.8M3 18h.8",
  keyboard: "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8",
  question: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM9.4 9.5a2.6 2.6 0 1 1 4 2.2q-1.4.8-1.4 2M12 16.8h.1",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5",
  moon: "M20.7 14A9 9 0 1 1 10 3.3 7.5 7.5 0 0 0 20.7 14Z",
  undo: "M9 5 4 10l5 5M4 10h10a6 6 0 0 1 6 6v3",
  clock: "M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  expand: "M9 4H4v5M15 4h5v5M4 15v5h5m6 0h5v-5",
  check: "m5 12 4 4L19 6",
  close: "M6 6l12 12M6 18L18 6",
  down: "m6 9 6 6 6-6",
  trash: "M4 7h16M10 3h4M6 7l1 13q0 1 1 1h8q1 0 1-1l1-13M10 11v6m4-6v6",
  sliders: "M3 7h10m6 0h2M3 17h2m6 0h10M19 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM11 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1Zm0 0v14",
};

export function icon(name: keyof typeof paths): SVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

const guide = document.querySelector<HTMLDialogElement>("#guide")!;
const libraryGuide = document.querySelector<HTMLDialogElement>("#library-guide")!;
document.addEventListener("keydown", (event) => {
  if (event.key !== "?" || event.ctrlKey || event.altKey || event.metaKey || event.isComposing || event.repeat) return;
  if (event.target instanceof HTMLInputElement || document.querySelector("dialog[open]")) return;
  (document.querySelector(".library") ? libraryGuide : guide).showModal();
});

const themeKey = "paper-study:theme";
const system = matchMedia("(prefers-color-scheme: dark)");
const theme = h("button", { class: "icon-button" });

function applyTheme(): void {
  const scheme = localStorage.getItem(themeKey) ?? (system.matches ? "dark" : "light");
  document.documentElement.dataset.theme = scheme;
  // Hover transitions would leave some controls in the old colors for a moment.
  for (const animation of document.getAnimations()) if (animation instanceof CSSTransition) animation.finish();
  const dark = scheme === "dark";
  theme.replaceChildren(icon(dark ? "sun" : "moon"));
  theme.title = dark ? "라이트 모드로 전환" : "다크 모드로 전환";
  theme.setAttribute("aria-label", theme.title);
}

theme.addEventListener("click", () => {
  const dark = document.documentElement.dataset.theme !== "dark";
  if (dark === system.matches) localStorage.removeItem(themeKey);
  else localStorage.setItem(themeKey, dark ? "dark" : "light");
  applyTheme();
});
system.addEventListener("change", applyTheme);
applyTheme();

type Context = { paper: PaperView; locate: () => void } & ({ view: "study"; about: () => void } | { view: "items" });

/** Passing `settings` adds the settings button. */
export function header(context?: Context, settings?: () => void): HTMLElement {
  const paper = context?.paper;
  const items = context?.view === "items";
  const back = items && paper ? `#/paper/${encodeURIComponent(paper.id)}` : "#/";
  document.title = paper ? `${paper.title} - 논문 학습` : "논문 학습";
  return h("header", { class: "mast" },
    h("nav", { "aria-label": "주요 메뉴" },
      paper
        ? h("a", { class: "back", href: back }, icon("back"), items ? "학습 화면" : "내 논문")
        : h("a", { class: "brand", href: "#/" }, h("img", { src: "/mark.svg", alt: "", width: 28, height: 28 }), "논문 학습"),
      paper && h("p", { class: "title", title: paper.title }, paper.title),
      h("div", { class: "tools" },
        items && h("a", { href: "#/" }, icon("list"), "내 논문"),
        context && h("button", { class: "locate-open", title: "학습할 곳 찾기", "aria-haspopup": "dialog", onclick: context.locate },
          icon("pin"), h("span", {}, "학습할 곳 찾기")),
        context?.view === "study" && h("button", { class: "about-open", title: "논문 소개", "aria-haspopup": "dialog", onclick: context.about },
          icon("book"), h("span", {}, "논문 소개")),
        paper && !items && h("a", { class: "past-link", title: "지난 진단", href: `#/paper/${encodeURIComponent(paper.id)}/diagnoses` },
          icon("clock"), h("span", {}, "지난 진단")),
        paper && !items && h("a", { class: "items-link", title: "전체 항목", href: `#/paper/${encodeURIComponent(paper.id)}/items` },
          icon("list"), h("span", {}, "전체 항목")),
        settings && h("button", { title: "설정", "aria-label": "설정", "aria-haspopup": "dialog", onclick: settings }, icon("sliders")),
        paper
          ? h("button", { class: "help", title: "단축키 (?)", "aria-label": "단축키", onclick: () => guide.showModal() },
            icon("keyboard"))
          : h("button", { class: "help", title: "도움말 (?)", "aria-label": "도움말", onclick: () => libraryGuide.showModal() },
            icon("question")),
        theme)));
}
