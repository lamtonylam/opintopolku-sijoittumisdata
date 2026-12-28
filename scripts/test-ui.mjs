// Offline UI regression tests for content.js and popup.html/popup.js.
// Runs in headless Chromium against synthetic Konfo markup — zero network traffic.
// Usage: npm run test:ui
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const matchSrc = readFileSync(join(root, "match.js"), "utf8");
const contentSrc = readFileSync(join(root, "content.js"), "utf8");
const popupHtml = readFileSync(join(root, "popup.html"), "utf8");
const popupJs = readFileSync(join(root, "popup.js"), "utf8");
const degreesTxt = readFileSync(join(root, "data/degrees.json"), "utf8");
const aiTxt = readFileSync(join(root, "data/ai-mappings.json"), "utf8");

async function makeOfflineContext(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // Hard block all network traffic — serve synthetic empty shell for opintopolku.fi.
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith("https://opintopolku.fi/")) {
      return route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: "<!doctype html><html><head><title>Opintopolku</title></head><body></body></html>",
      });
    }
    if (url === "https://popup.local/popup.html") {
      return route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: popupHtml,
      });
    }
    if (url === "https://popup.local/popup.js") {
      return route.fulfill({
        status: 200,
        contentType: "application/javascript; charset=utf-8",
        body: popupJs,
      });
    }
    return route.abort();
  });
  return context;
}

function installChromeStub({ degreesTxt, aiTxt = "{}", initialEnabled = true, storageDelayMs = 0 }) {
  const listeners = [];
  let enabled = initialEnabled;
  window.__storageSetCalls = [];
  window.__setEnabled = (next) => {
    const oldValue = enabled;
    enabled = next;
    for (const fn of listeners) {
      fn({ enabled: { oldValue, newValue: next } }, "local");
    }
  };
  window.chrome = {
    storage: {
      local: {
        get: async (defaults) => {
          if (storageDelayMs > 0) await new Promise((r) => setTimeout(r, storageDelayMs));
          return { ...defaults, enabled };
        },
        set: async (obj) => {
          window.__storageSetCalls.push(obj);
          if ("enabled" in obj) window.__setEnabled(obj.enabled);
        },
      },
      onChanged: {
        addListener: (fn) => listeners.push(fn),
      },
    },
    runtime: { getURL: (p) => `chrome-stub://${p}` },
  };
  const realFetch = window.fetch.bind(window);
  window.fetch = (url, ...rest) => {
    const s = String(url);
    if (s === "chrome-stub://data/degrees.json") {
      return Promise.resolve(new Response(degreesTxt, { status: 200 }));
    }
    if (s === "chrome-stub://data/ai-mappings.json") {
      return Promise.resolve(new Response(aiTxt, { status: 200 }));
    }
    return realFetch(url, ...rest);
  };
}

