import { memo, useState, useEffect, useRef, useCallback } from "react";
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

const SUMMARY_COMMIT_DEBOUNCE_MS = 250;

const ToggleView = memo(({ node, updateAttributes, editor, getPos }: NodeViewProps) => {
  const isOpen = node.attrs.open !== false;
  const attrSummary = (node.attrs.summary as string) ?? "";
  const [localSummary, setLocalSummary] = useState(attrSummary);
  const localSummaryRef = useRef(localSummary);
  const attrSummaryRef = useRef(attrSummary);
  const updateAttributesRef = useRef(updateAttributes);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  localSummaryRef.current = localSummary;
  attrSummaryRef.current = attrSummary;
  updateAttributesRef.current = updateAttributes;

  // Keep local state in sync when attrs change externally (e.g. undo/redo or doc load)
  useEffect(() => {
    setLocalSummary(attrSummary);
  }, [attrSummary]);

  const commitSummary = useCallback((nextValue?: string) => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const value = nextValue ?? localSummaryRef.current;
    if (value !== attrSummaryRef.current) {
      updateAttributesRef.current({ summary: value });
    }
  }, []);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, []);

  const handleSummaryChange = useCallback((next: string) => {
    setLocalSummary(next);
    localSummaryRef.current = next;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      if (localSummaryRef.current !== attrSummaryRef.current) {
        updateAttributesRef.current({ summary: localSummaryRef.current });
      }
    }, SUMMARY_COMMIT_DEBOUNCE_MS);
  }, []);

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
          value={localSummary}
          placeholder="Açılır blok başlığı..."
          onChange={(e) => handleSummaryChange(e.target.value)}
          onBlur={() => commitSummary()}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
              commitSummary();
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              commitSummary();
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
});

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
