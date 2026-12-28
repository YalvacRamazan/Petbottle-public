import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import domino from "@mixmark-io/domino";

import { markdownToHtml, htmlToMarkdown } from "../src/utils/markdown.ts";
import { stepCyclicIndex, waitForBufferDrain } from "../src/utils/editorHelpers.ts";
import {
  getLowlightLanguage,
  formatFileSize,
  getDisplayFileName,
  getFileCategoryLabel,
  findPreferredInitialFile,
  normalizeLineEndings,
  restoreLineEndings,
  MAX_HIGHLIGHT_CHARS,
} from "../src/utils/fileTypes.ts";
import { lowlight, ensureLowlightLanguage } from "../src/utils/lowlight.ts";
import { hastToSafeHtml, escapeSyntaxHtml } from "../src/utils/syntaxHtml.ts";
import { MediaBlobCache, buildMediaCacheKey } from "../src/utils/mediaCache.ts";
import {
  DEFAULT_SIDEBAR_WIDTH,
  DEFAULT_TOPBAR_HEIGHT,
  MAX_SIDEBAR_WIDTH,
  MAX_TOPBAR_HEIGHT,
  MIN_SIDEBAR_WIDTH,
  MIN_TOPBAR_HEIGHT,
  SIDEBAR_WIDTH_STORAGE_KEY,
  TOPBAR_HEIGHT_STORAGE_KEY,
  clampSidebarWidth,
  clampTopbarHeight,
  getMaxSidebarWidth,
  parseStoredNumber,
  readStoredSidebarWidth,
  readStoredTopbarHeight,
  resolveSidebarKeyboardWidth,
  resolveTopbarKeyboardHeight,
  writeStoredDimension,
} from "../src/utils/layoutResize.ts";

const parseDom = (html: string) => domino.createDocument(html) as unknown as Document;

test("markdownToHtml keeps > [!NOTE] literal inside fenced code block and converts outer callout", () => {
  const input =
    "```markdown\n> [!NOTE]\n> inside code\n```\n\n> [!NOTE]\n> real callout\n";

  const html = markdownToHtml(input, { parseDom, sanitize: (h: string) => h });

  // Code block must keep the literal alert syntax without a callout div inside it
  const codeMatch = html.match(/<pre><code class="language-markdown">([\s\S]*?)<\/code><\/pre>/);
  assert.ok(codeMatch, `expected fenced code block in:\n${html}`);
  assert.ok(codeMatch[1].includes("&gt; [!NOTE]"), `expected literal > [!NOTE] in code block:\n${codeMatch[1]}`);
  assert.ok(!codeMatch[1].includes('data-type="callout"'), `code block must not contain callout div:\n${codeMatch[1]}`);

  // Real outer blockquote should become a callout div
  const calloutMatches = html.match(/<div data-type="callout">/g) || [];
  assert.equal(calloutMatches.length, 1, `expected exactly 1 callout div in:\n${html}`);
  assert.ok(html.includes("real callout"), `expected callout text in:\n${html}`);
  assert.ok(!html.includes("[!NOTE]\nreal callout"), `marker should be stripped from callout:\n${html}`);
});

test("htmlToMarkdown escapes toggle summary HTML and serializes nested toggles", () => {
  const nestedHtml =
    '<details data-type="toggle"><summary>Vec&lt;T&gt; &amp; Title</summary><div><p>Outer</p><details data-type="toggle"><summary>Inner</summary><div><p>Deep</p></div></details></div></details>';

  const md = htmlToMarkdown(nestedHtml);
  assert.ok(
    md.includes("<summary>Vec&lt;T&gt; &amp; Title</summary>"),
    `expected escaped summary in:\n${md}`
  );
  assert.ok(md.includes("<summary>Inner</summary>"), `expected inner summary in:\n${md}`);
  assert.ok(md.includes("Outer"), `expected Outer text in:\n${md}`);
  assert.ok(md.includes("Deep"), `expected Deep text in:\n${md}`);

  const closingTagHtml =
    '<details data-type="toggle"><summary>&lt;/summary&gt;break</summary><div><p>Body</p></div></details>';
  const closingMd = htmlToMarkdown(closingTagHtml);
  assert.ok(
    closingMd.includes("<summary>&lt;/summary&gt;break</summary>"),
    `expected escaped closing summary tag in:\n${closingMd}`
  );
});

