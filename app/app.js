// Generic regulation-feed reader. Contains no FSA/Basel-specific logic —
// everything here is driven by the shape defined in pipeline/schema/rule-feed.schema.json.

const state = {
  feedId: null,
  feed: null,      // { feed_id, root }
  manifest: null,
  byId: new Map(),  // node id -> { node, parent, ancestors: [ids] }
  lang: "ja",       // "ja" | "en" — mutually exclusive, no side-by-side
  activeArticleId: null,
  backStack: [],    // [{feedId, articleId}] — populated when a ref click jumps to a different feed
                    // ({search: query} entries come from opening a search result)
  view: "article",  // "article" | "search" — what the reader pane is showing
  tocExpanded: new Set(),  // ids of TOC groups the user has opened (kept across re-renders)
  pendingHighlight: null,  // search terms to mark in the next article render
};

const els = {
  feedPicker: document.getElementById("feed-picker"),
  toc: document.getElementById("toc"),
  reader: document.getElementById("reader"),
  toggleClauses: document.getElementById("toggle-clauses"),
  popover: document.getElementById("ref-popover"),
  langButtons: document.querySelectorAll(".lang-btn"),
  legend: document.getElementById("legend"),
  backBtn: document.getElementById("back-btn"),
  stickyTop: document.querySelector(".sticky-top"),
  searchInput: document.getElementById("search-input"),
};

const CLAUSE_LEGEND = [
  ["conditional", "condition (場合/とき)", "条件（場合／とき）"],
  ["proviso", "proviso (ただし)", "ただし書き"],
  ["exception", "exception", "例外"],
  ["enumeration_item", "list item", "列挙項目"],
  ["parenthetical", "parenthetical", "かっこ書き"],
  ["definition", "defines a term", "用語の定義"],
  ["limitation", "limited to (に限る)", "限定（に限る）"],
];

const UI_STRINGS = {
  cues: { ja: "視覚キュー", en: "Cues" },
  textSmaller: { ja: "文字を小さく", en: "Smaller text" },
  textLarger: { ja: "文字を大きく", en: "Larger text" },
  toggleDark: { ja: "ダークモード切替", en: "Toggle dark mode" },
  selectFeed: { ja: "規則を選択", en: "Select regulation" },
  notice: {
    ja: "非公式・AI支援による翻訳の草稿です。法的助言ではなく、金融庁が承認したものでもありません。日本語の原文が優先します。必ず公式の資料でご確認ください。",
    en: "Unofficial, AI-assisted draft translation — not legal advice, and not endorsed by the Financial Services Agency. The Japanese text is authoritative; please verify against the official source.",
  },
  noticeClose: { ja: "閉じる", en: "Dismiss" },
  searchPlaceholder: { ja: "すべての規則を検索（ / ）", en: "Search all regulations ( / )" },
  searchAll: { ja: "すべて", en: "All" },
  searchLoading: { ja: "検索の準備中…", en: "Preparing search…" },
  searchKeysHint: { ja: "↑↓ で移動、Enter で開く、Esc で戻る", en: "↑↓ to move, Enter to open, Esc to go back" },
  recentTitle: { ja: "最近の検索", en: "Recent searches" },
  recentClear: { ja: "履歴を消去", en: "Clear" },
  searchTitle: { ja: "検索結果", en: "Search results" },
  searchNone: { ja: "一致する箇所はありません。", en: "No matches." },
  searchHint: { ja: "複数の語をスペースで区切ると、すべてを含む項を探します。日本語・英語の両方を検索します。", en: "Separate words with spaces to find paragraphs containing all of them. Both the Japanese and the English text are searched." },
  searchCount: { ja: (n, a) => `${n}件（${a}条）`, en: (n, a) => `${n} match${n === 1 ? "" : "es"} in ${a} article${a === 1 ? "" : "s"}` },
  searchMoreInArticle: { ja: (k) => `この条にさらに${k}件`, en: (k) => `${k} more in this article` },
  searchTruncated: { ja: (k) => `最初の${k}条のみ表示しています。語を追加して絞り込んでください。`, en: (k) => `Showing the first ${k} articles only — add words to narrow the search.` },
  searchHeading: { ja: "見出し", en: "Heading" },
  backToResults: { ja: "← 検索結果に戻る", en: "← Back to search results" },
  expandAll: { ja: "すべて開く", en: "Expand all" },
  collapseAll: { ja: "すべて閉じる", en: "Collapse all" },
  notYetProcessed: {
    ja: "この条文はまだパイプラインで処理されていません（目次には表示されますが、内容は未投入です）。",
    en: "This article hasn't been through the content pipeline yet — it's in the table of contents for navigation, but has no populated text.",
  },
};

