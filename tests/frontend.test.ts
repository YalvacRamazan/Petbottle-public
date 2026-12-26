import test from "node:test";
import assert from "node:assert/strict";
import domino from "@mixmark-io/domino";

import { markdownToHtml, htmlToMarkdown } from "../src/utils/markdown.ts";
import { stepCyclicIndex, waitForBufferDrain } from "../src/utils/editorHelpers.ts";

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