test("htmlToMarkdown keeps code blocks containing ``` intact (round trip)", () => {
  const code = "before\n```\ninside\n```\nafter";
  const md = htmlToMarkdown(
    `<pre><code class="language-markdown">${code}</code></pre>`
  );
  const html = markdownToHtml(md, { parseDom, sanitize: (h: string) => h });
  const doc = parseDom(html);
  const codeEls = doc.querySelectorAll("pre code");
  assert.equal(codeEls.length, 1, `expected a single code block in:\n${md}`);
  assert.equal(codeEls[0].textContent?.replace(/\n$/, ""), code);
});

test("stepCyclicIndex handles empty lists without NaN and wraps properly", () => {
  assert.equal(stepCyclicIndex(0, 0, 1), 0);
  assert.equal(stepCyclicIndex(0, 0, -1), 0);
  assert.equal(Number.isNaN(stepCyclicIndex(0, 0, 1)), false);
  assert.equal(stepCyclicIndex(0, 3, -1), 2);
  assert.equal(stepCyclicIndex(2, 3, 1), 0);
  assert.equal(stepCyclicIndex(1, 3, 1), 2);
});

class FakeDataChannel extends EventTarget {
  bufferedAmount = 3 * 1024 * 1024;
  bufferedAmountLowThreshold = 0;
  readyState: RTCDataChannelState = "open";
  activeListeners = new Map<string, number>();

  override addEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ) {
    this.activeListeners.set(type, (this.activeListeners.get(type) ?? 0) + 1);
    super.addEventListener(type, callback, options);
  }

  override removeEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions
  ) {
    const count = (this.activeListeners.get(type) ?? 0) - 1;
    if (count <= 0) this.activeListeners.delete(type);
    else this.activeListeners.set(type, count);
    super.removeEventListener(type, callback, options);
  }
}

test("waitForBufferDrain resolves on close even with high buffer and removes listeners", async () => {
  const channel = new FakeDataChannel();
  const promise = waitForBufferDrain(channel);

  assert.equal(channel.bufferedAmountLowThreshold, 1024 * 1024);
  channel.readyState = "closed";
  channel.dispatchEvent(new Event("close"));

  await promise;
  assert.equal(channel.activeListeners.size, 0);
});

test("waitForBufferDrain resolves on bufferedamountlow and removes listeners", async () => {
  const channel = new FakeDataChannel();
  const promise = waitForBufferDrain(channel);

  channel.bufferedAmount = 512 * 1024;
  channel.dispatchEvent(new Event("bufferedamountlow"));

  await promise;
  assert.equal(channel.activeListeners.size, 0);
});

test("getLowlightLanguage maps extensions and special filenames case-insensitively", () => {
  assert.equal(getLowlightLanguage("TSX"), "typescript");
  assert.equal(getLowlightLanguage("py"), "python");
  assert.equal(getLowlightLanguage("rs"), "rust");
  assert.equal(getLowlightLanguage("yml"), "yaml");
  assert.equal(getLowlightLanguage("md"), "markdown");
  assert.equal(getLowlightLanguage("sh"), "bash");
  assert.equal(getLowlightLanguage(null, "Makefile"), "makefile");
  assert.equal(getLowlightLanguage("unknownext"), null);
});

test("formatFileSize handles zero, negative, NaN, and unit boundaries", () => {
  assert.equal(formatFileSize(0), "0 B");
  assert.equal(formatFileSize(-10), "0 B");
  assert.equal(formatFileSize(Number.NaN), "0 B");
  assert.equal(formatFileSize(512), "512 B");
  assert.equal(formatFileSize(1024), "1.0 KB");
  assert.equal(formatFileSize(1536), "1.5 KB");
  assert.equal(formatFileSize(1024 * 1024), "1.0 MB");
  assert.equal(formatFileSize(2.5 * 1024 * 1024 * 1024), "2.5 GB");
});

test("getDisplayFileName splits standard, multi-dot, and extensionless names cleanly", () => {
  assert.deepEqual(getDisplayFileName("notes.md"), { stem: "notes", ext: ".md" });
  assert.deepEqual(getDisplayFileName("app.config.ts"), { stem: "app.config", ext: ".ts" });
  assert.deepEqual(getDisplayFileName("Makefile"), { stem: "Makefile", ext: "" });
  assert.deepEqual(getDisplayFileName(".gitignore"), { stem: ".gitignore", ext: "" });
  assert.deepEqual(getDisplayFileName("trailing."), { stem: "trailing.", ext: "" });
});