// Deterministic kanji-numeral -> Arabic conversion, for displaying article/chapter numbers
// in English without needing a translated copy of every number (e.g. '第十一条の二' -> 'Article 11-2').
const KANJI_DIGITS = { "〇": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
function kanjiToInt(s) {
  if (!s) return 0;
  if (s.includes("百")) {
    const [h, rest] = s.split("百");
    return (h ? (KANJI_DIGITS[h] ?? 1) : 1) * 100 + kanjiToInt(rest);
  }
  if (s.includes("十")) {
    const [tensPart, onesPart] = s.split("十");
    const tens = tensPart ? (KANJI_DIGITS[tensPart] ?? 1) : 1;
    const ones = onesPart ? (KANJI_DIGITS[onesPart] ?? 0) : 0;
    return tens * 10 + ones;
  }
  return KANJI_DIGITS[s] ?? 0;
}
const UNIT_EN = { "条": "Article", "編": "Part", "章": "Chapter", "節": "Section", "款": "Subsection", "目": "Division" };
function formatNumberEn(jpNumber, unit) {
  if (!jpNumber) return "";
  // 別表第一 -> Appended Table 1
  const appx = jpNumber.match(/^別表第([一二三四五六七八九十]+)/);
  if (appx) return `Appended Table ${kanjiToInt(appx[1])}`;
  // 第四十三条の三の二 -> Article 43-3-2 (any number of の-suffixes)
  const m = jpNumber.match(new RegExp(`^第([一二三四五六七八九十百]+)${unit}((?:の[一二三四五六七八九十]+)*)`));
  if (m) {
    const subs = (m[2].match(/[一二三四五六七八九十]+/g) || []).map(kanjiToInt);
    return `${UNIT_EN[unit]} ${[kanjiToInt(m[1]), ...subs].join("-")}`;
  }
  // Bare paragraph numbers like "２", "３" — full-width digits, or already numeric.
  const halfWidth = jpNumber.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  return halfWidth;
}
function displayNumber(node) {
  if (!node.number) return "";
  if (state.lang !== "en") return node.number;
  if (node.type === "part") return formatNumberEn(node.number, "編");
  if (node.type === "chapter") return formatNumberEn(node.number, "章");
  if (node.type === "article") return formatNumberEn(node.number, "条");
  if (node.type === "section") return formatNumberEn(node.number, "節");
  if (node.type === "subsection") return formatNumberEn(node.number, "款");
  if (node.type === "division") return formatNumberEn(node.number, "目");
  return formatNumberEn(node.number, "");
}
function displayHeading(node) {
  return state.lang === "en" ? (node.heading_en || node.heading) : node.heading;
}

// Two data sources, same shapes:
// - served mode (app/ under an HTTP server): fetch feeds/*.json directly.
// - static-site mode (site/, built by pipeline/build_site.py, opened via file://): browsers
//   block fetch() on file:// URLs, so the build wraps each JSON file in a tiny .js file that
//   registers it on window.REG_DATA, and we load those with <script> tags instead (script
//   tags are allowed from file://). index.html sets window.REG_STATIC_SITE to opt in.
const STATIC_SITE = Boolean(window.REG_STATIC_SITE);
window.REG_DATA = window.REG_DATA || {};
function loadScriptData(key, src) {
  if (window.REG_DATA[key]) return Promise.resolve(window.REG_DATA[key]);
  return new Promise((resolve, reject) => {
    const tag = document.createElement("script");
    tag.src = src;
    tag.onload = () => window.REG_DATA[key] ? resolve(window.REG_DATA[key]) : reject(new Error(`${src} did not register ${key}`));
    tag.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(tag);
  });
}
function loadFeedIndex() {
  return STATIC_SITE ? loadScriptData("index", "data/index.js") : loadJSON("../feeds/index.json");
}
async function loadFeedData(feedId) {
  if (STATIC_SITE) {
    const bundle = await loadScriptData(`feed:${feedId}`, `data/${feedId}.js`);
    return [bundle.manifest, bundle.feed, bundle.formulas || null, bundle.notation || null, bundle.tables || null, bundle.images || null];
  }
  const base = `../feeds/${feedId}`;
  const optional = (path) => loadJSON(path).catch(() => null); // most feeds have no formulas
  return Promise.all([
    loadJSON(`${base}/manifest.json`), loadJSON(`${base}/feed.json`),
    optional(`${base}/formulas.json`), optional(`${base}/notation.json`), optional(`${base}/tables.json`),
    optional(`${base}/images.json`).then((im) => im && { ...im, base: `${base}/` }),
  ]);
}

async function loadJSON(path) {
  // no-store: feed.json gets updated by pipeline/batch scripts between page loads, and
  // browsers otherwise cache these fetches aggressively (observed surviving even a hard
  // reload), which silently shows stale content after a re-ingest.
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to load ${path}: ${res.status}`);
  return res.json();
}

function indexTree(node, parent, ancestors) {
  state.byId.set(node.id, { node, parent, ancestors });
  for (const child of node.children || []) {
    indexTree(child, node, [...ancestors, node.id]);
  }
}

function findAncestorOfType(nodeId, type) {
  let entry = state.byId.get(nodeId);
  while (entry) {
    if (entry.node.type === type) return entry.node;
    entry = entry.parent ? state.byId.get(entry.parent.id) : null;
  }
  return null;
}

async function loadFeedList() {
  const list = await loadFeedIndex();
  els.feedPicker.innerHTML = "";
  // Grouped by kind (the index lists the main notification first, then statutes, then notices).
  const groups = {};
  for (const f of list.feeds) {
    const opt = document.createElement("option");
    opt.value = f.feed_id;
    opt.dataset.titleJa = f.title_ja || "";
    opt.dataset.titleEn = f.title_en || "";
    const cat = f.category || "notification";
    if (!groups[cat]) {
      groups[cat] = document.createElement("optgroup");
      groups[cat].dataset.category = cat;
      els.feedPicker.appendChild(groups[cat]);
    }
    groups[cat].appendChild(opt);
  }
  labelFeedOptions();
  return list.feeds[0]?.feed_id;
}

// The static site's index carries manifest titles; served mode's feeds/index.json doesn't,
// so fall back to the bare feed_id there.
function feedLabel(feedId) {
  for (const opt of els.feedPicker.options) if (opt.value === feedId) return opt.textContent;
  return feedId;
}

const FEED_CATEGORY_LABEL = {
  notification: { ja: "この告示", en: "This notification" },
  statute: { ja: "法令（e-Gov・日本語のみ）", en: "Statutes and regulations (e-Gov, Japanese only)" },
  notice: { ja: "金融庁告示（日本語のみ）", en: "FSA notices (Japanese only)" },
};
function labelFeedOptions() {
  for (const g of els.feedPicker.querySelectorAll("optgroup")) {
    g.label = FEED_CATEGORY_LABEL[g.dataset.category]?.[state.lang] || g.dataset.category;
  }
  for (const opt of els.feedPicker.options) {
    const title = state.lang === "en" ? (opt.dataset.titleEn || opt.dataset.titleJa) : (opt.dataset.titleJa || opt.dataset.titleEn);
    opt.textContent = title || opt.value;
  }
}

async function loadFeed(feedId) {
  const [manifest, feed, formulas, notation, tables, images] = await loadFeedData(feedId);
  state.images = images;
  state.formulas = formulas;
  state.tables = tables;
  state.notation = notation;
  state.feedId = feedId;
  state.manifest = manifest;
  state.feed = feed;
  state.byId.clear();
  indexTree(feed.root, null, []);
  state.tocExpanded.clear();
  els.feedPicker.value = feedId;
  updateDocumentTitle();
  renderTOC();
  const firstArticle = findFirstOfType(feed.root, "article");
  if (firstArticle) renderArticleView(firstArticle.id);
}

function updateDocumentTitle() {
  const m = state.manifest;
  if (!m) return;
  document.title = state.lang === "en" ? (m.title_en || m.short_title_ja || m.title_ja) : (m.short_title_ja || m.title_ja || m.title_en);
}

function findFirstOfType(node, type) {
  if (node.type === type) return node;
  for (const c of node.children || []) {
    const found = findFirstOfType(c, type);
    if (found) return found;
  }
  return null;
}

// ---------- TOC ----------

// Grouping levels above articles (第二章 / 第一節 / 第一款 / 第一目). Chapter 2 has none
// below the chapter; Chapter 3 uses all three.
const STRUCTURAL_TYPES = ["part", "chapter", "section", "subsection", "division"];

// A collapsible tree: chapters/節/款/目 open and close (closed by default, except the path
// to the article being read, which opens itself); articles navigate. What the user opened
// is kept in state.tocExpanded so a re-render (e.g. a language switch) doesn't reset it.
function renderTOC() {
  els.toc.innerHTML = "";
  const tools = el("div", "toc-tools");
  const expand = el("button", "toc-tool", UI_STRINGS.expandAll[state.lang]);
  const collapse = el("button", "toc-tool", UI_STRINGS.collapseAll[state.lang]);
  expand.type = collapse.type = "button";
  expand.addEventListener("click", () => els.toc.querySelectorAll("li.toc-group").forEach((li) => setTocExpanded(li, true)));
  collapse.addEventListener("click", () => {
    els.toc.querySelectorAll("li.toc-group").forEach((li) => setTocExpanded(li, false));
    if (state.view === "article" && state.activeArticleId) setActiveTOC(state.activeArticleId);  // keep the current article visible
  });
  tools.append(expand, collapse);
  els.toc.appendChild(tools);

  const root = document.createElement("ul");
  root.className = "toc-tree";
  for (const chapter of state.feed.root.children || []) {
    root.appendChild(renderTOCNode(chapter));
  }
  els.toc.appendChild(root);
}

function countArticles(node) {
  if (node.type === "article") return 1;
  return (node.children || []).reduce((n, c) => n + countArticles(c), 0);
}

function tocLabel(node) {
  const label = el("span", "node-label");
  label.dataset.id = node.id;
  const num = displayNumber(node);
  const head = displayHeading(node);
  if (num) appendRich(label.appendChild(el("span", "toc-num")), num);
  if (head) appendRich(label.appendChild(el("span", "toc-head")), head);
  if (!num && !head) label.textContent = node.id;
  return label;
}

function renderTOCNode(node) {
  const li = document.createElement("li");
  li.className = `type-${node.type}`;
  li.dataset.tocId = node.id;
  const isGroup = STRUCTURAL_TYPES.includes(node.type);
  const row = el("div", "toc-row");
  const label = tocLabel(node);

  if (!isGroup) {
    label.tabIndex = 0;
    label.setAttribute("role", "link");
    label.addEventListener("click", () => renderArticleView(node.id));
    label.addEventListener("keydown", (e) => { if (e.key === "Enter") renderArticleView(node.id); });
    row.appendChild(label);
    li.appendChild(row);
    return li;
  }

  li.classList.add("toc-group");
  const toggle = el("button", "toc-toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-label", displayHeading(node) || displayNumber(node) || node.id);
  const count = el("span", "toc-count", String(countArticles(node)));
  row.append(toggle, label, count);
  const flip = () => setTocExpanded(li, li.classList.contains("collapsed"));
  toggle.addEventListener("click", flip);
  label.addEventListener("click", flip);
  li.appendChild(row);

  const childTypes = [...STRUCTURAL_TYPES, "article"];
  const childList = document.createElement("ul");
  for (const c of node.children || []) {
    if (childTypes.includes(c.type)) childList.appendChild(renderTOCNode(c));
  }
  if (childList.children.length) li.appendChild(childList);
  setTocExpanded(li, state.tocExpanded.has(node.id));
  return li;
}

function setTocExpanded(li, open) {
  li.classList.toggle("collapsed", !open);
  li.querySelector(":scope > .toc-row > .toc-toggle")?.setAttribute("aria-expanded", String(open));
  if (open) state.tocExpanded.add(li.dataset.tocId);
  else state.tocExpanded.delete(li.dataset.tocId);
}

function renderLegend() {
  els.legend.innerHTML = CLAUSE_LEGEND.map(([type, labelEn, labelJa]) =>
    `<span><span class="swatch clause-${type}" style="background:var(--clause-${type.replace('enumeration_item','enum')}, var(--text-muted))"></span>${state.lang === "ja" ? labelJa : labelEn}</span>`
  ).join("");
}

function updateBackButton() {
  const btn = els.backBtn;
  if (state.backStack.length === 0) {
    btn.hidden = true;
    btn.onclick = null;
  } else {
    const prev = state.backStack[state.backStack.length - 1];
    const sameFeed = prev.feedId === state.feedId;
    btn.textContent = prev.search != null ? UI_STRINGS.backToResults[state.lang] : sameFeed
      ? (state.lang === "ja" ? "← 前の場所に戻る" : "← Back to where you were")
      : (state.lang === "ja" ? `← ${feedLabel(prev.feedId)} に戻る` : `← Back to ${feedLabel(prev.feedId)}`);
    btn.hidden = false;
    btn.onclick = goBack;
  }
  syncTopbarHeight();
}

// The sticky topbar's height varies (back button/legend show or hide, narrow viewports
// wrap the context bar to two lines), so the TOC/layout sizing below it tracks the real
// rendered height via a CSS var instead of a guessed constant.
function syncTopbarHeight() {
  if (!els.stickyTop) return;
  document.documentElement.style.setProperty("--topbar-height", `${els.stickyTop.offsetHeight}px`);
}
window.addEventListener("resize", syncTopbarHeight);

// Captured right before a ref-click navigates elsewhere, so `goBack` can restore the exact
// scroll position the user was at — a node-block is a whole paragraph (sometimes dozens of
// clauses long), so snapping to its top on the way back would still lose the exact line.
function getCurrentScrollY() {
  return window.scrollY;
}

function setActiveTOC(nodeId) {
  els.toc.querySelectorAll(".node-label.active").forEach((e) => e.classList.remove("active"));
  if (!nodeId) return;
  const label = els.toc.querySelector(`.node-label[data-id="${cssEscape(nodeId)}"]`);
  if (!label) return;
  label.classList.add("active");
  // Open the groups above it, then bring it into view inside the TOC pane only (never
  // scroll the page itself from here).
  for (let li = label.closest("li")?.parentElement?.closest("li"); li; li = li.parentElement?.closest("li")) {
    if (li.classList.contains("toc-group")) setTocExpanded(li, true);
  }
  const pane = els.toc;
  if (pane.scrollHeight > pane.clientHeight) {
    const top = label.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
    if (top < pane.scrollTop + 40 || top > pane.scrollTop + pane.clientHeight - 60) pane.scrollTop = Math.max(0, top - pane.clientHeight / 3);
  }
}

function cssEscape(s) {
  return s.replace(/[^a-zA-Z0-9_\-]/g, (c) => `\\${c}`);
}

function escapeHtml(s) {
  const d = document.createElement("div");
  d.textContent = s;
  return d.innerHTML;
}

// ---------- Reader ----------

function renderArticleView(articleId, scrollToId) {
  const entry = state.byId.get(articleId);
  if (!entry) return;
  const article = entry.node;
  const chapter = findAncestorOfType(articleId, "chapter");
  state.activeArticleId = articleId;
  state.view = "article";

  setActiveTOC(articleId);
  els.reader.innerHTML = "";
  updateBackButton();

  const crumb = document.createElement("div");
  crumb.className = "breadcrumb";
  const groups = (entry.ancestors || []).map((id) => state.byId.get(id)?.node).filter((n) => n && STRUCTURAL_TYPES.includes(n.type));
  appendRich(crumb, [
    state.lang === "ja" ? (state.manifest?.short_title_ja || state.manifest?.title_ja || state.manifest?.title_en) : (state.manifest?.title_en || state.manifest?.title_ja),
    ...groups.map((g) => [displayNumber(g), displayHeading(g)].filter(Boolean).join(" ")),
  ].filter(Boolean).join(" / "));
  els.reader.appendChild(crumb);

  const h = document.createElement("h2");
  h.className = "node-heading";
  appendRich(h, [displayNumber(article), displayHeading(article)].filter(Boolean).join(" "));
  els.reader.appendChild(h);

  if (state.lang === "en" && state.manifest?.language_pair?.length === 1 && state.manifest.language_pair[0] === "ja") {
    els.reader.appendChild(el("div", "ja-only-note", "This document is available in Japanese only — it is shown as reference text for citations from the other regulations."));
  }
  const summary = state.lang === "ja" ? article.summary_ja : article.summary_en;
  if (summary) {
    const s = document.createElement("div");
    s.className = "summary-line";
    appendRich(s, summary);
    els.reader.appendChild(s);
  }

  const blocks = renderTextBearingDescendants(article);
  if (blocks.length === 0) {
    const note = document.createElement("div");
    note.className = "placeholder-note";
    note.textContent = UI_STRINGS.notYetProcessed[state.lang];
    els.reader.appendChild(note);
  } else {
    blocks.forEach((n) => els.reader.appendChild(n));
  }
  if (state.pendingHighlight) {
    highlightTerms(els.reader, state.pendingHighlight);
    state.pendingHighlight = null;
  }

  if (scrollToId && scrollToId !== articleId) {
    const block = els.reader.querySelector(`[data-node-id="${cssEscape(scrollToId)}"]`);
    // An item-level ref points at items inside the paragraph: go to those, not the whole block.
    const items = (state.pendingItems || [])
      .map((path) => block?.querySelector(`.enum-block[data-item-path="${path.join(".")}"]`))
      .filter(Boolean);
    state.pendingItems = null;
    const targets = items.length ? items : block ? [block] : [];
    if (targets.length) {
      targets[0].scrollIntoView({ behavior: "smooth", block: "center" });
      for (const t of targets) {
        t.classList.add("flash");
        setTimeout(() => t.classList.remove("flash"), 1400);
      }
    }
  } else if (!renderArticleView.firstDone) {
    // The very first render on page load stays at the top of the page, so the notice banner
    // above the reader is actually seen; every later navigation scrolls the reader into view.
    renderArticleView.firstDone = true;
  } else {
    els.reader.scrollIntoView({ behavior: "instant", block: "start" });
  }
}

function renderTextBearingDescendants(node) {
  const blocks = [];
  if (node.text_ja) blocks.push(renderNodeBlock(node));
  for (const child of node.children || []) blocks.push(...renderTextBearingDescendants(child));
  return blocks;
}

function renderNodeBlock(node) {
  const wrap = document.createElement("div");
  wrap.className = "node-block";
  wrap.dataset.nodeId = node.id;

  if (node.number) {
    const num = document.createElement("span");
    num.className = "para-number";
    num.textContent = node.number;
    wrap.appendChild(num);
  }

  const textEl = document.createElement("div");
  textEl.className = "ja-text";
  textEl.appendChild(renderClauses(node));
  wrap.appendChild(textEl);

  for (const f of (state.formulas?.formulas || []).filter((x) => x.node_id === node.id && !x.anchor)) {
    wrap.appendChild(renderFormulaBox(f));
  }

  return wrap;
}

// ---------- Formulas ----------
//
// feeds/<feed>/formulas.json holds each formula's STRUCTURE, written against variable ids
// (e.g. "CET1_ratio = CET1 / RWA >= 4.5%"), plus what each variable MEANS. How a variable
// is DISPLAYED comes only from notation.json, so a different notation standard is a
// swap of that one file. Grammar: numbers (4.5%, 12.5), variable ids, + - * /, ( ),
// max(...)/min(...), and = >= <= between terms. "/" is drawn as a stacked fraction.

function tokenizeFormula(src) {
  const re = /\s*(?:(\d+(?:\.\d+)?%?)|([A-Za-z_][A-Za-z0-9_]*)|(>=|<=|[-+*\/(),=^]))/y;
  const out = [];
  while (re.lastIndex < src.length) {
    const start = re.lastIndex;
    const m = re.exec(src);
    if (!m || re.lastIndex === start) {
      if (src.slice(start).trim()) throw new Error(`can't parse "${src.slice(start)}"`);
      break;
    }
    if (m[1]) out.push({ k: "num", v: m[1] });
    else if (m[2]) out.push({ k: "id", v: m[2] });
    else out.push({ k: "op", v: m[3] });
  }
  return out;
}

