import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useDeferredValue,
  useMemo,
  useCallback,
  type MutableRefObject,
  type ReactNode,
  type KeyboardEvent,
} from "react";
import { common, createLowlight } from "lowlight";
import { WrapText } from "lucide-react";
import type { FileCategory } from "../../types";
import {
  getLowlightLanguage,
  getFileCategoryLabel,
  normalizeLineEndings,
  restoreLineEndings,
  MAX_HIGHLIGHT_CHARS,
} from "../../utils/fileTypes";

const lowlight = createLowlight(common);

interface HastText {
  type: "text";
  value: string;
}

interface HastElement {
  type: "element";
  tagName: string;
  properties?: {
    className?: string[] | string;
  };
  children?: HastNode[];
}

type HastNode = HastText | HastElement | { type: string; children?: HastNode[] };

function renderHastNodes(nodes: HastNode[], keyPrefix: string): ReactNode[] {
  const result: ReactNode[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node.type === "text" && "value" in node) {
      result.push(node.value);
    } else if (node.type === "element" && "tagName" in node) {
      const rawClass = node.properties?.className;
      const className = Array.isArray(rawClass)
        ? rawClass.join(" ")
        : typeof rawClass === "string"
          ? rawClass
          : undefined;
      const children = node.children
        ? renderHastNodes(node.children, `${keyPrefix}-${i}`)
        : null;
      result.push(
        <span key={`${keyPrefix}-${i}`} className={className}>
          {children}
        </span>
      );
    }
  }
  return result;
}

function countLines(text: string): number {
  let lines = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines += 1;
    }
  }
  return lines;
}

function buildLineNumbersText(lineCount: number): string {
  const parts = new Array<string>(lineCount);
  for (let i = 0; i < lineCount; i += 1) {
    parts[i] = String(i + 1);
  }
  return parts.join("\n");
}

interface CodeTextEditorProps {
  fileKey: string;
  initialContent: string;
  fileName: string;
  extension: string | null;
  category: FileCategory;
  onContentChange: (content: string) => void;
  onDirty?: () => void;
  flushContentRef?: MutableRefObject<(() => string) | null>;
  onSave?: (content: string) => void;
}