test("getFileCategoryLabel returns readable Turkish labels", () => {
  assert.equal(getFileCategoryLabel("markdown", "md"), "Markdown");
  assert.equal(getFileCategoryLabel("code", "rs"), "RS");
  assert.equal(getFileCategoryLabel("code", null), "Kod");
  assert.equal(getFileCategoryLabel("text", "txt"), "Metin");
  assert.equal(getFileCategoryLabel("image", "png"), "Görsel");
  assert.equal(getFileCategoryLabel("pdf", "pdf"), "PDF");
  assert.equal(getFileCategoryLabel("audio", "mp3"), "Ses");
  assert.equal(getFileCategoryLabel("video", "mp4"), "Video");
  assert.equal(getFileCategoryLabel("binary", "zip"), "Dosya");
});

test("findPreferredInitialFile prefers Hosgeldin.md, then editable files, then any file", () => {
  const treeWithWelcome = [
    { name: "photo.png", path: "/w/photo.png", is_dir: false, category: "image" as const },
    { name: "Hosgeldin.md", path: "/w/Hosgeldin.md", is_dir: false, category: "markdown" as const },
  ];
  assert.equal(findPreferredInitialFile(treeWithWelcome)?.path, "/w/Hosgeldin.md");

  const treeImageAndNestedText = [
    { name: "photo.png", path: "/w/photo.png", is_dir: false, category: "image" as const },
    {
      name: "docs",
      path: "/w/docs",
      is_dir: true,
      children: [
        { name: "todo.txt", path: "/w/docs/todo.txt", is_dir: false, category: "text" as const },
      ],
    },
  ];
  assert.equal(findPreferredInitialFile(treeImageAndNestedText)?.path, "/w/docs/todo.txt");

  const treeOnlyBinary = [
    { name: "photo.png", path: "/w/photo.png", is_dir: false, category: "image" as const },
  ];
  assert.equal(findPreferredInitialFile(treeOnlyBinary)?.path, "/w/photo.png");
  assert.equal(findPreferredInitialFile([]), null);
});

test("normalizeLineEndings and restoreLineEndings preserve CRLF and LF accurately", () => {
  const crlf = normalizeLineEndings("line1\r\nline2\r\nline3");
  assert.equal(crlf.usesCrlf, true);
  assert.equal(crlf.normalized, "line1\nline2\nline3");
  assert.equal(restoreLineEndings(crlf.normalized, crlf.usesCrlf), "line1\r\nline2\r\nline3");

  const lf = normalizeLineEndings("line1\nline2\n");
  assert.equal(lf.usesCrlf, false);
  assert.equal(lf.normalized, "line1\nline2\n");
  assert.equal(restoreLineEndings(lf.normalized, lf.usesCrlf), "line1\nline2\n");

  const legacyCr = normalizeLineEndings("a\rb");
  assert.equal(legacyCr.usesCrlf, false);
  assert.equal(legacyCr.normalized, "a\nb");

  assert.ok(MAX_HIGHLIGHT_CHARS <= 50_000);
});

test("shared lowlight registers core languages eagerly and loads extra languages on demand", async () => {
  assert.equal(lowlight.registered("typescript"), true);
  assert.equal(lowlight.registered("rust"), true);
  assert.equal(lowlight.registered("markdown"), true);
  assert.equal(lowlight.registered("nonexistent-lang-xyz"), false);

  const loadedGo = await ensureLowlightLanguage("go");
  assert.equal(loadedGo, true);
  assert.equal(lowlight.registered("go"), true);

  const loadedUnknown = await ensureLowlightLanguage("nonexistent-lang-xyz");
  assert.equal(loadedUnknown, false);
});

test("layoutResize clamps sidebar width and topbar height cleanly across viewports", () => {
  assert.equal(getMaxSidebarWidth(1400), MAX_SIDEBAR_WIDTH);
  assert.equal(getMaxSidebarWidth(800), 440);
  assert.equal(getMaxSidebarWidth(280), MIN_SIDEBAR_WIDTH);
  assert.equal(getMaxSidebarWidth(undefined), MAX_SIDEBAR_WIDTH);

  assert.equal(clampSidebarWidth(120, 1400), MIN_SIDEBAR_WIDTH);
  assert.equal(clampSidebarWidth(700, 1400), MAX_SIDEBAR_WIDTH);
  assert.equal(clampSidebarWidth(480, 700), 385);
  assert.equal(clampSidebarWidth(299.6, 1400), 300);
  assert.equal(clampSidebarWidth(Number.NaN, 1400), DEFAULT_SIDEBAR_WIDTH);

  assert.equal(clampTopbarHeight(20), MIN_TOPBAR_HEIGHT);
  assert.equal(clampTopbarHeight(140), MAX_TOPBAR_HEIGHT);
  assert.equal(clampTopbarHeight(63.4), 63);
  assert.equal(clampTopbarHeight(Number.POSITIVE_INFINITY), DEFAULT_TOPBAR_HEIGHT);
});