function parseFormula(src) {
  const toks = tokenizeFormula(src);
  let i = 0;
  const peek = () => toks[i];
  const take = (v) => (toks[i] && toks[i].v === v ? toks[i++] : null);
  const expect = (v) => { if (!take(v)) throw new Error(`expected "${v}" in ${src}`); };
  const primary = () => {
    const t = toks[i++];
    if (!t) throw new Error(`unexpected end of ${src}`);
    if (t.k === "num") return { t: "num", v: t.v };
    if (t.k === "id") {
      if (take("(")) {
        const args = [sum()];
        while (take(",")) args.push(sum());
        expect(")");
        return { t: "fn", name: t.v, args };
      }
      return { t: "var", id: t.v };
    }
    if (t.v === "(") { const x = sum(); expect(")"); return { t: "paren", x }; }
    if (t.v === "-") return { t: "neg", x: primary() };
    throw new Error(`unexpected "${t.v}" in ${src}`);
  };
  const power = () => {
    const base = primary();
    if (take("^")) return { t: "pow", base, exp: power() }; // right-associative
    return base;
  };
  const product = () => {
    let l = power();
    while (peek() && (peek().v === "*" || peek().v === "/")) l = { t: "bin", op: toks[i++].v, l, r: power() };
    return l;
  };
  const sum = () => {
    let l = product();
    while (peek() && (peek().v === "+" || peek().v === "-")) l = { t: "bin", op: toks[i++].v, l, r: product() };
    return l;
  };
  const parts = [sum()];
  const rels = [];
  while (peek() && ["=", ">=", "<="].includes(peek().v)) { rels.push(toks[i++].v); parts.push(sum()); }
  if (i < toks.length) throw new Error(`trailing "${toks[i].v}" in ${src}`);
  return { parts, rels };
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// "X_{sub}^{sup}" -> X with sub/superscript. Kept deliberately tiny: notation.json is the
// only input, and a notation standard needs little more than base + indices.
function renderSymbol(sym) {
  const frag = document.createDocumentFragment();
  const re = /([_^])\{([^}]*)\}/g;
  let pos = 0, m;
  while ((m = re.exec(sym))) {
    if (m.index > pos) frag.appendChild(document.createTextNode(sym.slice(pos, m.index)));
    frag.appendChild(el(m[1] === "_" ? "sub" : "sup", null, m[2]));
    pos = re.lastIndex;
  }
  if (pos < sym.length) frag.appendChild(document.createTextNode(sym.slice(pos)));
  return frag;
}

const unparen = (x) => (x.t === "paren" ? x.x : x);
const FN_DISPLAY = { Phi: "Φ" }; // standard normal CDF
const isSum = (x) => x.t === "bin" && (x.op === "+" || x.op === "-");

function renderExpr(x) {
  switch (x.t) {
    case "num": return el("span", "f-num", x.v);
    case "var": {
      const v = el("span", "fvar");
      v.tabIndex = 0;
      v.dataset.var = x.id;
      v.setAttribute("role", "button");
      v.appendChild(renderSymbol(state.notation?.symbols?.[x.id] || x.id));
      const meta = state.formulas?.variables?.[x.id];
      if (meta) v.setAttribute("aria-label", state.lang === "ja" ? meta.name_ja : meta.name_en);
      return v;
    }
    case "paren": {
      const s = el("span", "f-group");
      s.append(el("span", "f-paren", "("), renderExpr(x.x), el("span", "f-paren", ")"));
      return s;
    }
    case "neg": { const s = el("span", "f-group"); s.append("−", renderExpr(x.x)); return s; }
    case "pow": {
      const s = el("span", "f-group");
      s.appendChild(renderExpr(x.base));
      const sup = el("sup", "f-sup");
      sup.appendChild(renderExpr(unparen(x.exp)));
      s.appendChild(sup);
      return s;
    }
    case "fn": {
      if (x.name === "sqrt") {
        const s = el("span", "f-group f-sqrt");
        const rad = el("span", "f-radicand");
        rad.appendChild(renderExpr(unparen(x.args[0])));
        s.append(el("span", "f-radical", "√"), rad);
        return s;
      }
      if (x.name === "abs") {
        const s = el("span", "f-group");
        s.append(el("span", "f-paren", "|"), renderExpr(x.args[0]), el("span", "f-paren", "|"));
        return s;
      }
      if (x.name === "sum") {
        // sum(index, body) -> Σ with the index underneath; sum(index, upper, body) also
        // puts the upper bound above it.
        const s = el("span", "f-group");
        const sig = el("span", "f-sum-op");
        const under = el("span", "f-sum-index");
        under.appendChild(renderExpr(x.args[0]));
        if (x.args.length === 3) {
          const over = el("span", "f-sum-index");
          over.appendChild(renderExpr(x.args[1]));
          sig.appendChild(over);
        }
        sig.append(el("span", "f-sigma", "Σ"), under);
        s.append(sig, renderExpr(x.args[x.args.length - 1]));
        return s;
      }
      const s = el("span", "f-group");
      s.append(el("span", "f-fn", FN_DISPLAY[x.name] || x.name), el("span", "f-paren", "("));
      x.args.forEach((a, k) => { if (k) s.append(el("span", "f-comma", ", ")); s.appendChild(renderExpr(a)); });
      s.appendChild(el("span", "f-paren", ")"));
      return s;
    }
    case "bin": {
      if (x.op === "/") {
        const fr = el("span", "f-frac");
        const num = el("span", "f-num-part"); num.appendChild(renderExpr(unparen(x.l)));
        const den = el("span", "f-den-part"); den.appendChild(renderExpr(unparen(x.r)));
        fr.append(num, den);
        return fr;
      }
      if (x.op === "+" || x.op === "-") {
        // Flatten a left-nested chain (a + b − c ...) into one group of terms, so a long
        // sum can wrap between terms on a narrow screen (.f-sum is a wrapping flex row).
        const terms = [];
        let cur = x;
        while (cur.t === "bin" && (cur.op === "+" || cur.op === "-")) {
          terms.unshift([cur.op, cur.op === "-" && isSum(cur.r) ? { t: "paren", x: cur.r } : cur.r]);
          cur = cur.l;
        }
        const s = el("span", "f-group f-sum");
        s.appendChild(renderExpr(cur));
        for (const [op, term] of terms) {
          const piece = el("span", "f-term");
          piece.append(el("span", "f-op", op === "-" ? "−" : "+"), renderExpr(term));
          s.appendChild(piece);
        }
        return s;
      }
      const s = el("span", "f-group");
      const wrapSum = (y) => (x.op === "*" && isSum(y) ? { t: "paren", x: y } : y);
      s.appendChild(renderExpr(wrapSum(x.l)));
      s.appendChild(el("span", "f-op", x.op === "*" ? "×" : x.op === "-" ? "−" : "+"));
      const r = x.op === "-" && isSum(x.r) ? { t: "paren", x: x.r } : wrapSum(x.r);
      s.appendChild(renderExpr(r));
      return s;
    }
  }
  return document.createTextNode("?");
}