async function injectExtension(page, { initialEnabled = true } = {}) {
  await page.evaluate(installChromeStub, { degreesTxt, aiTxt, initialEnabled });
  await page.evaluate(
    ({ matchSrc, contentSrc }) => {
      // eslint-disable-next-line no-eval
      eval(matchSrc);
      // eslint-disable-next-line no-eval
      eval(contentSrc);
    },
    { matchSrc, contentSrc },
  );
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test("Detail FI: inline slot, paper tint, vector SVGs, locale formatting, mobile overflow", async (browser) => {
  const ctx = await makeOfflineContext(browser);
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(
    "https://opintopolku.fi/konfo/fi/toteutus/1.2.246.562.17.00000000000000038892",
  );
  await page.setContent(`
    <main style="max-width:340px;margin:0 auto;">
      <div class="col">
        <div class="hero">
          <h1>Tietojenkäsittelytieteen maisteriohjelma</h1>
          <a href="/konfo/fi/oppilaitos/1.2.246.562.10.00000000001">Helsingin yliopisto</a>
        </div>
        <section class="perustiedot">
          <h2>Koulutuksen perustiedot</h2>
          <div class="MuiPaper-root" style="background-color:rgb(241, 248, 233);border-radius:6px;padding:16px;">
            <div id="tutkintonimikkeet">Tutkintonimikkeet</div>
            <div aria-labelledby="tutkintonimikkeet">Filosofian maisteri</div>
          </div>
        </section>
      </div>
    </main>
  `);
  await injectExtension(page);
  await page.waitForSelector("#sijoittumisdata-panel");

  const res = await page.evaluate(() => {
    const host = document.getElementById("sijoittumisdata-panel");
    const h2 = document.querySelector("main h2");
    const sh = host.shadowRoot;
    const paper = sh.querySelector(".paper");
    const svgs = [...sh.querySelectorAll("svg")];
    const paths = [...sh.querySelectorAll("svg path")];
    return {
      inMain: !!host.closest("main"),
      beforePerustiedot: !!(host.compareDocumentPosition(h2) & Node.DOCUMENT_POSITION_FOLLOWING),
      hostMargin: host.style.margin,
      paperBg: getComputedStyle(paper).backgroundColor,
      paperRadius: getComputedStyle(paper).borderRadius,
      lineHeight: getComputedStyle(paper).lineHeight,
      rows: [...sh.querySelectorAll(".prow")].map((r) => ({
        label: r.querySelector(".plabel")?.textContent,
        value: r.querySelector(".pvalue")?.textContent,
        sub: r.querySelector(".psub")?.textContent || null,
      })),
      svgTextCount: sh.querySelectorAll("svg text").length,
      svgCount: svgs.length,
      allPathsStyled: paths.every((p) => p.getAttribute("fill") || p.getAttribute("stroke")),
      overflow: paper.scrollWidth > paper.clientWidth,
    };
  });

  assert.equal(res.inMain, true);
  assert.equal(res.beforePerustiedot, true);
  assert.equal(res.hostMargin, "24px 0px");
  assert.equal(res.paperBg, "rgb(241, 248, 233)");
  assert.equal(res.paperRadius, "6px");
  assert.equal(res.rows[0].value, "Tietojenkäsittelytiede (fil. maist.)");
  assert.match(res.rows[1].value, /^\d+,\d %$/);
  assert.match(res.rows[2].value, /€$/);
  assert.match(res.rows[0].sub, /Helsingin yliopisto · \d+.*valmistuneita$/);
  assert.equal(res.svgCount, 3);
  assert.equal(res.svgTextCount, 0);
  assert.equal(res.allPathsStyled, true);
  assert.equal(res.overflow, false);
  await ctx.close();
});

test("Detail FI thousands formatting (5 366 valmistuneita) + SV/EN headings + LABELLED_IDS fallback", async (browser) => {
  const ctx = await makeOfflineContext(browser);
  const page = await ctx.newPage();

  // 1. FI koulutus with >1000 graduates (thousands separator check).
  await page.goto("https://opintopolku.fi/konfo/fi/koulutus/1.2.246.562.13.999991");
  await page.setContent(`
    <main><div>
      <h1>Tradenomi (AMK), liiketalous</h1>
      <section><h2>Koulutuksen perustiedot</h2><div class="MuiPaper-root"></div></section>
    </div></main>
  `);
  await injectExtension(page);
  await page.waitForSelector("#sijoittumisdata-panel");
  const fiSub = await page.evaluate(
    () => document.getElementById("sijoittumisdata-panel").shadowRoot.querySelector(".psub")?.textContent,
  );
  assert.match(fiSub, /Koko maa · 5[\s\u00a0]366 valmistuneita$/);

  // 2. SV heading match (no LABELLED_IDS present).
  await page.evaluate(() => {
    history.pushState({}, "", "/konfo/sv/koulutus/1.2.246.562.13.999992");
    window.dispatchEvent(new PopStateEvent("popstate"));
    document.body.innerHTML = `
      <main><div>
        <h1>Tradenomi (AMK), tietojenkäsittely</h1>
        <section>
          <h2>Utbildningens grunduppgifter</h2>
          <div class="MuiPaper-root" style="background-color:rgb(245, 245, 255);border-radius:5px;"></div>
        </section>
      </div></main>
    `;
  });
  await page.waitForTimeout(300);
  const svRes = await page.evaluate(() => {
    const host = document.getElementById("sijoittumisdata-panel");
    const h2 = document.querySelector("main h2");
    const sh = host.shadowRoot;
    return {
      beforeH2: !!(host.compareDocumentPosition(h2) & Node.DOCUMENT_POSITION_FOLLOWING),
      bg: getComputedStyle(sh.querySelector(".paper")).backgroundColor,
      label: sh.querySelector(".plabel")?.textContent,
    };
  });
  assert.equal(svRes.beforeH2, true);
  assert.equal(svRes.bg, "rgb(245, 245, 255)");
  assert.equal(svRes.label, "Examen");

  // 3. EN heading match ("Basic information", no LABELLED_IDS present).
  await page.evaluate(() => {
    history.pushState({}, "", "/konfo/en/koulutus/1.2.246.562.13.999993");
    window.dispatchEvent(new PopStateEvent("popstate"));
    document.body.innerHTML = `
      <main><div>
        <h1>Tradenomi (AMK), tietojenkäsittely</h1>
        <section>
          <h2>Basic information</h2>
          <div class="MuiPaper-root" style="background-color:rgb(230, 245, 240);border-radius:7px;"></div>
        </section>
      </div></main>
    `;
  });
  await page.waitForTimeout(300);
  const enHeadingRes = await page.evaluate(() => {
    const host = document.getElementById("sijoittumisdata-panel");
    const h2 = document.querySelector("main h2");
    const sh = host.shadowRoot;
    return {
      beforeH2: !!(host.compareDocumentPosition(h2) & Node.DOCUMENT_POSITION_FOLLOWING),
      bg: getComputedStyle(sh.querySelector(".paper")).backgroundColor,
      label: sh.querySelector(".plabel")?.textContent,
    };
  });
  assert.equal(enHeadingRes.beforeH2, true);
  assert.equal(enHeadingRes.bg, "rgb(230, 245, 240)");
  assert.equal(enHeadingRes.label, "Degree");

  // 4. Structural LABELLED_IDS fallback with unfamiliar heading + flex row-gap margin + EN formatting.
  await page.evaluate(() => {
    history.pushState({}, "", "/konfo/en/koulutus/1.2.246.562.13.999999");
    window.dispatchEvent(new PopStateEvent("popstate"));
    document.body.innerHTML = `
      <main style="display:flex;flex-direction:column;row-gap:24px;">
        <div><h1>Tradenomi (AMK), tietojenkäsittely</h1></div>
        <section class="info">
          <h2>Study programme details</h2>
          <div class="MuiPaper-root" style="background-color:rgb(232, 244, 253);border-radius:8px;">
            <span id="tutkintonimikkeet">Degree title</span>
            <span aria-labelledby="tutkintonimikkeet">Tradenomi (AMK)</span>
          </div>
        </section>
      </main>
    `;
  });
  await page.waitForTimeout(300);

  const res = await page.evaluate(() => {
    const host = document.getElementById("sijoittumisdata-panel");
    const h2 = document.querySelector("main h2");
    const sh = host.shadowRoot;
    const paper = sh.querySelector(".paper");
    return {
      beforeH2: !!(host.compareDocumentPosition(h2) & Node.DOCUMENT_POSITION_FOLLOWING),
      hostMargin: host.style.margin,
      paperBg: getComputedStyle(paper).backgroundColor,
      paperRadius: getComputedStyle(paper).borderRadius,
      u: sh.querySelectorAll(".pvalue")[1]?.textContent,
      m: sh.querySelectorAll(".pvalue")[2]?.textContent,
      sub: sh.querySelector(".psub")?.textContent,
    };
  });

  assert.equal(res.beforeH2, true);
  assert.equal(res.hostMargin, "0px");
  assert.equal(res.paperBg, "rgb(232, 244, 253)");
  assert.equal(res.paperRadius, "8px");
  assert.match(res.u, /^\d+\.\d %$/);
  assert.match(res.m, /^\d{1,3},\d{3} €$/);
  assert.match(res.sub, /Whole country · 1,004 graduates$/);
  await ctx.close();
});

test("Detail never appends to document.body and syncs late-hydrating paper tint", async (browser) => {
  const ctx = await makeOfflineContext(browser);
  const page = await ctx.newPage();
  await page.goto("https://opintopolku.fi/konfo/fi/koulutus/1.2.246.562.13.00000000000000002808");
  await page.setContent(`<div id="app">Loading...</div>`);
  await page.evaluate(() => {
    document.title = "Arkkitehti - Opintopolku";
  });
  await injectExtension(page);
  await page.waitForTimeout(300);

  // Must NOT mount to document.body while <main> is absent.
  const mountedEarly = await page.evaluate(() => !!document.getElementById("sijoittumisdata-panel"));
  assert.equal(mountedEarly, false);

  // Stage 1: <main> mounts with only <h1> (no perustiedot paper yet).
  await page.evaluate(() => {
    document.getElementById("app").innerHTML = `
      <main><div class="wrap"><div class="head"><h1>Arkkitehti</h1></div><div class="rest"></div></div></main>
    `;
  });
  await page.waitForSelector("#sijoittumisdata-panel");
  const bgStage1 = await page.evaluate(() =>
    getComputedStyle(document.getElementById("sijoittumisdata-panel").shadowRoot.querySelector(".paper"))
      .backgroundColor,
  );
  assert.equal(bgStage1, "rgb(255, 255, 255)");

  // Stage 2: perustiedot paper mounts later with a tint (same title/provider/extra key!).
  await page.evaluate(() => {
    const rest = document.querySelector(".rest");
    rest.innerHTML = `
      <h2>Koulutuksen perustiedot</h2>
      <div class="MuiPaper-root" style="background-color:rgb(255, 243, 224);border-radius:10px;"></div>
    `;
  });
  await page.waitForTimeout(350);

  const stage2 = await page.evaluate(() => {
    const host = document.getElementById("sijoittumisdata-panel");
    const h2 = document.querySelector("main h2");
    const paper = host.shadowRoot.querySelector(".paper");
    return {
      beforeH2: !!(host.compareDocumentPosition(h2) & Node.DOCUMENT_POSITION_FOLLOWING),
      bg: getComputedStyle(paper).backgroundColor,
      radius: getComputedStyle(paper).borderRadius,
    };
  });
  assert.equal(stage2.beforeH2, true);
  assert.equal(stage2.bg, "rgb(255, 243, 224)");
  assert.equal(stage2.radius, "10px");
  await ctx.close();
});

test("Live storage toggle: disable/re-enable and starting disabled", async (browser) => {
  const ctx = await makeOfflineContext(browser);
  const page = await ctx.newPage();
  await page.goto("https://opintopolku.fi/konfo/fi/koulutus/1.2.246.562.13.00000000000000002808");
  await page.setContent(`
    <main><div>
      <h1>Arkkitehti</h1>
      <section><h2>Koulutuksen perustiedot</h2><div class="MuiPaper-root"></div></section>
    </div></main>
  `);
  await injectExtension(page, { initialEnabled: false });
  await page.waitForTimeout(250);
  assert.equal(
    await page.evaluate(() => !!document.getElementById("sijoittumisdata-panel")),
    false,
  );

  // Enable live -> panel appears immediately without reload.
  await page.evaluate(() => window.__setEnabled(true));
  await page.waitForSelector("#sijoittumisdata-panel");

  // Disable live -> panel disappears immediately without reload.
  await page.evaluate(() => window.__setEnabled(false));
  await page.waitForTimeout(100);
  assert.equal(
    await page.evaluate(() => !!document.getElementById("sijoittumisdata-panel")),
    false,
  );

  // Re-enable live -> panel returns.
  await page.evaluate(() => window.__setEnabled(true));
  await page.waitForSelector("#sijoittumisdata-panel");
  await ctx.close();
});

test("SPA nav race: detail debounce never leaks onto /haku (no trailing slash)", async (browser) => {
  const ctx = await makeOfflineContext(browser);
  const page = await ctx.newPage();
  await page.goto("https://opintopolku.fi/konfo/fi/koulutus/1.2.246.562.13.00000000000000002808");
  await page.setContent(`
    <main><div>
      <h1>Arkkitehti</h1>
      <section><h2>Koulutuksen perustiedot</h2><div class="MuiPaper-root"></div></section>
    </div></main>
  `);
  await injectExtension(page);
  await page.waitForSelector("#sijoittumisdata-panel");

  // Trigger a detail DOM mutation (starts 200ms debounce), then immediately SPA-nav to /haku (no trailing slash).
  await page.evaluate(() => {
    const marker = document.createElement("span");
    document.querySelector("main").appendChild(marker);
    history.pushState({}, "", "/konfo/fi/haku?koulutustyyppi=maisteri");
    window.dispatchEvent(new PopStateEvent("popstate"));
    document.body.innerHTML = `
      <main>
        <a href="/konfo/fi/toteutus/1.2.246.562.17.00000000000000038892/#section">
          <div class="EntiteettiKortti-paperRoot">
            <h2>Tietojenkäsittelytieteen maisteriohjelma</h2>
            <div class="EntiteettiKortti-iconTexts">
              <div id="row-1" data-testid="native-row" aria-label="provider-row">
                <p id="p-1" data-testid="native-p" aria-describedby="hint">Helsingin yliopisto</p>
              </div>
            </div>
          </div>
        </a>
      </main>
    `;
  });
  await page.waitForTimeout(400);

  const res = await page.evaluate(() => {
    const injected = document.querySelector("[data-sijoittumis]");
    const p = injected?.querySelector("p");
    return {
      detailPanel: !!document.getElementById("sijoittumisdata-panel"),
      hasRow: !!injected,
      rowAttrs: injected ? [...injected.attributes].map((a) => a.name) : [],
      pAttrs: p ? [...p.attributes].map((a) => a.name) : [],
      text: p?.textContent || "",
      tooltip: p?.getAttribute("title") || "",
    };
  });

  assert.equal(res.detailPanel, false);
  assert.equal(res.hasRow, true);
  assert.equal(res.rowAttrs.includes("id"), false);
  assert.equal(res.rowAttrs.includes("data-testid"), false);
  assert.equal(res.rowAttrs.some((a) => a.startsWith("aria-")), false);
  assert.equal(res.pAttrs.includes("id"), false);
  assert.equal(res.pAttrs.includes("data-testid"), false);
  assert.equal(res.pAttrs.some((a) => a.startsWith("aria-")), false);
  assert.match(res.text, /Työttömyysaste \d+,\d % · Mediaanitulo .+ €/);
  assert.match(res.tooltip, /Helsingin yliopisto/);

  // Simulate React commitTextUpdate (characterData) + href attribute mutation in-place without replacing nodes.
  await page.evaluate(() => {
    const a = document.querySelector("main a");
    a.setAttribute("href", "/konfo/fi/koulutus/1.2.246.562.13.00000000000000002808/");
    document.querySelector("main h2").firstChild.nodeValue = "Arkkitehti";
    document.querySelector("#p-1").firstChild.nodeValue = "Aalto-yliopisto";
  });
  await page.waitForTimeout(250);

  const reusedMatched = await page.evaluate(() => ({
    count: document.querySelectorAll("[data-sijoittumis]").length,
    tooltip: document.querySelector("[data-sijoittumis] p")?.getAttribute("title") || "",
  }));
  assert.equal(reusedMatched.count, 1);
  assert.match(reusedMatched.tooltip, /Arkkitehti/);

  // Language switch on haku must re-render existing card rows in the new language.
  await page.evaluate(() => {
    history.pushState({}, "", "/konfo/en/haku?koulutustyyppi=maisteri");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.waitForTimeout(250);
  const hakuEnText = await page.evaluate(
    () => document.querySelector("[data-sijoittumis] p")?.textContent || "",
  );
  assert.match(hakuEnText, /Unemployment rate \d+\.\d % · Median income .+ €/);

  // In-place reuse for an unmatched programme must strip the stale row.
  await page.evaluate(() => {
    const a = document.querySelector("main a");
    a.setAttribute("href", "/konfo/en/koulutus/1.2.246.562.13.00000000000000099999");
    document.querySelector("main h2").firstChild.nodeValue = "Kvanttitietokoneiden huolto-ohjelma";
    document.querySelector("#p-1").firstChild.nodeValue = "Tuntematon oppilaitos";
  });
  await page.waitForTimeout(250);

  const reusedUnmatched = await page.evaluate(
    () => document.querySelectorAll("[data-sijoittumis]").length,
  );
  assert.equal(reusedUnmatched, 0);

  // Live toggle off on haku must remove all rows immediately.
  await page.evaluate(() => {
    const a = document.querySelector("main a");
    a.setAttribute("href", "/konfo/en/koulutus/1.2.246.562.13.00000000000000002808");
    document.querySelector("main h2").firstChild.nodeValue = "Arkkitehti";
  });
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => document.querySelectorAll("[data-sijoittumis]").length), 1);
  await page.evaluate(() => window.__setEnabled(false));
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => document.querySelectorAll("[data-sijoittumis]").length), 0);

  await ctx.close();
});

