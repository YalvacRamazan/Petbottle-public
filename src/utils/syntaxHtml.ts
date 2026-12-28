export interface HastTextNode {
  type: "text";
  value: string;
}

export interface HastElementNode {
  type: "element";
  tagName: string;
  properties?: {
    className?: string[] | string;
  };
  children?: HastSyntaxNode[];
}

export type HastSyntaxNode =
  | HastTextNode
  | HastElementNode
  | { type: string; children?: HastSyntaxNode[] };

// Files up to this threshold highlight synchronously on the same frame as keystrokes
// (typically 1-6ms) for zero typing flicker. Larger files debounce highlight cleanly
// after typing pauses instead of flashing on every keypress.
export const SYNC_HIGHLIGHT_CHARS = 12_000;
export const LARGE_HIGHLIGHT_DEBOUNCE_MS = 180;

const SAFE_CLASS_TOKEN_RE = /^[a-zA-Z0-9_-]+$/;

export function escapeSyntaxHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return ch;
    }
  });
}

function sanitizeClassName(rawClass: string[] | string | undefined): string {
  if (!rawClass) return "";
  const tokens = Array.isArray(rawClass) ? rawClass : rawClass.split(/\s+/);
  const safe: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token && SAFE_CLASS_TOKEN_RE.test(token)) {
      safe.push(token);
    }
  }
  return safe.join(" ");
}

/**
 * Serializes a lowlight HAST tree into XSS-safe HTML containing only escaped text
 * and `<span class="...">` elements with strictly validated class tokens.
 * Writing this once to a `<code>` element avoids reconciling thousands of React
 * Fiber `<span>` nodes on every keystroke.
 */
export function hastToSafeHtml(nodes: HastSyntaxNode[]): string {
  const out: string[] = [];

  const visit = (list: HastSyntaxNode[]) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (node.type === "text" && "value" in node) {
        out.push(escapeSyntaxHtml(node.value));
      } else if (node.type === "element" && "tagName" in node) {
        const cls = sanitizeClassName(node.properties?.className);
        if (cls) {
          out.push(`<span class="${cls}">`);
          if (node.children) visit(node.children);
          out.push("</span>");
        } else if (node.children) {
          visit(node.children);
        }
      }
    }
  };

  visit(nodes);
  return out.join("");
}