const FORMULA_SOURCE = {
  transcribed: { ja: "原文の数式（画像）から転記", en: "Transcribed from the source formula" },
  text_derived: { ja: "条文の文言から作成", en: "Written from the article text" },
  image_reconstructed: { ja: "⚠ 原文では画像の数式・未照合", en: "⚠ Image formula in source — not yet verified" },
};

function appendFormulaLine(into, line, used) {
  try {
    const { parts, rels } = parseFormula(line);
    parts.forEach((p, k) => {
      if (k) into.appendChild(el("span", "f-rel", { "=": "=", ">=": "≥", "<=": "≤" }[rels[k - 1]]));
      into.appendChild(renderExpr(p));
    });
    line.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (id) => { if (state.formulas?.variables?.[id]) used.add(id); return id; });
  } catch (err) {
    into.textContent = line;
    into.classList.add("formula-error");
  }
}

function renderFormulaBox(f, tag = "div") {
  // A span (display:block via CSS) when it sits inside clause text, so the surrounding
  // inline markup stays valid.
  const box = el(tag, `formula-box source-${f.source}`);
  const head = el("span", "formula-head");
  head.appendChild(el("span", "formula-label", state.lang === "ja" ? f.label_ja : f.label_en));
  const src = FORMULA_SOURCE[f.source];
  if (src) head.appendChild(el("span", "formula-source", src[state.lang]));
  box.appendChild(head);
  const used = new Set();
  for (const line of f.lines) {
    const row = el("span", "formula-line");
    appendFormulaLine(row, line, used);
    box.appendChild(row);
  }
  const note = state.lang === "ja" ? f.note_ja : f.note_en;
  if (note) box.appendChild(el("span", "formula-note", note));
  // Hover/tap explains a variable in place; this list is the same information for
  // reading straight through (and for touch screens, where there is no hover).
  if (used.size) {
    const det = el("details", "formula-vars");
    det.appendChild(el("summary", null, state.lang === "ja" ? `記号の説明（${used.size}）` : `Variables (${used.size})`));
    const dl = el("dl");
    for (const id of used) {
      const dt = el("dt");
      dt.appendChild(renderSymbol(state.notation?.symbols?.[id] || id));
      const meta = state.formulas.variables[id];
      dl.append(dt, el("dd", null, state.lang === "ja" ? meta.name_ja : meta.name_en));
    }
    det.appendChild(dl);
    box.appendChild(det);
  }
  return box;
}

// Variable explanation popover: hover (mouse) or tap/focus (touch, keyboard).
const varTip = el("div", "var-tip");
varTip.hidden = true;
varTip.setAttribute("role", "tooltip");
document.body.appendChild(varTip);
let varTipFor = null;
let varTipHideTimer = null;
let varTipShownAt = 0;

function showVarTip(target) {
  const id = target.dataset.var;
  const meta = state.formulas?.variables?.[id];
  if (!meta) return;
  clearTimeout(varTipHideTimer);
  if (varTipFor !== target || varTip.hidden) varTipShownAt = Date.now();
  varTipFor = target;
  varTip.innerHTML = "";
  const sym = el("div", "var-tip-sym");
  sym.appendChild(renderSymbol(state.notation?.symbols?.[id] || id));
  varTip.appendChild(sym);
  varTip.appendChild(el("div", "var-tip-name", state.lang === "ja" ? meta.name_ja : meta.name_en));
  const desc = state.lang === "ja" ? meta.desc_ja : meta.desc_en;
  if (desc) varTip.appendChild(el("div", "var-tip-desc", desc));
  if (meta.defined_at && state.byId.has(meta.defined_at)) {
    const where = state.byId.get(meta.defined_at).node;
    const art = findAncestorOfType(meta.defined_at, "article");
    const label = [art ? displayNumber(art) : "", where.type === "paragraph" && where.number ? (state.lang === "ja" ? `第${where.number}項` : `para. ${displayNumber(where)}`) : ""].filter(Boolean).join(state.lang === "ja" ? "" : ", ");
    const link = el("button", "var-tip-link", (state.lang === "ja" ? "定義: " : "Defined in: ") + label + " →");
    link.addEventListener("click", () => {
      hideVarTip(true);
      if (art && art.id !== state.activeArticleId) {
        state.backStack.push({ feedId: state.feedId, articleId: state.activeArticleId, scrollY: getCurrentScrollY() });
      }
      if (art) renderArticleView(art.id, meta.defined_at);
    });
    varTip.appendChild(link);
  }
  varTip.hidden = false;
  const r = target.getBoundingClientRect();
  const w = Math.min(320, window.innerWidth - 24);
  varTip.style.width = `${w}px`;
  varTip.style.left = `${Math.max(12, Math.min(r.left, window.innerWidth - w - 12))}px`;
  const below = r.bottom + 8;
  const h = varTip.offsetHeight;
  varTip.style.top = `${below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 8) : below}px`;
}

function hideVarTip(now) {
  clearTimeout(varTipHideTimer);
  const go = () => { varTip.hidden = true; varTipFor = null; };
  if (now) go(); else varTipHideTimer = setTimeout(go, 250);
}

document.addEventListener("mouseover", (e) => {
  const v = e.target.closest?.(".fvar");
  if (v) showVarTip(v);
  else if (e.target.closest?.(".var-tip")) clearTimeout(varTipHideTimer);
});
document.addEventListener("mouseout", (e) => {
  if (e.target.closest?.(".fvar") || e.target.closest?.(".var-tip")) hideVarTip(false);
});
document.addEventListener("focusin", (e) => { const v = e.target.closest?.(".fvar"); if (v) showVarTip(v); });
document.addEventListener("click", (e) => {
  const v = e.target.closest?.(".fvar");
  // A tap fires mouseover (which opens the tip) right before click, so a click within a
  // moment of opening is that same tap — don't let it toggle the tip shut again.
  if (v) {
    if (varTipFor === v && !varTip.hidden && Date.now() - varTipShownAt > 400) hideVarTip(true);
    else showVarTip(v);
    return;
  }
  if (!e.target.closest?.(".var-tip")) hideVarTip(true);
});
window.addEventListener("scroll", () => { if (!varTip.hidden) hideVarTip(true); }, { passive: true });

// Source docs nest enumerations up to three levels deep, each with its own marker style:
// 一/二/三... (level 1) -> イ/ロ/ハ... (level 2) -> (１)/(２)... (level 3). Items aren't
// separate nodes in this schema (see EXTRACTION_GUIDE.md), so the marker lives inline at
// the start of the clause's own text — detect it here purely for indent/emphasis styling.
//
// Level 2 needs care: a single katakana character is also how countless ordinary words
// start (リスク, ロット, ハイブリッド...), so "starts with a kana in the iroha set" alone
// is far too permissive — it would flag words like "リスク・アセットの額..." as a list
// marker. The real signal is SEQUENCE: a genuine イロハ marker is always the next unused
// character in traditional iroha order within its list, so we only accept a candidate
// that matches the expected next character, tracked per enumeration run in renderClauses.
const LEVEL1_RE = /^([一二三四五六七八九十百]+(?:の[一二三四五六七八九十]+)?)/;
const LEVEL2_RE = /^([イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセス])/;
const LEVEL3_RE = /^([\(（][0-9０-９]+[\)）])/;
const IROHA_ORDER = "イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセス";

// English translations mirror the same three levels: 一 -> (i), イ -> (a), (１) -> (1),
// optionally with a branch suffix like "(ii-2)" for 二の二. The letter level gets the same
// sequence check as イロハ, which also settles the (i)/(v)/(x) ambiguity: "(i)" is the
// ninth letter only when "(h)" came right before it, otherwise it's a roman numeral.
const EN_ROMAN_RE = /^(\([ivxl]+(?:-\d+)?\))/;
const EN_LETTER_RE = /^(\(([a-z])(?:-\d+)?\))/;
const LETTER_ORDER = "abcdefghijklmnopqrstuvwxyz";

