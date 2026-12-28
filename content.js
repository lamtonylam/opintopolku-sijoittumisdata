/**
 * Sijoittumisdata Opintopolussa — content script.
 *
 * Runs on opintopolku.fi/konfo/* pages:
 * - toteutus / koulutus pages → inline section with matched stats
 * - haku pages → one native fact row inside each result card
 *
 * Signal extraction is DOM-based with layered fallbacks, because Konfo's
 * markup is generated and selectors may change. If extraction fails, the
 * script does nothing (never shows a wrong number).
 */
"use strict";

const DASHBOARD_URL = ""; // e.g. "https://example.fi" — dashboard links hidden when empty.
const PANEL_ID = "sijoittumisdata-panel";
const DEBUG = false;

function log(...args) {
  if (DEBUG) console.log("[sijoittumisdata]", ...args);
}

function detectLang(pathname) {
  const match = pathname.match(/^\/konfo\/(fi|sv|en)\//);
  return match ? match[1] : "fi";
}

function detectPageType(pathname) {
  if (/\/konfo\/(fi|sv|en)\/toteutus(\/|$)/.test(pathname)) return "toteutus";
  if (/\/konfo\/(fi|sv|en)\/koulutus(\/|$)/.test(pathname)) return "koulutus";
  if (/\/konfo\/(fi|sv|en)\/haku(\/|$)/.test(pathname)) return "haku";
  return "other";
}

const STRINGS = {
  fi: {
    title: "Sijoittumisdata",
    unemployment: "Työttömyysaste",
    income: "Mediaanitulo",
    residents: "Valmistuneita",
    national: "Koko maa",
    degree: "Tutkinto",
    approximate: "Todennäköinen vastaavuus — tarkista tutkinto.",
    noData: "Tälle tutkinnolle ei löytynyt sijoittumisdataa.",
    openComparison: "Avaa tutkintovertailu",
    source: "Lähde: Tilastokeskus",
    vintage: (g, i) => `Valmistuneet ${g}, tulot ${i}`,
  },
  sv: {
    title: "Sysselsättningsdata",
    unemployment: "Arbetslöshetsgrad",
    income: "Medianinkomst",
    residents: "Utexaminerade",
    national: "Hela landet",
    degree: "Examen",
    approximate: "Trolig matchning — kontrollera examen.",
    noData: "Ingen sysselsättningsdata hittades för denna examen.",
    openComparison: "Öppna jämförelsen",
    source: "Källa: Statistikcentralen",
    vintage: (g, i) => `Utexaminerade ${g}, inkomster ${i}`,
  },
  en: {
    title: "Graduate outcomes",
    unemployment: "Unemployment rate",
    income: "Median income",
    residents: "Graduates",
    national: "Whole country",
    degree: "Degree",
    approximate: "Probable match — please verify the degree.",
    noData: "No outcome data found for this programme.",
    openComparison: "Open comparison",
    source: "Source: Statistics Finland",
    vintage: (g, i) => `Graduates ${g}, income ${i}`,
  },
};

function stringsFor(lang) {
  return STRINGS[lang] || STRINGS.fi;
}

function localeFor(lang) {
  if (lang === "en") return "en-US";
  if (lang === "sv") return "sv-FI";
  return "fi-FI";
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function fmtPct(value, lang) {
  const num = toFiniteNumber(value);
  if (num === null) return "–";
  const fixed = num.toFixed(1);
  return `${lang === "en" ? fixed : fixed.replace(".", ",")} %`;
}

function fmtInt(value, lang) {
  const num = toFiniteNumber(value);
  if (num === null) return "–";
  return Math.round(num).toLocaleString(localeFor(lang));
}

function fmtEur(value, lang) {
  const formatted = fmtInt(value, lang);
  return formatted === "–" ? "–" : `${formatted} €`;
}

function oidIn(href) {
  if (!href) return "";
  const m = String(href).match(/1\.2\.246\.[0-9.]+/);
  return m ? m[0] : "";
}

// ---------------------------------------------------------------------------
// Signal extraction (layered fallbacks)
// ---------------------------------------------------------------------------

function firstText(selectors, root) {
  const scope = root || document;
  for (const selector of selectors) {
    const el = scope.querySelector(selector);
    if (el && el.textContent && el.textContent.trim()) {
      return el.textContent.trim();
    }
  }
  return "";
}

// Stable Konfo hooks (verified against the live DOM: MUI markup where the
// degree names sit behind aria-labelledby anchors, not in dl/table rows).
const LABELLED_IDS = ["tutkintonimikkeet", "koulutustyyppi", "koulutusala"];

function labelledValues() {
  const out = [];
  LABELLED_IDS.forEach((id) => {
    document.querySelectorAll(`[aria-labelledby="${id}"]`).forEach((el) => {
      const text = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (text && !out.includes(text)) out.push(text);
    });
  });
  return out;
}

function extractDetailPage(pageType) {
  // Title: h1 first, then og:title, then document.title.
  const h1 = firstText(["main h1", "h1"]);
  const ogTitle = document.querySelector('meta[property="og:title"]');
  const title = h1 || (ogTitle && ogTitle.getAttribute("content")) || document.title;

  // Provider: prefer the university-level oppilaitos link. Toteutus pages
  // often link both the university and the faculty (tiedekunta/faculty);
  // the faculty name is not in the dataset, so it must not shadow the
  // university. Koulutus pages list several toteutukset → national scope.
  let provider = "";
  if (pageType !== "koulutus") {
    const scope = document.querySelector("main") || document;
    const providerLinks = [...scope.querySelectorAll('a[href*="/oppilaitos/"]')]
      .map((a) => (a.textContent || "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const isFaculty = (name) => /tiedekunta|faculty|fakultet|institutionen/i.test(name);
    provider =
      providerLinks.find((name) => !isFaculty(name)) || providerLinks[0] || "";
  }

  // Koulutus link from a toteutus page (names the degree level); its oid
  // keys the AI-curated mapping, so toteutus pages resolve exactly.
  const koulutusLink = document.querySelector('a[href*="/koulutus/"]');
  const koulutusName =
    koulutusLink && koulutusLink.textContent.trim() ? koulutusLink.textContent.trim() : "";

  return {
    title: title.replace(/\s+/g, " ").trim(),
    provider,
    oid: oidIn(window.location.pathname),
    koulutusOid: oidIn(koulutusLink && koulutusLink.getAttribute("href")),
    extra: [...labelledValues(), koulutusName].filter(Boolean).join(" ").slice(0, 4000),
  };
}

function extractResultCards() {
  // Search-result cards: the whole .EntiteettiKortti-paperRoot is wrapped in
  // a single <a> to the koulutus/toteutus page (oid in its href).
  const cards = [];
  const seen = new Set();
  document.querySelectorAll("main .EntiteettiKortti-paperRoot").forEach((root) => {
    const anchor =
      root.closest('a[href*="/toteutus/"], a[href*="/koulutus/"]') ||
      root.querySelector('a[href*="/toteutus/"], a[href*="/koulutus/"]');
    const href = (anchor && anchor.getAttribute && anchor.getAttribute("href")) || "";
    const cleanPath = href.split(/[?#]/)[0].replace(/\/+$/, "");
    const oid = oidIn(href) || cleanPath.split("/").pop() || "";
    if (!oid || seen.has(oid)) return;
    seen.add(oid);
    const heading = root.querySelector("h2, h3");
    const title = ((heading && heading.textContent) || root.getAttribute("data-testid") || "")
      .replace(/\s+/g, " ")
      .trim();
    // Own injected rows are excluded so re-runs match on Konfo text only.
    const lines = [...root.querySelectorAll("p")]
      .filter((p) => !p.closest("[data-sijoittumis]"))
      .map((p) => (p.textContent || "").replace(/\s+/g, " ").trim())
      .filter((line) => line.length > 0);
    const provider =
      [...lines]
        .reverse()
        .find(
          (line) =>
            line.length < 80 && !/opintopist/i.test(line) && !/^\d/.test(line) && !/[%€]/.test(line),
        ) || "";
    if (title) cards.push({ oid, title, provider, text: lines.join(" ").slice(0, 1500), root });
  });
  return cards;
}

function stripCopiedAttrs(el) {
  el.removeAttribute("id");
  el.removeAttribute("data-testid");
  for (const attr of [...el.attributes]) {
    if (attr.name.startsWith("aria-")) el.removeAttribute(attr.name);
  }
}

function injectCardLine(item, result, meta, lang, cardKey) {
  const root = item.root;
  if (!root || !root.isConnected || !result) return; // no guess on cards without a confident match
  const t = stringsFor(lang);
  const value = result.school || result.degree;
  const text = `${t.unemployment} ${fmtPct(value.u, lang)} · ${t.income} ${fmtEur(value.m, lang)}`;
  const scope = result.school ? result.school.n : t.national;
  const tooltipParts = [
    result.degree.name,
    scope,
    t.vintage(meta.graduationYear, meta.incomeYear),
    t.source,
  ];
  if (result.method === "fuzzy") tooltipParts.push(t.approximate);
  const tooltip = tooltipParts.join(" · ");
  const box = root.querySelector(".EntiteettiKortti-iconTexts");
  const template = box && box.querySelector(":scope > div > p");
  const svg = iconSvg("stats");
  svg.style.cssText = "margin-right:8px;width:24px;height:24px;flex:none;fill:currentColor;";
  let row;
  let p;
  if (box && template) {
    // Clone the card's own fact-row markup so the line is native, not a box.
    row = template.parentElement.cloneNode(false);
    stripCopiedAttrs(row);
    p = template.cloneNode(false);
    stripCopiedAttrs(p);
    p.textContent = "";
    svg.setAttribute("class", "MuiSvgIcon-root MuiSvgIcon-fontSizeMedium");
  } else {
    // Fallback plain line when the card layout is unknown.
    row = buildEl("div", null);
    row.style.cssText =
      'margin-top:4px;font-family:"Open Sans",Arial,Roboto,sans-serif;font-size:16px;color:#1d1d1d;';
    p = buildEl("p", null);
    p.style.cssText = "margin:0;display:flex;align-items:center;";
  }
  p.append(svg, document.createTextNode(text));
  p.setAttribute("title", tooltip);
  row.append(p);
  row.setAttribute("data-sijoittumis", "true");
  row.setAttribute("data-sijoittumis-key", cardKey);
  (box || root).append(row);
}



// ---------------------------------------------------------------------------
// Inline section UI (Shadow DOM, isolated from Konfo styles)
//
// The panel is inserted straight into Konfo's content column, right before
// the "Koulutuksen perustiedot" section — no floating overlay. The anchor
// search avoids hashed MUI class names so it survives Konfo rebuilds.
// ---------------------------------------------------------------------------

const PERUSTIEDOT_HEADING_RE =
  /^(koulutuksen perustiedot|utbildningens grunduppgifter|grunduppgifter|basic information|general information)/i;

function promoteSection(el, main) {
  let section = el;
  if (!section || section === main) return null;
  while (
    section &&
    section.parentElement &&
    section.parentElement !== main &&
    section.parentElement.children.length < 3
  ) {
    section = section.parentElement;
  }
  return section && section.parentElement ? section : null;
}

function findPerustiedotSection() {
  const main = document.querySelector("main");
  if (!main) return null;
  for (const h of main.querySelectorAll("h2")) {
    if (PERUSTIEDOT_HEADING_RE.test((h.textContent || "").trim())) {
      const section = promoteSection(h.parentElement, main);
      if (section) return section;
    }
  }
  // Language-independent fallback: Konfo's perustiedot card contains
  // stable aria-labelledby anchors regardless of UI language (fi/sv/en).
  for (const id of LABELLED_IDS) {
    const anchor = main.querySelector(`#${id}, [aria-labelledby="${id}"]`);
    if (!anchor) continue;
    const paper = anchor.closest(".MuiPaper-root");
    const base =
      paper && paper.parentElement && paper.parentElement !== main
        ? paper.parentElement
        : paper || anchor.parentElement;
    const section = promoteSection(base, main);
    if (section) return section;
  }
  return null;
}

function findPaperStyle() {
  // Blend in: copy the neighbouring Konfo paper's background + radius
  // (papers are field-tinted on some pages, plain white on others).
  const fallback = { background: "#ffffff", radius: "4px" };
  try {
    const paper = findPerustiedotSection()?.querySelector(".MuiPaper-root");
    if (!paper) return fallback;
    const cs = getComputedStyle(paper);
    if (!cs.backgroundColor || cs.backgroundColor === "rgba(0, 0, 0, 0)") return fallback;
    return { background: cs.backgroundColor, radius: cs.borderRadius || "4px" };
  } catch {
    return fallback;
  }
}

function iconSvg(kind) {
  // Minimal 24px icons echoing Konfo's MUI icons (inherit the text color).
  // Built with DOM APIs only (no markup parsing).
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  if (kind === "income") {
    const circle = document.createElementNS(NS, "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "8.5");
    circle.setAttribute("fill", "none");
    circle.setAttribute("stroke", "currentColor");
    circle.setAttribute("stroke-width", "1.8");
    const euro = document.createElementNS(NS, "path");
    euro.setAttribute("d", "M15 8.8 A4.1 4.1 0 1 0 15 15.2 M7.6 10.7 H13.4 M7.6 13.3 H13.4");
    euro.setAttribute("fill", "none");
    euro.setAttribute("stroke", "currentColor");
    euro.setAttribute("stroke-width", "1.8");
    euro.setAttribute("stroke-linecap", "round");
    svg.append(circle, euro);
  } else {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute(
      "d",
      kind === "stats"
        ? "M5 20V10h3v10H5zm5.5 0V4h3v16h-3zM16 20v-7h3v7h-3z"
        : "M12 3 1 9l4 2.18v6L12 21l7-3.82v-6l2-1.09V17h2V9L12 3zm6.82 6L12 12.72 5.18 9 12 5.28 18.82 9zM17 15.99l-5 2.73-5-2.73v-3.72L12 15l5-2.73v3.72z",
    );
    svg.append(path);
  }
  return svg;
}

function statRow(icon, label, value, sub, { nowrap = false } = {}) {
  const row = buildEl("div", "prow");
  row.append(iconSvg(icon));
  const texts = buildEl("div", "pbody");
  texts.append(buildEl("p", "plabel", label));
  texts.append(buildEl("p", nowrap ? "pvalue pvalue--num" : "pvalue", value));
  if (sub) texts.append(buildEl("p", "psub", sub));
  row.append(texts);
  return row;
}

function findDetailSlot() {
  const main = document.querySelector("main");
  if (!main) return null;
  const section = findPerustiedotSection();
  if (section && section.parentElement) {
    return { parent: section.parentElement, before: section };
  }
  // Fallback: right after the h1 block.
  const h1 = main.querySelector("h1");
  if (h1) {
    let el = h1;
    for (let i = 0; i < 3; i++) {
      const parent = el.parentElement;
      if (!parent || parent === main) break;
      if (parent.children.length > 1) {
        return { parent, before: el.nextElementSibling };
      }
      el = parent;
    }
    if (el.parentElement) return { parent: el.parentElement, before: el.nextElementSibling };
  }
  return null;
}

function syncPaperStyle(host) {
  const card = host?.shadowRoot?.querySelector(".paper");
  if (!card) return;
  const tint = findPaperStyle();
  card.style.backgroundColor = tint.background;
  card.style.borderRadius = tint.radius;
}

function computeHostMargin(parent) {
  try {
    const cs = getComputedStyle(parent);
    const isFlexOrGrid = /flex|grid/.test(cs.display || "");
    const rowGap = parseFloat(cs.rowGap || "0");
    if (isFlexOrGrid && rowGap > 0) return "0";
  } catch {
    // ignore
  }
  return "24px 0";
}

function ensureHost(slot) {
  const target = slot || findDetailSlot();
  if (!target || !target.parent) return null;
  let host = document.getElementById(PANEL_ID);
  if (!host) {
    host = document.createElement("div");
    host.id = PANEL_ID;
  }
  host.style.display = "block";
  host.style.width = "100%";
  host.style.boxSizing = "border-box";
  host.style.margin = computeHostMargin(target.parent);
  host.style.gridColumn = "1 / -1";
  host.style.flexBasis = "100%";
  if (host.parentElement !== target.parent || host.nextElementSibling !== target.before) {
    target.parent.insertBefore(host, target.before);
  }
  syncPaperStyle(host);
  return host;
}

function buildEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function renderPanel({ lang, approximate, degree, school, meta, dashboardUrl, slot }) {
  const host = ensureHost(slot);
  if (!host) return false;
  const t = stringsFor(lang);
  host.replaceChildren();
  const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
  shadow.replaceChildren();

  const hasData = Boolean(degree);
  const national = degree
    ? { u: degree.u, m: degree.m, r: degree.r, g: degree.g }
    : null;
  const shown = school || national;

  const comparisonHref =
    dashboardUrl && degree
      ? `${dashboardUrl}#/vertailu/${encodeURIComponent(degree.id)}`
      : "";

  const style = document.createElement("style");
  style.textContent = [
    ":host { all: initial; display: block; }",
    "*, *::before, *::after { box-sizing: border-box; }",
    ".paper {",
    '  font-family: "Open Sans", Arial, Roboto, sans-serif;',
    "  line-height: 1.5;",
    "  -webkit-font-smoothing: antialiased;",
    "  color: #1d1d1d;",
    "  background: #fff; border-radius: 4px;",
    "  box-shadow: 0px 2px 1px -1px rgba(0,0,0,.2), 0px 1px 1px 0px rgba(0,0,0,.14), 0px 1px 3px 0px rgba(0,0,0,.12);",
    "  padding: 8px 24px 16px;",
    "}",
    ".prow { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: 16px; align-items: start; padding: 12px 0; }",
    ".pbody { min-width: 0; }",
    ".icon { width: 24px; height: 24px; color: #1d1d1d; fill: currentColor; margin-top: 2px; flex: none; }",
    ".plabel { margin: 0; font-size: 16px; font-weight: 600; color: #1d1d1d; }",
    ".pvalue { margin: 2px 0 0; font-size: 16px; color: #1d1d1d; font-variant-numeric: tabular-nums; overflow-wrap: break-word; }",
    ".pvalue--num { white-space: nowrap; }",
    ".psub { margin: 2px 0 0; font-size: 14px; color: #626262; overflow-wrap: break-word; }",
    ".note { margin: 12px 0 0; font-size: 14px; color: #626262; overflow-wrap: break-word; }",
    ".warn { color: #8a5a00; }",
    ".foot { margin: 12px 0 0; padding-top: 4px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; font-size: 12px; color: #626262; }",
    ".foot a { color: #3a7a10; text-decoration: none; }",
    ".foot a:hover { text-decoration: underline; }",
    "@media (max-width: 600px) {",
    "  .paper { padding: 8px 16px 12px; }",
    "  .prow { gap: 12px; }",
    "}",
  ].join("\n");
  shadow.append(style);

  const card = buildEl("div", "paper");
  card.setAttribute("role", "complementary");
  card.setAttribute("aria-label", t.title);

  const foot = buildEl("div", "foot");
  if (hasData) {
    const scopeName = school ? school.n : t.national;
    const scopeSub = `${scopeName} · ${fmtInt(shown.g, lang)} ${t.residents.toLocaleLowerCase()}`;
    card.append(
      statRow("degree", t.degree, degree.name, scopeSub),
      statRow("stats", t.unemployment, fmtPct(shown.u, lang), null, { nowrap: true }),
      statRow("income", t.income, fmtEur(shown.m, lang), null, { nowrap: true }),
    );
    if (approximate) card.append(buildEl("p", "note warn", t.approximate));
  } else {
    card.append(buildEl("p", "note", t.noData));
  }
  foot.append(
    buildEl("span", null, `${t.vintage(meta.graduationYear, meta.incomeYear)} · ${t.source}`),
  );
  if (comparisonHref && /^https:\/\//.test(dashboardUrl)) {
    const link = buildEl("a", null, t.openComparison);
    link.setAttribute("href", comparisonHref);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noreferrer");
    foot.append(link);
  }
  card.append(foot);
  shadow.append(card);
  // Paper tint follows the neighbouring Konfo card (field-tinted on some pages).
  syncPaperStyle(host);
  return true;
}



function isOwnMutation(records) {
  return (
    records.length > 0 &&
    records.every((rec) => {
      const nodes = [...rec.addedNodes, ...rec.removedNodes];
      return (
        nodes.length > 0 &&
        nodes.every(
          (n) =>
            n.nodeType === 1 &&
            (n.hasAttribute("data-sijoittumis") || n.id === PANEL_ID),
        )
      );
    })
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function init() {
  let enabled = true;
  try {
    const stored = await chrome.storage.local.get({ enabled: true });
    enabled = stored.enabled !== false;
  } catch {
    // storage unavailable — continue enabled.
  }

  let match = null;
  let meta = null;
  let loadPromise = null;

  const ensureReady = async () => {
    if (match) return true;
    if (!loadPromise) {
      loadPromise = (async () => {
        let data;
        try {
          const response = await fetch(chrome.runtime.getURL("data/degrees.json"));
          data = await response.json();
        } catch (error) {
          log("dataset load failed", error);
          return false;
        }

        // AI-curated oid -> degree mapping (offline). Optional: fuzzy matching
        // is the fallback when the file is missing or has no entry.
        let aiByOid = {};
        try {
          const aiResponse = await fetch(chrome.runtime.getURL("data/ai-mappings.json"));
          if (aiResponse.ok) aiByOid = (await aiResponse.json()).mappings || {};
        } catch (error) {
          log("AI mappings unavailable, fuzzy only", error);
        }

        const api = window.__sijoittumisMatcher;
        if (!api) {
          log("match.js not loaded");
          return false;
        }
        match = api.createMatcher(data.degrees, { byOid: aiByOid }).match;
        meta = data.meta;
        return true;
      })();
    }
    const ok = await loadPromise;
    if (!ok) loadPromise = null;
    return ok;
  };

  // SPA router: Konfo swaps toteutus/koulutus/haku content client-side
  // without reloading the content script, so routing is re-evaluated on
  // every URL change and content is watched persistently. A render that
  // fires while Konfo still shows the previous (or skeleton) content is
  // corrected as soon as the new signals arrive.
  let mode = null; // "detail" | "haku" | null
  let lastKey = "";
  let detailObserver = null;
  let hakuObserver = null;
  let detailDebounceTimer = 0;
  let hakuDebounceTimer = 0;
  let lastCardKeyByRoot = new WeakMap();

  const currentLang = () => detectLang(window.location.pathname);
  const isPlaceholderTitle = (title) =>
    !title || /^opintopolku$/i.test(title) || title.length < 4;

  const renderDetail = () => {
    if (!enabled || mode !== "detail" || !match) return false;
    const pageType = detectPageType(window.location.pathname);
    if (pageType !== "toteutus" && pageType !== "koulutus") return false;
    const slot = findDetailSlot();
    if (!slot) return false;
    const lang = currentLang();
    const signals = extractDetailPage(pageType);
    log("signals:", signals);
    if (isPlaceholderTitle(signals.title)) return false;
    const key = [
      lang,
      pageType,
      signals.oid,
      signals.koulutusOid,
      signals.title,
      signals.provider,
      signals.extra,
    ].join("||");
    if (key === lastKey && document.getElementById(PANEL_ID)?.isConnected) {
      // Same content and node still anchored (Konfo re-renders often);
      // re-anchor and sync paper tint in case surrounding DOM moved or hydrated.
      ensureHost(slot);
      return true;
    }
    lastKey = key;
    const result = match(signals);
    // Never mutate the shared dataset object (no `_fuzzy` flag on it):
    // the same degree recurs across SPA navigations and a stale flag
    // would warn on later exact matches. Pass match quality explicitly.
    const approximate = result?.method === "fuzzy";
    return renderPanel({
      lang,
      approximate,
      degree: result ? result.degree : null,
      school: result ? result.school : null,
      meta,
      dashboardUrl: DASHBOARD_URL,
      slot,
    });
  };

  const processHakuCards = () => {
    if (!enabled || mode !== "haku" || !match) return;
    const lang = currentLang();
    for (const item of extractResultCards()) {
      const cardKey = `${item.oid}||${lang}||${item.title}||${item.provider}`;
      const existing = item.root.querySelector("[data-sijoittumis]");
      if (existing && existing.getAttribute("data-sijoittumis-key") === cardKey) {
        continue;
      }
      if (!existing && lastCardKeyByRoot.get(item.root) === cardKey) {
        continue;
      }
      if (existing) existing.remove();
      const result = match({
        title: item.title,
        provider: item.provider,
        extra: item.text,
        oid: item.oid,
      });
      lastCardKeyByRoot.set(item.root, cardKey);
      injectCardLine(item, result, meta, lang, cardKey);
    }
  };

  const teardown = () => {
    clearTimeout(detailDebounceTimer);
    clearTimeout(hakuDebounceTimer);
    detailDebounceTimer = 0;
    hakuDebounceTimer = 0;
    if (detailObserver) detailObserver.disconnect();
    if (hakuObserver) hakuObserver.disconnect();
    detailObserver = null;
    hakuObserver = null;
    lastKey = "";
    lastCardKeyByRoot = new WeakMap();
    const host = document.getElementById(PANEL_ID);
    if (host) host.remove();
    document.querySelectorAll("[data-sijoittumis]").forEach((el) => el.remove());
  };

  const route = () => {
    if (!enabled || !match) return;
    const pageType = detectPageType(window.location.pathname);
    // Detail pages get the inline section; haku pages get one native fact
    // row per result card; anything else is left alone.
    const want =
      pageType === "toteutus" || pageType === "koulutus"
        ? "detail"
        : pageType === "haku"
          ? "haku"
          : null;
    log("route:", pageType, "->", want);
    if (want !== mode) {
      teardown();
      mode = want;
      if (mode === "detail") {
        renderDetail();
        // Persistent watch: Konfo hydrates late and may briefly keep
        // the previous page's DOM after navigation. Debounced;
        // renderDetail is a no-op when signals are unchanged.
        detailObserver = new MutationObserver((records) => {
          if (isOwnMutation(records)) return;
          clearTimeout(detailDebounceTimer);
          detailDebounceTimer = setTimeout(renderDetail, 200);
        });
        detailObserver.observe(document.documentElement, { childList: true, subtree: true });
      } else if (mode === "haku") {
        processHakuCards();
        hakuObserver = new MutationObserver((records) => {
          if (isOwnMutation(records)) return;
          clearTimeout(hakuDebounceTimer);
          hakuDebounceTimer = setTimeout(processHakuCards, 100);
        });
        if (document.body) {
          hakuObserver.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ["href"],
          });
        }
      }
    } else if (mode === "detail") {
      renderDetail();
    } else if (mode === "haku") {
      processHakuCards();
    }
  };

  try {
    chrome?.storage?.onChanged?.addListener?.(async (changes, areaName) => {
      if (areaName !== "local" || !changes.enabled) return;
      const nextEnabled = changes.enabled.newValue !== false;
      if (nextEnabled === enabled) return;
      enabled = nextEnabled;
      if (!enabled) {
        teardown();
        mode = null;
      } else if ((await ensureReady()) && enabled) {
        route();
      }
    });
  } catch {
    // storage change listener unavailable
  }

  let lastUrl = window.location.href;
  const checkUrl = () => {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      if (enabled && match) route();
    }
  };
  window.addEventListener("popstate", checkUrl);
  window.addEventListener("hashchange", checkUrl);
  setInterval(checkUrl, 500);

  if (enabled && (await ensureReady()) && enabled) {
    route();
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