test("layoutResize parses, reads, and writes stored dimensions safely", () => {
  assert.equal(parseStoredNumber(null), null);
  assert.equal(parseStoredNumber("   "), null);
  assert.equal(parseStoredNumber("abc"), null);
  assert.equal(parseStoredNumber("Infinity"), null);
  assert.equal(parseStoredNumber(" 312 "), 312);

  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      backing.set(k, v);
    },
  };

  assert.equal(readStoredSidebarWidth(mockStorage, 1200), DEFAULT_SIDEBAR_WIDTH);
  assert.equal(readStoredTopbarHeight(mockStorage), DEFAULT_TOPBAR_HEIGHT);

  writeStoredDimension(mockStorage, SIDEBAR_WIDTH_STORAGE_KEY, 410.4);
  writeStoredDimension(mockStorage, TOPBAR_HEIGHT_STORAGE_KEY, 72.6);
  assert.equal(backing.get(SIDEBAR_WIDTH_STORAGE_KEY), "410");
  assert.equal(backing.get(TOPBAR_HEIGHT_STORAGE_KEY), "73");

  assert.equal(readStoredSidebarWidth(mockStorage, 1200), 410);
  assert.equal(readStoredSidebarWidth(mockStorage, 600), 330);
  assert.equal(readStoredTopbarHeight(mockStorage), 73);

  const throwingStorage = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
  };
  assert.equal(readStoredSidebarWidth(throwingStorage, 1200), DEFAULT_SIDEBAR_WIDTH);
  assert.equal(readStoredTopbarHeight(throwingStorage), DEFAULT_TOPBAR_HEIGHT);
  assert.doesNotThrow(() =>
    writeStoredDimension(throwingStorage, SIDEBAR_WIDTH_STORAGE_KEY, 300)
  );
});

test("layoutResize resolves keyboard shortcuts for sidebar and topbar handles", () => {
  assert.equal(resolveSidebarKeyboardWidth(260, "ArrowRight", false, 1400), 272);
  assert.equal(resolveSidebarKeyboardWidth(260, "ArrowLeft", false, 1400), 248);
  assert.equal(resolveSidebarKeyboardWidth(260, "ArrowRight", true, 1400), 292);
  assert.equal(resolveSidebarKeyboardWidth(260, "ArrowLeft", true, 1400), 228);
  assert.equal(resolveSidebarKeyboardWidth(300, "Home", false, 1400), MIN_SIDEBAR_WIDTH);
  assert.equal(resolveSidebarKeyboardWidth(300, "End", false, 800), 440);
  assert.equal(resolveSidebarKeyboardWidth(380, "Enter", false, 1400), DEFAULT_SIDEBAR_WIDTH);
  assert.equal(resolveSidebarKeyboardWidth(380, " ", false, 1400), DEFAULT_SIDEBAR_WIDTH);
  assert.equal(resolveSidebarKeyboardWidth(380, "Tab", false, 1400), null);

  assert.equal(resolveTopbarKeyboardHeight(52, "ArrowDown", false), 56);
  assert.equal(resolveTopbarKeyboardHeight(52, "ArrowUp", false), 48);
  assert.equal(resolveTopbarKeyboardHeight(52, "ArrowDown", true), 64);
  assert.equal(resolveTopbarKeyboardHeight(52, "ArrowUp", true), 40);
  assert.equal(resolveTopbarKeyboardHeight(70, "Home", false), MIN_TOPBAR_HEIGHT);
  assert.equal(resolveTopbarKeyboardHeight(70, "End", false), MAX_TOPBAR_HEIGHT);
  assert.equal(resolveTopbarKeyboardHeight(80, "Enter", false), DEFAULT_TOPBAR_HEIGHT);
  assert.equal(resolveTopbarKeyboardHeight(80, " ", false), DEFAULT_TOPBAR_HEIGHT);
  assert.equal(resolveTopbarKeyboardHeight(80, "Escape", false), null);
});