// lastLevel1: the numeric value of the previous level-1 marker in this list. A marker with 百
// is accepted only when the list has already reached the 90s (第一条 has items 百–百十九),
// so text such as 「百パーセント」 at the start of a continuation clause isn't taken for one.
// pipeline/resolve_item_refs.py counts items with the same rules — keep them in step.
function detectItemMarker(text, irohaIndex, lastLevel1 = 0) {
  const mLetter = text.match(EN_LETTER_RE);
  if (mLetter && mLetter[2] === LETTER_ORDER[irohaIndex + 1]) {
    return { level: 2, marker: mLetter[1], rest: text.slice(mLetter[1].length), irohaPos: irohaIndex + 1 };
  }
  const mRoman = text.match(EN_ROMAN_RE);
  if (mRoman) return { level: 1, marker: mRoman[1], rest: text.slice(mRoman[1].length) };

  const m1 = text.match(LEVEL1_RE);
  if (m1 && !(m1[1].includes("百") && lastLevel1 < 90)) return { level: 1, marker: m1[1], rest: text.slice(m1[1].length) };

  const m2 = text.match(LEVEL2_RE);
  if (m2 && m2[1] === IROHA_ORDER[irohaIndex + 1]) {
    return { level: 2, marker: m2[1], rest: text.slice(m2[1].length), irohaPos: irohaIndex + 1 };
  }

  const m3 = text.match(LEVEL3_RE);
  if (m3) return { level: 3, marker: m3[1], rest: text.slice(m3[1].length) };

  return null;
}

// Each list item renders as ONE block (.enum-block) from its marker up to the next marker:
// an item's text is routinely broken into several clauses by asides ("(i) The amount..."
// + "(meaning ...)" + "."), and giving each enumeration_item clause its own block split a
// single item into several boxes with the aside — and stray punctuation — stranded between.
function renderClauses(node) {
  const frag = document.createDocumentFragment();
  // A Japanese-only reference text (no translation) shows its Japanese in the English view too.
  const jaOnly = state.lang === "en" && !node.text_en && !!node.text_ja;
  const clauseKey = state.lang === "ja" || jaOnly ? "clauses_ja" : "clauses_en";
  const fullText = state.lang === "ja" || jaOnly ? node.text_ja : node.text_en;
  const clauses = (node[clauseKey] && node[clauseKey].length)
    ? node[clauseKey]
    : [{ clause_type: "main", text: fullText }];
  let irohaIndex = -1; // resets per paragraph; also reset whenever a new level-1 item starts a fresh nested list
  let currentDepth = 1; // carried onto a marker-less continuation, so it indents with the item it continues
  let itemBlock = null; // the .enum-block that following clauses belong to, until the next marker
  const usedRefs = new Set(); // refs already linked in an earlier clause of this paragraph
  // Ordinal path of each item block — "k" for the k-th 号 (0-based), "k.j" for its j-th
  // イロハ sub-item — which item-level refs (`target_items`) point at.
  let l1 = -1, l2 = -1, lastLevel1 = 0;
  const openItemBlock = (depth, path) => {
    itemBlock = document.createElement("div");
    itemBlock.className = "enum-block";
    itemBlock.style.setProperty("--enum-depth", depth);
    if (path) itemBlock.dataset.itemPath = path;
    frag.appendChild(itemBlock);
  };
  for (const clause of clauses) {
    const span = document.createElement("span");
    span.className = `clause clause-${clause.clause_type}`;
    if (clause.in_parenthetical) span.classList.add("in-parenthetical");
    let bodyText = clause.text;
    if (clause.clause_type === "enumeration_item") {
      const detected = detectItemMarker(clause.text, irohaIndex, lastLevel1);
      if (detected) {
        currentDepth = detected.level;
        let path = null;
        if (detected.level === 1) {
          l1++; l2 = -1; path = String(l1);
          lastLevel1 = kanjiToInt(detected.marker.split("の")[0]) || lastLevel1 + 1;
        } else if (detected.level === 2 && l1 >= 0) {
          l2++; path = `${l1}.${l2}`;
        }
        openItemBlock(currentDepth, path);
        const markerEl = document.createElement("span");
        markerEl.className = "item-marker";
        markerEl.textContent = detected.marker;
        itemBlock.appendChild(markerEl);
        bodyText = detected.rest.replace(/^\s+/, "");
        if (detected.level === 1) irohaIndex = -1;
        else if (detected.level === 2) irohaIndex = detected.irohaPos;
      } else if (!itemBlock) {
        openItemBlock(currentDepth);
      }
    }
    // Cue offsets index clause.text; the marker (and its trailing space) was cut off the
    // front of bodyText, so shift them by however much was removed.
    const cut = clause.text.length - bodyText.length;
    span.appendChild(renderTextWithRefs(bodyText, node.refs || [], shiftCues(clause.cues, cut, bodyText.length), usedRefs, jaOnly ? "ja" : null));
    (itemBlock || frag).appendChild(span);
  }
  return frag;
}

// Text may carry three kinds of markup from extract_chapter_v2.py:
//   {{T:<id>}}  a table that sat here in the PDF            -> tables.json
//   {{F:<id>}}  an image formula (display or inline symbol) -> formulas.json `anchor`
//   X_{sub} / X^{sup}  sub/superscript characters (e.g. C_{collect}, AddOn^{(IR)})
const RICH_RE = /\{\{([TF]):([^}]+)\}\}|([_^])\{([^}]*)\}/g;
function appendRich(into, str) {
  const re = new RegExp(RICH_RE.source, "g");
  let pos = 0, m;
  while ((m = re.exec(str))) {
    if (m.index > pos) into.appendChild(document.createTextNode(str.slice(pos, m.index)));
    if (m[1] === "T") into.appendChild(renderTableToken(m[2]));
    else if (m[1] === "F") into.appendChild(renderFormulaToken(m[2]));
    else into.appendChild(el(m[3] === "_" ? "sub" : "sup", "text-script", m[4]));
    pos = re.lastIndex;
  }
  if (pos < str.length) into.appendChild(document.createTextNode(str.slice(pos)));
}

function renderTableToken(id) {
  const t = state.tables?.tables?.[id];
  if (!t) {
    const ph = el("span", "token-missing", state.lang === "ja" ? "［表：未整備］" : "[table not yet transcribed]");
    ph.title = id;
    return ph;
  }
  const wrap = el("span", "table-wrap");
  const table = el("table", "reg-table");
  const rows = (state.lang === "en" && t.rows_en) ? t.rows_en : t.rows_ja;
  const headerRows = t.header_rows ?? 1;
  const thead = el("thead"), tbody = el("tbody");
  rows.forEach((row, r) => {
    const tr = el("tr");
    for (const cell of row) {
      if (cell === null) continue; // covered by a neighbour's colspan/rowspan
      const spec = typeof cell === "object" ? cell : { text: cell };
      const td = el(r < headerRows ? "th" : "td");
      if (spec.colspan) td.colSpan = spec.colspan;
      if (spec.rowspan) td.rowSpan = spec.rowspan;
      appendRich(td, spec.text ?? "");
      tr.appendChild(td);
    }
    (r < headerRows ? thead : tbody).appendChild(tr);
  });
  if (thead.childNodes.length) table.appendChild(thead);
  table.appendChild(tbody);
  wrap.appendChild(table);
  const note = state.lang === "ja" ? t.note_ja : t.note_en;
  if (note) wrap.appendChild(el("span", "table-note", note));
  return wrap;
}

function renderFormulaToken(id) {
  const f = (state.formulas?.formulas || []).find((x) => x.anchor === id);
  const img = !f && state.images?.images?.[id];
  if (img) {
    // Reference texts (import_fsa_notice.py): the formula as printed, cropped from the PDF.
    const im = document.createElement("img");
    im.className = img.inline ? "formula-img inline" : "formula-img";
    im.src = (state.images.base || "") + img.src;
    im.alt = state.lang === "ja" ? "数式（原文の画像）" : "Formula (image from the source PDF)";
    im.loading = "lazy";
    if (img.width) im.style.width = `${(img.width * 1.25).toFixed(0)}px`;
    if (img.inline) return im;
    const box = el("span", "formula-img-box");
    box.appendChild(im);
    return box;
  }
  if (!f) {
    const ph = el("span", "token-missing", state.lang === "ja" ? "［数式：未転記］" : "[formula not yet transcribed]");
    ph.title = id;
    return ph;
  }
  if (f.display === "inline") {
    const span = el("span", "formula-inline");
    for (const line of f.lines) appendFormulaLine(span, line, new Set());
    return span;
  }
  return renderFormulaBox(f, "span");
}

function shiftCues(cues, cut, len) {
  if (!cues?.length) return [];
  return cues
    .map((c) => ({ type: c.type, start: Math.max(0, c.start - cut), end: Math.min(len, c.end - cut) }))
    .filter((c) => c.end > c.start);
}

// In-clause cues (pipeline/annotate_cues.py) are ranges that always nest — they're drawn
// only between points at the same paren depth — so they form a tree: each becomes a span
// wrapping its children, drawn as an underline whose offset grows with how many cues it
// contains, so nested cues stack as separate lines instead of overprinting one another.
function buildCueTree(cues) {
  const sorted = [...cues].sort((a, b) => a.start - b.start || b.end - a.end);
  const roots = [];
  const stack = [];
  for (const c of sorted) {
    const node = { ...c, children: [] };
    while (stack.length && stack[stack.length - 1].end <= c.start) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent && c.end <= parent.end) parent.children.push(node);
    else if (!parent) roots.push(node);
    else continue; // crossing range — never produced by the pipeline; skip rather than mis-nest
    stack.push(node);
  }
  const height = (n) => (n.h = n.children.length ? 1 + Math.max(...n.children.map(height)) : 0);
  roots.forEach(height);
  return roots;
}

