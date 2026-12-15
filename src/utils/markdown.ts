import { marked } from "marked";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import DOMPurify from "dompurify";

marked.setOptions({
  gfm: true,
  breaks: false,
});

/**
 * Converts a Markdown string into sanitized HTML compatible with Tiptap nodes
 * (including TaskList, Callout, Toggle, and fenced CodeBlock languages).
 */
export function markdownToHtml(markdown: string): string {
  if (!markdown || markdown.trim() === "") {
    return "<p></p>";
  }

  // Convert GitHub-style callouts (> [!NOTE] / > [!INFO]) into callout divs before parsing
  const preprocessed = markdown.replace(
    /^> \[!(?:NOTE|INFO|TIP|WARNING)\]\s*\n((?:> ?.*(?:\n|$))*)/gm,
    (_match, body: string) => {
      const inner = body
        .split("\n")
        .map((line) => line.replace(/^> ?/, ""))
        .join("\n")
        .trim();
      const innerHtml = marked.parse(inner, { async: false }) as string;
      return `<div data-type="callout">${innerHtml}</div>\n\n`;
    }
  );

  const rawHtml = marked.parse(preprocessed, { async: false }) as string;

  // Transform marked's GFM task lists into Tiptap's TaskList / TaskItem HTML structure
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");

  doc.querySelectorAll("ul").forEach((ul) => {
    const items = Array.from(ul.children).filter(
      (el) => el.tagName === "LI"
    ) as HTMLLIElement[];
    const hasCheckboxes = items.some((li) =>
      li.querySelector(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]')
    );

    if (!hasCheckboxes) return;

    ul.setAttribute("data-type", "taskList");
    items.forEach((li) => {
      const checkbox = li.querySelector(
        ':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]'
      ) as HTMLInputElement | null;
      if (!checkbox) return;

      const isChecked = checkbox.hasAttribute("checked");
      checkbox.remove();

      li.setAttribute("data-type", "taskItem");
      li.setAttribute("data-checked", isChecked ? "true" : "false");

      const content = li.innerHTML.trim();
      li.innerHTML = `<label><input type="checkbox" ${isChecked ? 'checked="checked"' : ""}><span></span></label><div>${
        content.startsWith("<p>") ? content : `<p>${content}</p>`
      }</div>`;
    });
  });

  // Normalize <details> into Tiptap toggle node markup
  doc.querySelectorAll("details").forEach((details) => {
    details.setAttribute("data-type", "toggle");
  });

  const sanitized = DOMPurify.sanitize(doc.body.innerHTML, {
    ADD_TAGS: ["details", "summary", "input", "mark"],
    ADD_ATTR: [
      "data-type",
      "data-checked",
      "data-language",
      "open",
      "type",
      "checked",
      "class",
      "target",
      "rel",
    ],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):)/i,
    FORBID_ATTR: ["onclick", "onerror", "onload", "onmouseover"],
  });

  return sanitized || "<p></p>";
}

function createTurndownService(): TurndownService {
  const service = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
    strongDelimiter: "**",
  });

  service.use(gfm);

  // Tiptap TaskList
  service.addRule("tiptapTaskList", {
    filter: (node) =>
      node.nodeName === "UL" &&
      (node as HTMLElement).getAttribute("data-type") === "taskList",
    replacement: (content) => `\n${content.trim()}\n\n`,
  });

  // Tiptap TaskItem
  service.addRule("tiptapTaskItem", {
    filter: (node) =>
      node.nodeName === "LI" &&
      (node as HTMLElement).getAttribute("data-type") === "taskItem",
    replacement: (content, node) => {
      const checked =
        (node as HTMLElement).getAttribute("data-checked") === "true";
      const clean = content.replace(/^\n+|\n+$/g, "").replace(/\n/g, "\n  ");
      return `- [${checked ? "x" : " "}] ${clean}\n`;
    },
  });

  // Tiptap Callout -> GitHub-style alert blockquote
  service.addRule("tiptapCallout", {
    filter: (node) =>
      node.nodeName === "DIV" &&
      (node as HTMLElement).getAttribute("data-type") === "callout",
    replacement: (content) => {
      const lines = content
        .trim()
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      return `\n> [!NOTE]\n${lines}\n\n`;
    },
  });

  // Tiptap Toggle -> <details><summary>...</summary>...</details>
  service.addRule("tiptapToggle", {
    filter: (node) =>
      node.nodeName === "DETAILS" ||
      (node.nodeName === "DIV" &&
        (node as HTMLElement).getAttribute("data-type") === "toggle"),
    replacement: (_content, node) => {
      const el = node as HTMLElement;
      const summaryEl = el.querySelector("summary");
      const title = summaryEl?.textContent?.trim() || "Açılır Blok";

      const clone = el.cloneNode(true) as HTMLElement;
      clone.querySelector("summary")?.remove();
      const bodyMd = service.turndown(clone.innerHTML).trim();

      return `\n<details>\n<summary>${title}</summary>\n\n${bodyMd}\n</details>\n\n`;
    },
  });

  // Preserve language class on fenced code blocks
  service.addRule("fencedCodeBlockWithLanguage", {
    filter: (node) =>
      node.nodeName === "PRE" &&
      node.firstChild !== null &&
      node.firstChild.nodeName === "CODE",
    replacement: (_content, node) => {
      const codeEl = node.firstChild as HTMLElement;
      const className = codeEl.getAttribute("class") || "";
      const langMatch = className.match(/language-([a-zA-Z0-9_-]+)/);
      const rawLang = langMatch ? langMatch[1] : "";
      const lang = rawLang === "plaintext" || rawLang === "text" ? "" : rawLang;
      const code = codeEl.textContent || "";
      return `\n\`\`\`${lang}\n${code.replace(/\n$/, "")}\n\`\`\`\n\n`;
    },
  });

  // Highlight mark
  service.addRule("highlight", {
    filter: "mark",
    replacement: (content) => `<mark>${content}</mark>`,
  });

  return service;
}

const turndownService = createTurndownService();

/**
 * Converts Tiptap editor HTML back into clean Markdown.
 */
export function htmlToMarkdown(html: string): string {
  if (!html || html === "<p></p>") {
    return "";
  }
  return turndownService.turndown(html).trim() + "\n";
}
