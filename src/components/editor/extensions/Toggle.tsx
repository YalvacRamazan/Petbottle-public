import { Node, mergeAttributes } from "@tiptap/core";
import {
  ReactNodeViewRenderer,
  NodeViewWrapper,
  NodeViewContent,
  type NodeViewProps,
} from "@tiptap/react";
import { ChevronRight } from "lucide-react";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    toggle: {
      setToggle: (summary?: string) => ReturnType;
    };
  }
}

const ToggleView = ({ node, updateAttributes, editor, getPos }: NodeViewProps) => {
  const isOpen = node.attrs.open !== false;
  const summary = (node.attrs.summary as string) ?? "";

  return (
    <NodeViewWrapper
      className={`block-toggle ${isOpen ? "open" : ""}`}
      data-type="toggle"
      data-open={isOpen ? "true" : "false"}
    >
      <div className="toggle-header" contentEditable={false}>
        <button
          type="button"
          className="toggle-icon-btn"
          onClick={() => updateAttributes({ open: !isOpen })}
          aria-expanded={isOpen}
          title={isOpen ? "Daralt" : "Genişlet"}
        >
          <ChevronRight size={16} className="toggle-icon" />
        </button>
        <input
          type="text"
          className="toggle-summary-input"
          value={summary}
          placeholder="Açılır blok başlığı..."
          onChange={(e) => updateAttributes({ summary: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (!isOpen) updateAttributes({ open: true });
              const pos = typeof getPos === "function" ? getPos() : null;
              if (typeof pos === "number") {
                requestAnimationFrame(() => {
                  editor.commands.focus(pos + 2);
                });
              }
            }
          }}
        />
      </div>
      <div className="toggle-content-wrapper">
        <div className="toggle-content-inner">
          <NodeViewContent className="toggle-body" />
        </div>
      </div>
    </NodeViewWrapper>
  );
};

export const Toggle = Node.create({
  name: "toggle",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      summary: {
        default: "Açılır Blok",
        parseHTML: (element) =>
          element.querySelector("summary")?.textContent?.trim() || "Açılır Blok",
      },
      open: {
        default: true,
        parseHTML: (element) => element.hasAttribute("open") || element.getAttribute("data-open") !== "false",
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "details",
        contentElement: (node) => {
          const el = node as HTMLElement;
          const wrapper = document.createElement("div");
          Array.from(el.childNodes).forEach((child) => {
            if (child.nodeName !== "SUMMARY") {
              wrapper.appendChild(child.cloneNode(true));
            }
          });
          if (!wrapper.innerHTML.trim()) {
            wrapper.innerHTML = "<p></p>";
          }
          return wrapper;
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "details",
      mergeAttributes(HTMLAttributes, {
        "data-type": "toggle",
        ...(node.attrs.open ? { open: "open" } : {}),
      }),
      ["summary", {}, node.attrs.summary || "Açılır Blok"],
      ["div", {}, 0],
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ToggleView);
  },

  addCommands() {
    return {
      setToggle:
        (summary = "Açılır Blok") =>
        ({ commands }) =>
          commands.insertContent({
            type: this.name,
            attrs: { summary, open: true },
            content: [{ type: "paragraph" }],
          }),
    };
  },
});