export const CodeTextEditor = ({
  fileKey,
  initialContent,
  fileName,
  extension,
  category,
  onContentChange,
  onDirty,
  flushContentRef,
  onSave,
}: CodeTextEditorProps) => {
  const initialNormalized = normalizeLineEndings(initialContent);
  const [content, setContent] = useState(initialNormalized.normalized);
  const [usesCrlf, setUsesCrlf] = useState(initialNormalized.usesCrlf);
  const [wordWrap, setWordWrap] = useState(category === "text" || category === "markdown");

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLPreElement | null>(null);
  const rafIdRef = useRef<number | null>(null);

  const usesCrlfRef = useRef(initialNormalized.usesCrlf);
  const latestNormalizedRef = useRef(initialNormalized.normalized);
  const initialContentRef = useRef(initialContent);
  initialContentRef.current = initialContent;

  const onContentChangeRef = useRef(onContentChange);
  const onDirtyRef = useRef(onDirty);
  const onSaveRef = useRef(onSave);
  onContentChangeRef.current = onContentChange;
  onDirtyRef.current = onDirty;
  onSaveRef.current = onSave;

  // Reset buffer, EOL tracking, scroll position, and pending rAF when loading a new file
  useEffect(() => {
    const { normalized, usesCrlf: nextUsesCrlf } = normalizeLineEndings(initialContentRef.current);
    usesCrlfRef.current = nextUsesCrlf;
    latestNormalizedRef.current = normalized;
    setUsesCrlf(nextUsesCrlf);
    setContent(normalized);
    setWordWrap(category === "text" || category === "markdown");

    if (textareaRef.current) {
      textareaRef.current.scrollTop = 0;
      textareaRef.current.scrollLeft = 0;
    }
    if (highlightRef.current) {
      highlightRef.current.scrollTop = 0;
      highlightRef.current.scrollLeft = 0;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = 0;
    }

    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [fileKey, category]);

  const flushContent = useCallback((): string => {
    return restoreLineEndings(latestNormalizedRef.current, usesCrlfRef.current);
  }, []);

  useEffect(() => {
    if (flushContentRef) {
      flushContentRef.current = flushContent;
    }
    return () => {
      if (flushContentRef && flushContentRef.current === flushContent) {
        flushContentRef.current = null;
      }
    };
  }, [flushContentRef, flushContent]);

  const language = useMemo(() => {
    const candidate = getLowlightLanguage(extension, fileName);
    if (candidate && lowlight.registered(candidate)) {
      return candidate;
    }
    return null;
  }, [extension, fileName]);

  // Defer syntax highlighting so typing remains responsive even in medium/large files
  const deferredContent = useDeferredValue(content);
  const isHighlightSynced = deferredContent === content;
  const highlightActive = language !== null && deferredContent.length <= MAX_HIGHLIGHT_CHARS;

  const highlightedNodes = useMemo(() => {
    if (!highlightActive || !language) {
      return null;
    }
    try {
      const tree = lowlight.highlight(language, deferredContent);
      return renderHastNodes(tree.children as HastNode[], "hl");
    } catch {
      return null;
    }
  }, [highlightActive, language, deferredContent]);

  const lineCount = useMemo(() => countLines(content), [content]);
  const gutterText = useMemo(
    () => (wordWrap ? "" : buildLineNumbersText(lineCount)),
    [wordWrap, lineCount]
  );

  const handleChange = useCallback((nextNormalized: string) => {
    setContent(nextNormalized);
    latestNormalizedRef.current = nextNormalized;
    onDirtyRef.current?.();
    onContentChangeRef.current(restoreLineEndings(nextNormalized, usesCrlfRef.current));
  }, []);

  const handleScroll = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = ta.scrollTop;
      highlightRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  }, []);

  const useOverlay = highlightedNodes !== null && isHighlightSynced;

  // Keep newly mounted gutter or highlight overlay aligned with current scroll offset
  useLayoutEffect(() => {
    handleScroll();
  }, [wordWrap, useOverlay, handleScroll]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        onSaveRef.current?.(
          restoreLineEndings(latestNormalizedRef.current, usesCrlfRef.current)
        );
        return;
      }

      if (e.key === "Tab") {
        e.preventDefault();
        const ta = e.currentTarget;
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        const current = latestNormalizedRef.current;
        const indent = "  ";
        const updated = `${current.slice(0, start)}${indent}${current.slice(end)}`;
        handleChange(updated);

        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
        }
        rafIdRef.current = requestAnimationFrame(() => {
          rafIdRef.current = null;
          if (textareaRef.current) {
            textareaRef.current.selectionStart = start + indent.length;
            textareaRef.current.selectionEnd = start + indent.length;
          }
        });
      }
    },
    [handleChange]
  );

  const categoryLabel = getFileCategoryLabel(category, extension);
  const exceedsHighlightLimit = language !== null && content.length > MAX_HIGHLIGHT_CHARS;

  return (
    <div className="code-text-editor">
      <div className="code-text-toolbar">
        <div className="code-text-meta">
          <span className="file-type-badge">{categoryLabel}</span>
          <span>{lineCount} satır</span>
          <span>{content.length} karakter</span>
          <span>{usesCrlf ? "CRLF" : "LF"} · UTF-8</span>
          {exceedsHighlightLimit && (
            <span className="code-text-notice">Büyük dosya — hızlı düz metin modu</span>
          )}
        </div>
        <button
          type="button"
          className={`btn btn-sm ${wordWrap ? "btn-primary" : "btn-secondary"}`}
          onClick={() => setWordWrap((w) => !w)}
          title="Satır Kaydırmayı Aç/Kapat"
        >
          <WrapText size={14} />
          Satır Kaydır
        </button>
      </div>

      <div className={`code-text-surface ${wordWrap ? "is-wrapped" : "is-nowrap"}`}>
        {!wordWrap && (
          <pre ref={gutterRef} className="code-text-gutter" aria-hidden="true">
            {gutterText}
          </pre>
        )}

        <div className="code-text-stage">
          {useOverlay && (
            <pre
              ref={highlightRef}
              className="code-text-highlight"
              aria-hidden="true"
            >
              <code>
                {highlightedNodes}
                {content.endsWith("\n") ? "\n" : ""}
              </code>
            </pre>
          )}
          <textarea
            ref={textareaRef}
            className={`code-text-input ${useOverlay ? "has-highlight-overlay" : ""}`}
            value={content}
            onChange={(e) => handleChange(e.target.value)}
            onScroll={handleScroll}
            onKeyDown={handleKeyDown}
            spellCheck={category === "text"}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label={`${fileName} dosya içeriği`}
          />
        </div>
      </div>
    </div>
  );
};
