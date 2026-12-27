import { marked } from "marked";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import DOMPurify from "dompurify";

marked.setOptions({
  gfm: true,
  breaks: false,
});

const CALLOUT_MARKER_REGEX =
  /^\s*\[!(?:NOTE|INFO|TIP|WARNING)\](?:[ \t]*\r?\n?|[ \t]+|$)/i;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export interface MarkdownToHtmlOptions {
  parseDom?: (html: string) => Document;
  sanitize?: (html: string) => string;
}

/**
 * Converts a Markdown string into sanitized HTML compatible with Tiptap nodes
 * (including TaskList, Callout, Toggle, and fenced CodeBlock languages).
 */
export function markdownToHtml(
  markdown: string,
  options?: MarkdownToHtmlOptions
): string {
  if (!markdown || markdown.trim() === "") {
    return "<p></p>";
  }

  const rawHtml = marked.parse(markdown, { async: false }) as string;

  const parseDom =
    options?.parseDom ??
    ((html: string) => new DOMParser().parseFromString(html, "text/html"));
  const doc = parseDom(rawHtml);

  // Convert GitHub-style callouts (> [!NOTE] / > [!INFO] / > [!TIP] / > [!WARNING])
  // on the parsed DOM so fenced code blocks containing alert syntax stay untouched.
  Array.from(doc.querySelectorAll("blockquote")).forEach((blockquote) => {
    const firstChild = blockquote.firstElementChild;
    if (!firstChild || firstChild.tagName !== "P") return;

    const firstText = firstChild.textContent || "";
    if (!CALLOUT_MARKER_REGEX.test(firstText)) return;

    const strippedHtml = firstChild.innerHTML.replace(CALLOUT_MARKER_REGEX, "");
    if (strippedHtml.trim() === "") {
      firstChild.remove();
    } else {
      firstChild.innerHTML = strippedHtml.trimStart();
    }

    const calloutDiv = doc.createElement("div");
    calloutDiv.setAttribute("data-type", "callout");
    while (blockquote.firstChild) {
      calloutDiv.appendChild(blockquote.firstChild);
    }
    if (!calloutDiv.innerHTML.trim()) {
      calloutDiv.innerHTML = "<p></p>";
    }
    blockquote.parentNode?.replaceChild(calloutDiv, blockquote);
  });

  // Transform marked's GFM task lists into Tiptap's TaskList / TaskItem HTML structure
  Array.from(doc.querySelectorAll("ul")).forEach((ul) => {
    const items = Array.from(ul.children).filter(
      (el) => el.tagName === "LI"
    ) as HTMLLIElement[];

    const findDirectCheckbox = (li: HTMLLIElement): HTMLInputElement | null => {
      for (const child of Array.from(li.children)) {
        if (
          child.tagName === "INPUT" &&
          child.getAttribute("type") === "checkbox"
        ) {
          return child as HTMLInputElement;
        }
        if (child.tagName === "P") {
          for (const nested of Array.from(child.children)) {
            if (
              nested.tagName === "INPUT" &&
              nested.getAttribute("type") === "checkbox"
            ) {
              return nested as HTMLInputElement;
            }
          }
        }
      }
      return null;
    };

    const hasCheckboxes = items.some((li) => findDirectCheckbox(li) !== null);
    if (!hasCheckboxes) return;

    ul.setAttribute("data-type", "taskList");
    items.forEach((li) => {
      const checkbox = findDirectCheckbox(li);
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
  Array.from(doc.querySelectorAll("details")).forEach((details) => {
    details.setAttribute("data-type", "toggle");
  });

  const sanitize =
    options?.sanitize ??
    ((html: string) =>
      DOMPurify.sanitize(html, {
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
      }));

  const sanitized = sanitize(doc.body.innerHTML);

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

  // Suppress summary text inside toggle body; tiptapToggle rule emits it escaped
  service.addRule("tiptapToggleSummary", {
    filter: (node) =>
      node.nodeName === "SUMMARY" &&
      (node.parentElement?.nodeName === "DETAILS" ||
        node.parentElement?.getAttribute("data-type") === "toggle"),
    replacement: () => "",
  });

  // Tiptap Toggle -> <details><summary>...</summary>...</details>
  service.addRule("tiptapToggle", {
    filter: (node) =>
      node.nodeName === "DETAILS" ||
      (node.nodeName === "DIV" &&
        (node as HTMLElement).getAttribute("data-type") === "toggle"),
    replacement: (content, node) => {
      const el = node as HTMLElement;
      const summaryEl = Array.from(el.children).find(
        (child) => child.nodeName === "SUMMARY"
      );
      const title = escapeHtml(summaryEl?.textContent?.trim() || "Açılır Blok");
      const bodyMd = content.trim();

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
      // Fence must be longer than any backtick run inside the code, otherwise
      // an inner ``` closes the block early and corrupts the document.
      const longestRun = (code.match(/`+/g) ?? []).reduce(
        (max, run) => Math.max(max, run.length),
        0
      );
      const fence = "`".repeat(Math.max(3, longestRun + 1));
      return `\n${fence}${lang}\n${code.replace(/\n$/, "")}\n${fence}\n\n`;
    },
  });

  // Highlight mark
  service.addRule("highlight", {
    filter: "mark",
    replacement: (content) => `<mark>${content}</mark>`,
  });

  return service;
}

let turndownServiceInstance: TurndownService | null = null;

function getTurndownService(): TurndownService {
  if (!turndownServiceInstance) {
    turndownServiceInstance = createTurndownService();
  }
  return turndownServiceInstance;
}

/**
 * Converts Tiptap editor HTML back into clean Markdown.
 */
export function htmlToMarkdown(html: string): string {
  if (!html || html === "<p></p>") {
    return "";
  }
  return getTurndownService().turndown(html).trim() + "\n";
}