test("Popup: no dashboard flash, deferred checkbox hydration, explicit background", async (browser) => {
  const ctx = await makeOfflineContext(browser);
  const page = await ctx.newPage();
  await page.addInitScript(installChromeStub, {
    degreesTxt,
    initialEnabled: false,
    storageDelayMs: 40,
  });

  await page.goto("https://popup.local/popup.html", { waitUntil: "domcontentloaded" });

  // Immediately after DOMContentLoaded (before storage resolves):
  const beforeStorage = await page.evaluate(() => ({
    title: document.title,
    bg: getComputedStyle(document.body).backgroundColor,
    dashboardDisplay: getComputedStyle(document.getElementById("dashboard-row")).display,
    checkboxDisabled: document.getElementById("enabled").disabled,
    checkboxChecked: document.getElementById("enabled").checked,
  }));
  assert.equal(beforeStorage.title, "Sijoittumisdata Opintopolussa");
  assert.equal(beforeStorage.bg, "rgb(255, 255, 255)");
  assert.equal(beforeStorage.dashboardDisplay, "none");
  assert.equal(beforeStorage.checkboxDisabled, true);
  assert.equal(beforeStorage.checkboxChecked, false);

  await page.waitForFunction(() => !document.getElementById("enabled").disabled);
  const afterStorage = await page.evaluate(() => ({
    checked: document.getElementById("enabled").checked,
    meta: document.getElementById("meta").textContent,
    dashboardDisplay: getComputedStyle(document.getElementById("dashboard-row")).display,
  }));
  assert.equal(afterStorage.checked, false);
  assert.equal(afterStorage.dashboardDisplay, "none");
  assert.match(afterStorage.meta, /295 tutkintoa/);

  await page.click("#enabled");
  const afterClick = await page.evaluate(() => ({
    checked: document.getElementById("enabled").checked,
    setCalls: window.__storageSetCalls,
  }));
  assert.equal(afterClick.checked, true);
  assert.deepEqual(afterClick.setCalls, [{ enabled: true }]);
  await ctx.close();
});

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true });
  } catch (error) {
    if (/Executable doesn't exist/i.test(String(error?.message || error))) {
      return await chromium.launch({ headless: true, channel: "chrome" });
    }
    throw error;
  }
}

const browser = await launchBrowser();
let failures = 0;
try {
  for (const { name, fn } of tests) {
    try {
      await fn(browser);
      console.log(`ok   ${name}`);
    } catch (error) {
      failures += 1;
      console.error(`FAIL ${name}`);
      console.error(error);
    }
  }
} finally {
  await browser.close();
}

if (failures > 0) {
  console.error(`${failures} UI test(s) failed`);
  process.exit(1);
}
console.log("all offline UI tests pass");