test("index.html avoids inline <style> tags so Tauri CSP keeps style-src unsafe-inline intact for PDF previews", () => {
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const indexHtml = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  const multiFileCss = fs.readFileSync(
    path.join(repoRoot, "src/styles/components/ui/multi-file.css"),
    "utf8"
  );

  // Any inline <style> tag in index.html causes Tauri v2 to inject 'nonce-...' into
  // style-src, which makes WebKitGTK ignore 'unsafe-inline' inside blob: PDF iframes
  // and collapses WebKit's internal PDFDocument viewer to 300x150px.
  assert.equal(
    /<style[\s>]/i.test(indexHtml),
    false,
    "index.html must not contain inline <style> tags; put pre-paint styles in public/boot.css"
  );
  assert.ok(
    indexHtml.includes('href="/boot.css"'),
    "index.html should load /boot.css"
  );
  assert.ok(
    indexHtml.includes('src="/boot.js"'),
    "index.html should load /boot.js"
  );
  assert.equal(
    fs.existsSync(path.join(repoRoot, "public/boot.css")),
    true,
    "public/boot.css must exist"
  );
  assert.equal(
    fs.existsSync(path.join(repoRoot, "public/boot.js")),
    true,
    "public/boot.js must exist"
  );

  const pdfFrameRule = multiFileCss.match(/\.media-pdf-frame\s*\{[\s\S]*?\}/);
  assert.ok(pdfFrameRule, "expected .media-pdf-frame CSS rule");
  assert.ok(
    pdfFrameRule[0].includes("align-self: stretch"),
    "expected .media-pdf-frame to explicitly stretch inside flex container"
  );
});

test("hastToSafeHtml escapes HTML payloads and sanitizes class tokens safely", () => {
  assert.equal(
    escapeSyntaxHtml(`<script>alert("x" & 'y')</script>`),
    "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;"
  );

  const html = hastToSafeHtml([
    {
      type: "element",
      tagName: "span",
      properties: { className: ["hljs-keyword", 'bad"onclick=alert(1)'] },
      children: [{ type: "text", value: "const" }],
    },
    { type: "text", value: " x = " },
    {
      type: "element",
      tagName: "span",
      properties: { className: "hljs-string" },
      children: [{ type: "text", value: '"<img src=x onerror=alert(1)>"' }],
    },
  ]);

  assert.equal(
    html,
    '<span class="hljs-keyword">const</span> x = <span class="hljs-string">&quot;&lt;img src=x onerror=alert(1)&gt;&quot;</span>'
  );
  assert.equal(html.includes("onclick"), false);
  assert.equal(html.includes("<img"), false);
});

test("MediaBlobCache enforces LRU order and revokes evicted Blob URLs by entry and byte limits", () => {
  const revoked: string[] = [];
  const cache = new MediaBlobCache({
    maxEntries: 2,
    maxBytes: 1000,
    revoke: (url) => revoked.push(url),
  });

  const k1 = buildMediaCacheKey("/a.pdf", 400, 1);
  const k2 = buildMediaCacheKey("/b.pdf", 400, 2);
  const k3 = buildMediaCacheKey("/c.pdf", 400, 3);

  cache.set(k1, "blob:1", 400);
  cache.set(k2, "blob:2", 400);
  // Touch k1 so k2 becomes least-recently-used
  assert.equal(cache.get(k1), "blob:1");

  cache.set(k3, "blob:3", 400);
  assert.equal(cache.get(k2), null);
  assert.equal(cache.get(k1), "blob:1");
  assert.equal(cache.get(k3), "blob:3");
  assert.deepEqual(revoked, ["blob:2"]);

  // Adding a large entry over byte budget evicts older entries while keeping newest
  const k4 = buildMediaCacheKey("/big.pdf", 900, 4);
  cache.set(k4, "blob:4", 900);
  assert.equal(cache.size, 1);
  assert.equal(cache.get(k4), "blob:4");
  assert.deepEqual(revoked, ["blob:2", "blob:1", "blob:3"]);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.bytes, 0);
  assert.deepEqual(revoked, ["blob:2", "blob:1", "blob:3", "blob:4"]);
});

test("Arch PKGBUILD and update script preserve WebKitGTK GPU acceleration", () => {
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const pkgbuild = fs.readFileSync(path.join(repoRoot, "distribution/arch/PKGBUILD"), "utf8");
  const updateScript = fs.readFileSync(path.join(repoRoot, "scripts/update-pkgbuild.sh"), "utf8");

  assert.equal(
    pkgbuild.includes("WEBKIT_DISABLE_DMABUF_RENDERER=1"),
    false,
    "PKGBUILD must not hardcode WEBKIT_DISABLE_DMABUF_RENDERER=1 (kills GPU rendering in WebKitGTK 2.54+)"
  );
  assert.equal(
    updateScript.includes("WEBKIT_DISABLE_DMABUF_RENDERER=1"),
    false,
    "update-pkgbuild.sh must not hardcode WEBKIT_DISABLE_DMABUF_RENDERER=1"
  );
  assert.ok(pkgbuild.includes("__NV_DISABLE_EXPLICIT_SYNC"));
  assert.ok(updateScript.includes("__NV_DISABLE_EXPLICIT_SYNC"));
});