// `used` (shared by all the clauses of one paragraph, which are rendered in order) makes refs
// pair with their occurrences in sequence: when several refs share an anchor ("that paragraph"
// three times, each pointing somewhere else) the first occurrence links the first ref, the next
// occurrence — in this clause or a later one — the next ref, and so on.
function renderTextWithRefs(text, refs, cues = [], used = new Set(), textLang = null) {
  const refKey = state.lang === "ja" || textLang === "ja" ? "raw_text" : "text_en";
  // longest anchors first (so a short one never claims part of a longer one); equal lengths
  // keep document order (Array.sort is stable)
  const applicable = refs
    .filter((r) => r[refKey] && !used.has(r) && text.includes(r[refKey]))
    .sort((a, b) => b[refKey].length - a[refKey].length);
  const matches = [];
  for (const ref of applicable) {
    const needle = ref[refKey];
    let idx = text.indexOf(needle);
    while (idx !== -1 && matches.some((m) => idx < m.end && idx + needle.length > m.start)) idx = text.indexOf(needle, idx + 1);
    if (idx !== -1) {
      matches.push({ start: idx, end: idx + needle.length, ref });
      used.add(ref);
    }
  }
  matches.sort((a, b) => a.start - b.start);

  // Plain text + ref links for [a, b). A ref that crosses a cue edge is drawn as two
  // linked pieces, one on each side.
  const renderPlain = (a, b, into) => {
    let pos = a;
    for (const m of matches) {
      const s = Math.max(m.start, a), e = Math.min(m.end, b);
      if (s >= e) continue;
      if (s > pos) appendRich(into, text.slice(pos, s));
      const link = document.createElement("span");
      link.className = `ref ref-${m.ref.scope}`;
      appendRich(link, text.slice(s, e));
      link.addEventListener("click", (ev) => onRefClick(ev, m.ref));
      into.appendChild(link);
      pos = e;
    }
    if (pos < b) appendRich(into, text.slice(pos, b));
  };
  const renderRange = (a, b, nodes, into) => {
    let pos = a;
    for (const n of nodes) {
      if (n.start > pos) renderPlain(pos, n.start, into);
      const el = document.createElement("span");
      el.className = `cue cue-${n.type}`;
      el.style.setProperty("--cue-h", Math.min(n.h, 3));
      el.title = cueLabel(n.type);
      renderRange(n.start, n.end, n.children, el);
      into.appendChild(el);
      pos = n.end;
    }
    if (pos < b) renderPlain(pos, b, into);
  };
  const frag = document.createDocumentFragment();
  renderRange(0, text.length, buildCueTree(cues), frag);
  return frag;
}

function cueLabel(type) {
  const row = CLAUSE_LEGEND.find(([t]) => t === type);
  return row ? (state.lang === "ja" ? row[2] : row[1]) : type;
}

async function onRefClick(e, ref) {
  e.stopPropagation();
  if (ref.resolution_status === "resolved" && ref.target_ids?.length) {
    const targetId = ref.target_ids[ref.target_ids.length - 1];
    if (!ref.target_feed || ref.target_feed === state.feedId) {
      const article = findAncestorOfType(targetId, "article");
      if (article) {
        if (article.id !== state.activeArticleId) {
          state.backStack.push({ feedId: state.feedId, articleId: state.activeArticleId, scrollY: getCurrentScrollY() });
        }
        state.pendingItems = ref.target_items || null;
        renderArticleView(article.id, targetId);
        return;
      }
    } else {
      state.backStack.push({ feedId: state.feedId, articleId: state.activeArticleId, scrollY: getCurrentScrollY() });
      await loadFeed(ref.target_feed);
      const article = findAncestorOfType(targetId, "article");
      if (article) {
        state.pendingItems = ref.target_items || null;
        renderArticleView(article.id, targetId);
      }
      return;
    }
  }
  showPopover(e, ref);
}

async function goBack() {
  const prev = state.backStack.pop();
  if (!prev) return;
  if (prev.search != null) {
    if (prev.feedId !== state.feedId) await loadFeed(prev.feedId);
    els.searchInput.value = prev.search;
    if (prev.scope) searchState.scope = prev.scope;
    await renderSearchResults(prev.search, { keepScroll: true, restoring: true });
    if (typeof prev.scrollY === "number") window.scrollTo(0, prev.scrollY);
    return;
  }
  if (prev.feedId !== state.feedId) {
    await loadFeed(prev.feedId);
  }
  if (prev.articleId) renderArticleView(prev.articleId);
  if (typeof prev.scrollY === "number") window.scrollTo(0, prev.scrollY);
}

function showPopover(e, ref) {
  const p = els.popover;
  const ja = state.lang === "ja";
  let sticky = false;  // rich content stays until a click elsewhere; short notes fade
  if (ref.scope === "external") {
    const name = ja ? (ref.external_name || ref.raw_text) : (ref.external_name_en || ref.external_name || ref.raw_text);
    const provision = ja ? ref.external_provision_ja : (ref.external_provision_en || ref.external_provision_ja);
    const summary = ja ? ref.external_item_summary_ja : ref.external_item_summary_en;
    let html = `<strong>${escapeHtml(name)}${provision ? " " + escapeHtml(provision) : ""}</strong>`;
    if (summary) {
      sticky = true;
      html += `<div class="pop-summary">${escapeHtml(summary)}</div>`;
      if (ref.external_excerpt_ja) {
        html += `<blockquote class="pop-excerpt" lang="ja">${escapeHtml(ref.external_excerpt_ja)}</blockquote>`;
      }
      if (ref.external_item_summary_confidence === "verified_from_source") {
        html += `<div class="pop-meta">${ja ? "✓ 原文を確認して作成した要約（AI作成・非公式）" : "✓ Summarised from the official text (AI-generated, unofficial)"}</div>`;
      } else if (ref.external_item_summary_confidence === "general_knowledge") {
        html += ja
          ? `<div class="confidence-flag">⚠ 一般知識に基づく未検証の要約です</div>`
          : `<div class="confidence-flag">⚠ Unverified — based on general knowledge, not the source text</div>`;
      }
      if (ref.external_source_url && /^https:\/\//.test(ref.external_source_url)) {
        html += `<a class="pop-source" href="${escapeHtml(ref.external_source_url)}" target="_blank" rel="noopener">${ja ? "出典（原文）を開く ↗" : "Open the official text ↗"}</a>`;
      }
    } else {
      html += ja
        ? `<br><span style="opacity:.7">この条項の要約はまだありません: "${escapeHtml(ref.raw_text)}"</span>`
        : `<br><span style="opacity:.7">No summary yet for this specific citation: "${escapeHtml(ref.raw_text)}"</span>`;
    }
    p.innerHTML = html;
  } else if (ref.resolution_status === "internal_unavailable") {
    p.textContent = ja
      ? `文書内の参照（未収録の範囲）: "${ref.raw_text}"`
      : `Internal reference to a part of this document not yet loaded: "${ref.raw_text}"`;
  } else {
    p.textContent = ja
      ? `未解決の参照: "${ref.raw_text}"`
      : `Unresolved reference: "${ref.raw_text}"`;
  }
  p.style.left = `${Math.max(8, Math.min(e.clientX + 8, window.innerWidth - Math.min(380, window.innerWidth - 16) - 8))}px`;
  p.style.top = `${e.clientY + 12}px`;
  p.hidden = false;
  // keep it on screen: flip above the click when it would run off the bottom
  const h = p.getBoundingClientRect().height;
  if (e.clientY + 12 + h > window.innerHeight - 8) p.style.top = `${Math.max(8, e.clientY - h - 12)}px`;
  clearTimeout(showPopover.timer);
  if (!sticky) showPopover.timer = setTimeout(() => { p.hidden = true; }, 4500);
}

document.addEventListener("click", (e) => {
  if (!els.popover.hidden && !e.target.closest(".ref") && !e.target.closest(".ref-popover")) {
    els.popover.hidden = true;
  }
});

// ---------- Controls ----------

els.toggleClauses.addEventListener("change", () => {
  document.body.classList.toggle("cues-off", !els.toggleClauses.checked);
});
document.getElementById("text-larger").addEventListener("click", () => adjustFontScale(0.1));
document.getElementById("text-smaller").addEventListener("click", () => adjustFontScale(-0.1));
function adjustFontScale(delta) {
  const cur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--font-scale")) || 1;
  const next = Math.min(1.6, Math.max(0.8, cur + delta));
  document.documentElement.style.setProperty("--font-scale", next);
}
document.getElementById("toggle-dark").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme");
  document.documentElement.setAttribute("data-theme", cur === "dark" ? "light" : "dark");
});
els.feedPicker.addEventListener("change", (e) => loadFeed(e.target.value));

// Source line (page footer): constants only, so innerHTML is safe here.
const SOURCE_LINE = {
  ja: '出典：金融庁「最終指定親会社及びその子法人等の保有する資産等に照らし当該最終指定親会社及びその子法人等の自己資本の充実の状況が適当であるかどうかを判断するための基準を定める件」（<a href="https://www.fsa.go.jp/" target="_blank" rel="noopener">金融庁</a>公表）。引用法令・告示は<a href="https://laws.e-gov.go.jp/" target="_blank" rel="noopener">e-Gov法令検索</a>等の公式公表物による。英訳・数式の転記・表・相互参照は本プロジェクトによる非公式の作業であり、誤りを含み得ます。',
  en: 'Source: the Financial Services Agency\'s public notice establishing standards for determining whether the capital adequacy of an Ultimate Designated Parent Company and its subsidiaries is appropriate (<a href="https://www.fsa.go.jp/" target="_blank" rel="noopener">published by the FSA</a>); cited laws and notices from official publications such as <a href="https://laws.e-gov.go.jp/" target="_blank" rel="noopener">e-Gov Law Search</a>. The English translation, formula transcriptions, tables and cross-references are unofficial work of this project and may contain errors.',
};
// The notice banner: shown on first open, dismissible, and the dismissal is remembered
// (localStorage can be unavailable — private mode, some file:// setups — so every access is guarded).
const NOTICE_KEY = "reg-reader-notice-dismissed-v1";
function noticeDismissed() { try { return localStorage.getItem(NOTICE_KEY) === "1"; } catch (e) { return false; } }
document.getElementById("notice-close").addEventListener("click", () => {
  document.getElementById("notice").hidden = true;
  try { localStorage.setItem(NOTICE_KEY, "1"); } catch (e) { /* hidden for this visit only */ }
});
document.getElementById("notice").hidden = noticeDismissed();

function refreshStaticUI() {
  els.searchInput.placeholder = UI_STRINGS.searchPlaceholder[state.lang];
  els.searchInput.setAttribute("aria-label", UI_STRINGS.searchPlaceholder[state.lang]);
  document.getElementById("notice-text").textContent = UI_STRINGS.notice[state.lang];
  document.getElementById("notice-close").setAttribute("aria-label", UI_STRINGS.noticeClose[state.lang]);
  document.getElementById("notice-close").title = UI_STRINGS.noticeClose[state.lang];
  document.getElementById("source-line").innerHTML = SOURCE_LINE[state.lang];
  document.getElementById("cues-label").textContent = UI_STRINGS.cues[state.lang];
  document.getElementById("text-smaller").title = UI_STRINGS.textSmaller[state.lang];
  document.getElementById("text-larger").title = UI_STRINGS.textLarger[state.lang];
  document.getElementById("toggle-dark").title = UI_STRINGS.toggleDark[state.lang];
  els.feedPicker.setAttribute("aria-label", UI_STRINGS.selectFeed[state.lang]);
  updateDocumentTitle();
  labelFeedOptions();
  renderLegend();
  updateBackButton();
}

els.langButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.classList.contains("active")) return;
    els.langButtons.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.lang = btn.dataset.lang;
    document.documentElement.lang = state.lang;
    refreshStaticUI();
    renderTOC();
    if (state.view === "search") renderSearchResults(searchState.query, { keepScroll: true });
    else if (state.activeArticleId) renderArticleView(state.activeArticleId);
  });
});

// ---------- Search ----------
// Client-side, across EVERY feed in the index (not just the open one): each paragraph's
// Japanese and English text, the tables' cells, and article headings. Matching is on
// NFKC-normalised, lower-cased text (full-width/half-width forms and upper/lower case match
// each other). Several words separated by spaces must all occur in the same paragraph, in
// the same language. Feeds are loaded and indexed once, on the first search.

const searchState = {
  feeds: null,       // Map feedId -> {feedId, manifest, items, byId}
  loading: null,     // Promise while the index is being built
  query: "", terms: [], timer: null,
  scope: "all",      // "all" | a feedId
  returnTo: null,    // {feedId, articleId} open before the search began
  run: 0,            // guards against out-of-order async renders
};

function searchClean(s) {
  return (s || "").replace(/\{\{T:[^}]+\}\}/g, " ").replace(/\{\{F:[^}]+\}\}/g, " ").replace(/[_^]\{([^}]*)\}/g, "$1");
}
function searchNorm(s) { return s.normalize("NFKC").toLowerCase(); }
// Normalised copy plus, for every normalised character, the offset of the original
// character it came from — used to put highlights back on the original text.
function normWithMap(s) {
  let n = "", i = 0;
  const map = [];
  for (const ch of s) {
    for (const c of searchNorm(ch)) { n += c; map.push(i); }
    i += ch.length;
  }
  map.push(i);
  return { n, map };
}
function splitTerms(q) {
  return q.split(/[\s　]+/).map(searchNorm).filter(Boolean);
}

function buildFeedIndex(feedId, manifest, feed, tables) {
  const tableText = {};
  const cellText = (rows) => (rows || []).flat().map((c) => (c == null ? "" : typeof c === "string" ? c : c.text || "")).join(" ");
  for (const t of Object.values(tables?.tables || {})) {
    const e = (tableText[t.node_id] ||= { ja: "", en: "" });
    e.ja += " " + cellText(t.rows_ja);
    e.en += " " + cellText(t.rows_en);
  }
  const items = [];
  const byId = new Map();  // node id -> {node, ancestors: [nodes]}
  const walk = (node, ancestors, articleId) => {
    byId.set(node.id, { node, ancestors });
    if (node.type === "article") {
      articleId = node.id;
      const ja = [node.number, node.heading].filter(Boolean).join(" ");
      const en = [formatNumberEn(node.number, "条"), node.heading_en].filter(Boolean).join(" ");
      items.push({ feedId, kind: "heading", articleId, nodeId: node.id, nja: searchNorm(ja), nen: searchNorm(en) });
    } else if (articleId && (node.text_ja || node.text_en)) {
      const t = tableText[node.id] || { ja: "", en: "" };
      // only the normalised text is kept; the original is re-read from the node for excerpts
      items.push({ feedId, kind: "text", articleId, nodeId: node.id,
        nja: searchNorm(searchClean(node.text_ja) + t.ja), nen: node.text_en ? searchNorm(searchClean(node.text_en) + t.en) : "" });
    }
    for (const c of node.children || []) walk(c, [...ancestors, node], articleId);
  };
  walk(feed.root, [], null);
  return { feedId, manifest, items, byId, tableText };
}

// The original (un-normalised) text of an index item, for excerpts.
function itemText(fi, item, lang) {
  const n = fi.byId.get(item.nodeId)?.node;
  if (!n) return "";
  if (item.kind === "heading") {
    return lang === "ja" ? [n.number, n.heading].filter(Boolean).join(" ") : [formatNumberEn(n.number, "条"), n.heading_en].filter(Boolean).join(" ");
  }
  const t = fi.tableText[n.id] || { ja: "", en: "" };
  return lang === "ja" ? searchClean(n.text_ja) + t.ja : searchClean(n.text_en) + t.en;
}

function ensureSearchIndex() {
  if (searchState.feeds) return Promise.resolve(searchState.feeds);
  if (!searchState.loading) {
    searchState.loading = (async () => {
      const ids = [...els.feedPicker.options].map((o) => o.value);
      let done = 0;
      const built = await Promise.all(ids.map(async (id) => {
        const [manifest, feed, , , tables] = await loadFeedData(id);
        const fi = buildFeedIndex(id, manifest, feed, tables);
        searchState.progress?.(++done, ids.length);
        return fi;
      }));
      const m = new Map(built.map((fi) => [fi.feedId, fi]));  // keeps the picker's order
      searchState.feeds = m;
      return m;
    })().catch((e) => { searchState.loading = null; throw e; });
  }
  return searchState.loading;
}

function feedTitle(fi) {
  const m = fi.manifest || {};
  return (state.lang === "en" ? (m.title_en || m.short_title_ja || m.title_ja) : (m.short_title_ja || m.title_ja || m.title_en)) || fi.feedId;
}

// Groups of hits per article, per feed, in the feed list's order; within a feed, articles
// whose heading matches come first, then document order.
function findMatches(terms) {
  const langs = state.lang === "ja" ? ["ja", "en"] : ["en", "ja"];
  const perFeed = [];
  for (const fi of searchState.feeds.values()) {
    const groups = new Map();
    for (const item of fi.items) {
      const lang = langs.find((l) => terms.every((t) => item["n" + l].includes(t)));
      if (!lang) continue;
      let g = groups.get(item.articleId);
      if (!g) groups.set(item.articleId, (g = { fi, articleId: item.articleId, heading: false, hits: [] }));
      if (item.kind === "heading") g.heading = true;
      g.hits.push({ item, lang });
    }
    const list = [...groups.values()].sort((a, b) => (b.heading ? 1 : 0) - (a.heading ? 1 : 0));
    // A heading-only match still counts once.
    const count = list.reduce((n, g) => n + Math.max(1, g.hits.filter((x) => x.item.kind === "text").length), 0);
    if (list.length) perFeed.push({ fi, groups: list, count });
  }
  return perFeed;
}

// A short excerpt around the first match, with every term marked.
function snippetNode(text, terms, radius = 36) {
  const { n, map } = normWithMap(text);
  let first = -1, firstLen = 0;
  for (const t of terms) {
    const p = n.indexOf(t);
    if (p !== -1 && (first === -1 || p < first)) { first = p; firstLen = t.length; }
  }
  const ws = Math.max(0, first - radius), we = Math.min(n.length, first + firstLen + radius * 2);
  const ranges = [];
  for (const t of terms) {
    for (let p = n.indexOf(t, ws); p !== -1 && p + t.length <= we; p = n.indexOf(t, p + 1)) ranges.push([p, p + t.length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const out = el("span", "search-snippet");
  if (ws > 0) out.append("…");
  let cur = ws;
  for (const [a, b] of ranges) {
    if (a < cur) continue;
    out.append(text.slice(map[cur], map[a]));
    out.appendChild(el("mark", "search-mark", text.slice(map[a], map[b])));
    cur = b;
  }
  out.append(text.slice(map[cur], map[we]));
  if (we < n.length) out.append("…");
  return out;
}

const SEARCH_MAX_ARTICLES = 150;
const SEARCH_HITS_PER_ARTICLE = 3;

async function renderSearchResults(query, opts = {}) {
  const terms = splitTerms(query);
  if (!terms.length) return;
  const run = ++searchState.run;
  // Where Esc / clearing the box goes back to: the article open before the search began
  // (not one opened from the results).
  if (state.view !== "search" && !opts.restoring) searchState.returnTo = { feedId: state.feedId, articleId: state.activeArticleId };
  searchState.query = query;
  searchState.terms = terms;
  state.view = "search";
  setActiveTOC(null);
  updateBackButton();

  if (!searchState.feeds) {
    els.reader.innerHTML = "";
    els.reader.appendChild(el("h2", "node-heading", UI_STRINGS.searchTitle[state.lang]));
    const note = el("p", "search-hint", UI_STRINGS.searchLoading[state.lang]);
    els.reader.appendChild(note);
    searchState.progress = (k, n) => { note.textContent = `${UI_STRINGS.searchLoading[state.lang]} ${k} / ${n}`; };
    await ensureSearchIndex();
    if (run !== searchState.run || state.view !== "search") return;  // superseded meanwhile
  }

  const perFeed = findMatches(terms);
  if (searchState.scope !== "all" && !perFeed.some((f) => f.fi.feedId === searchState.scope)) searchState.scope = "all";
  const shown = searchState.scope === "all" ? perFeed : perFeed.filter((f) => f.fi.feedId === searchState.scope);
  const total = perFeed.reduce((n, f) => n + f.count, 0);
  const totalArticles = perFeed.reduce((n, f) => n + f.groups.length, 0);

  els.reader.innerHTML = "";
  els.reader.appendChild(el("h2", "node-heading", UI_STRINGS.searchTitle[state.lang]));
  const summary = el("div", "search-summary");
  summary.appendChild(el("span", "search-query", query));
  summary.append(" — " + (total ? UI_STRINGS.searchCount[state.lang](total, totalArticles) : UI_STRINGS.searchNone[state.lang]));
  els.reader.appendChild(summary);
  if (!total) {
    els.reader.appendChild(el("p", "search-hint", UI_STRINGS.searchHint[state.lang]));
    return;
  }

  // Scope chips: all regulations, or one of those with hits.
  const chips = el("div", "search-scopes");
  chips.setAttribute("role", "tablist");
  const chip = (scope, label, count) => {
    const b = el("button", "search-scope" + (searchState.scope === scope ? " active" : ""));
    b.type = "button";
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(searchState.scope === scope));
    b.title = label;
    b.append(el("span", "search-scope-label", label), el("span", "search-scope-count", String(count)));
    b.addEventListener("click", () => { searchState.scope = scope; renderSearchResults(searchState.query, { keepScroll: true, restoring: true }); });
    return b;
  };
  chips.appendChild(chip("all", UI_STRINGS.searchAll[state.lang], total));
  // the regulations with most hits first; beyond 8, behind a "+N" chip
  const ranked = [...perFeed].sort((a, b) => b.count - a.count);
  const showAll = searchState.showAllChips || ranked.length <= 9;
  for (const f of showAll ? ranked : ranked.slice(0, 8)) chips.appendChild(chip(f.fi.feedId, feedTitle(f.fi), f.count));
  if (!showAll) {
    const more = el("button", "search-scope search-scope-more", `+${ranked.length - 8}`);
    more.type = "button";
    more.addEventListener("click", () => { searchState.showAllChips = true; renderSearchResults(searchState.query, { keepScroll: true, restoring: true }); });
    chips.appendChild(more);
  }
  els.reader.appendChild(chips);
  els.reader.appendChild(el("p", "search-keys", UI_STRINGS.searchKeysHint[state.lang]));

  let shownArticles = 0;
  for (const f of shown) {
    const head = el("h3", "search-feed");
    head.append(feedTitle(f.fi), el("span", "search-feed-count", UI_STRINGS.searchCount[state.lang](f.count, f.groups.length)));
    els.reader.appendChild(head);
    for (const g of f.groups) {
      if (shownArticles++ >= SEARCH_MAX_ARTICLES) break;
      els.reader.appendChild(renderSearchGroup(g, terms));
    }
  }
  if (shownArticles > SEARCH_MAX_ARTICLES) els.reader.appendChild(el("p", "search-hint", UI_STRINGS.searchTruncated[state.lang](SEARCH_MAX_ARTICLES)));
  // Bring the results into view when they start off-screen (above, or — on a phone, where the
  // contents menu sits above the reader — far below).
  const top = els.reader.getBoundingClientRect().top;
  if (!opts.keepScroll && (top < 0 || top > window.innerHeight * 0.6)) els.reader.scrollIntoView({ behavior: "instant", block: "start" });
}

function renderSearchGroup(g, terms) {
  const { fi } = g;
  const entry = fi.byId.get(g.articleId);
  const art = entry.node;
  const card = el("div", "search-group");
  const path = el("div", "search-path");
  appendRich(path, entry.ancestors.filter((n) => STRUCTURAL_TYPES.includes(n.type)).map((n) => [displayNumber(n), displayHeading(n)].filter(Boolean).join(" ")).join(" / "));
  const title = el("a", "search-title search-target");
  title.href = "#";
  const titleText = [displayNumber(art), displayHeading(art)].filter(Boolean).join(" ") || art.id;
  if (g.heading) title.appendChild(snippetNode(titleText, terms, 200));
  else appendRich(title, titleText);
  title.addEventListener("click", (e) => { e.preventDefault(); openSearchResult(fi.feedId, g.articleId, g.articleId); });
  card.append(path, title);

  const textHits = g.hits.filter((x) => x.item.kind === "text");
  for (const hit of textHits.slice(0, SEARCH_HITS_PER_ARTICLE)) {
    const row = el("a", "search-hit search-target");
    row.href = "#";
    const p = fi.byId.get(hit.item.nodeId)?.node;
    if (p?.type === "paragraph" && p.number) row.appendChild(el("span", "search-para", state.lang === "ja" ? `第${p.number}項` : `para. ${displayNumber(p)}`));
    row.appendChild(snippetNode(itemText(fi, hit.item, hit.lang), terms));
    if (hit.lang !== state.lang) row.appendChild(el("span", "search-lang", hit.lang === "ja" ? "日本語" : "English"));
    row.addEventListener("click", (e) => { e.preventDefault(); openSearchResult(fi.feedId, g.articleId, hit.item.nodeId); });
    card.appendChild(row);
  }
  if (textHits.length > SEARCH_HITS_PER_ARTICLE) {
    card.appendChild(el("div", "search-more", UI_STRINGS.searchMoreInArticle[state.lang](textHits.length - SEARCH_HITS_PER_ARTICLE)));
  }
  return card;
}

async function openSearchResult(feedId, articleId, nodeId) {
  rememberSearch(searchState.query);
  state.backStack.push({ search: searchState.query, scope: searchState.scope, feedId: state.feedId, scrollY: getCurrentScrollY() });
  if (feedId !== state.feedId) await loadFeed(feedId);
  state.pendingHighlight = searchState.terms;
  renderArticleView(articleId, nodeId === articleId ? undefined : nodeId);
  updateBackButton();
}

// Mark every occurrence of the terms in the rendered article (text inside one DOM text
// node; a match split across differently-styled spans isn't marked).
function highlightTerms(root, terms) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    if (!text.trim()) continue;
    const { n, map } = normWithMap(text);
    const ranges = [];
    for (const t of terms) for (let p = n.indexOf(t); p !== -1; p = n.indexOf(t, p + 1)) ranges.push([p, p + t.length]);
    if (!ranges.length) continue;
    ranges.sort((a, b) => a[0] - b[0]);
    const frag = document.createDocumentFragment();
    let cur = 0;
    for (const [a, b] of ranges) {
      if (a < cur) continue;
      frag.append(text.slice(map[cur], map[a]));
      frag.appendChild(el("mark", "search-mark", text.slice(map[a], map[b])));
      cur = b;
    }
    frag.append(text.slice(map[cur]));
    node.parentNode.replaceChild(frag, node);
  }
}

async function exitSearch() {
  if (state.view !== "search") return;
  searchState.run++;
  const back = searchState.returnTo;
  if (back?.feedId && back.feedId !== state.feedId) await loadFeed(back.feedId);
  const articleId = back?.articleId || state.activeArticleId;
  if (articleId && state.byId.has(articleId)) renderArticleView(articleId);
}

// ---- recent searches (per browser; storage can be unavailable, so every access is guarded)
const RECENT_KEY = "reg-reader-recent-searches-v1";
function recentSearches() { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); } catch (e) { return []; } }
function rememberSearch(q) {
  q = (q || "").trim();
  if (!q) return;
  const list = [q, ...recentSearches().filter((x) => x !== q)].slice(0, 8);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch (e) { /* not kept */ }
}
const recentBox = document.getElementById("search-recent");
function showRecent() {
  const list = recentSearches();
  if (els.searchInput.value.trim() || !list.length) { recentBox.hidden = true; return; }
  recentBox.innerHTML = "";
  const head = el("div", "search-recent-head");
  head.appendChild(el("span", null, UI_STRINGS.recentTitle[state.lang]));
  const clear = el("button", "search-recent-clear", UI_STRINGS.recentClear[state.lang]);
  clear.type = "button";
  clear.addEventListener("mousedown", (e) => {
    e.preventDefault();
    try { localStorage.removeItem(RECENT_KEY); } catch (err) { /* ignore */ }
    recentBox.hidden = true;
  });
  head.appendChild(clear);
  recentBox.appendChild(head);
  for (const q of list) {
    const b = el("button", "search-recent-item", q);
    b.type = "button";
    // mousedown, not click: it fires before the input's blur hides this box
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      els.searchInput.value = q;
      recentBox.hidden = true;
      onSearchInput(true);
    });
    recentBox.appendChild(b);
  }
  recentBox.hidden = false;
}

function onSearchInput(immediate) {
  clearTimeout(searchState.timer);
  const run = () => {
    const q = els.searchInput.value.trim();
    if (!q) { showRecent(); return exitSearch(); }
    recentBox.hidden = true;
    // A single ASCII letter matches nearly everything; one kanji is a meaningful query.
    if (/^[\x00-\x7f]+$/.test(q) && q.replace(/\s/g, "").length < 2) return;
    if (immediate) rememberSearch(q);
    renderSearchResults(q);
  };
  if (immediate) run();
  else searchState.timer = setTimeout(run, 250);
}

function searchTargets() { return [...els.reader.querySelectorAll(".search-target")]; }
els.searchInput.addEventListener("input", () => onSearchInput(false));
els.searchInput.addEventListener("focus", showRecent);
els.searchInput.addEventListener("blur", () => setTimeout(() => { recentBox.hidden = true; }, 100));
els.searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); onSearchInput(true); }
  else if (e.key === "Escape") { els.searchInput.value = ""; recentBox.hidden = true; exitSearch(); els.searchInput.blur(); }
  else if (e.key === "ArrowDown" && state.view === "search") {
    const first = searchTargets()[0];
    if (first) { e.preventDefault(); recentBox.hidden = true; first.focus(); }
  }
});
// Arrow keys move through the results; Esc goes back to the search box.
els.reader.addEventListener("keydown", (e) => {
  if (state.view !== "search" || !e.target.classList?.contains("search-target")) return;
  const list = searchTargets();
  const i = list.indexOf(e.target);
  if (e.key === "ArrowDown" && i < list.length - 1) { e.preventDefault(); list[i + 1].focus(); list[i + 1].scrollIntoView({ block: "nearest" }); }
  else if (e.key === "ArrowUp") { e.preventDefault(); if (i > 0) { list[i - 1].focus(); list[i - 1].scrollIntoView({ block: "nearest" }); } else els.searchInput.focus(); }
  else if (e.key === "Escape") { e.preventDefault(); els.searchInput.focus(); }
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
  e.preventDefault();
  els.searchInput.focus();
  els.searchInput.select();
});

// ---------- Boot ----------

refreshStaticUI();
loadFeedList().then((firstFeedId) => {
  if (firstFeedId) loadFeed(firstFeedId);
});
