import {
  memo,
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
import { WrapText } from "lucide-react";
import type { FileCategory } from "../../types";
import {
  getLowlightLanguage,
  getFileCategoryLabel,
  normalizeLineEndings,
  restoreLineEndings,
  MAX_HIGHLIGHT_CHARS,
} from "../../utils/fileTypes";
import { lowlight, ensureLowlightLanguage } from "../../utils/lowlight";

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
  onContentChange?: (content: string) => void;
  onDirty?: () => void;
  flushContentRef?: MutableRefObject<(() => string) | null>;
  onSave?: (content: string) => void;
}

export const CodeTextEditor = memo(({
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
  // Lazy-init ONCE on mount instead of re-running normalizeLineEndings on every render
  const [initialNormalized] = useState(() => normalizeLineEndings(initialContent));
  const [content, setContent] = useState(initialNormalized.normalized);
  const [usesCrlf, setUsesCrlf] = useState(initialNormalized.usesCrlf);
  const [wordWrap, setWordWrap] = useState(category === "text" || category === "markdown");
  const [loadedLanguage, setLoadedLanguage] = useState<string | null>(() => {
    const candidate = getLowlightLanguage(extension, fileName);
    return candidate && lowlight.registered(candidate) ? candidate : null;
  });

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLPreElement | null>(null);
  const tabRafIdRef = useRef<number | null>(null);
  const scrollRafIdRef = useRef<number | null>(null);
  const loadedFileKeyRef = useRef(fileKey);

  const usesCrlfRef = useRef(initialNormalized.usesCrlf);
  const latestNormalizedRef = useRef(initialNormalized.normalized);
  const isDirtyLocalRef = useRef(false);
  const initialContentRef = useRef(initialContent);
  initialContentRef.current = initialContent;

  const onContentChangeRef = useRef(onContentChange);
  const onDirtyRef = useRef(onDirty);
  const onSaveRef = useRef(onSave);
  onContentChangeRef.current = onContentChange;
  onDirtyRef.current = onDirty;
  onSaveRef.current = onSave;

  // Reset buffer, EOL tracking, and scroll position only when fileKey actually changes
  useEffect(() => {
    if (loadedFileKeyRef.current === fileKey) return;
    loadedFileKeyRef.current = fileKey;

    const { normalized, usesCrlf: nextUsesCrlf } = normalizeLineEndings(initialContentRef.current);
    usesCrlfRef.current = nextUsesCrlf;
    latestNormalizedRef.current = normalized;
    isDirtyLocalRef.current = false;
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
  }, [fileKey, category]);

  // Cancel any pending rAFs on unmount
  useEffect(() => {
    return () => {
      if (tabRafIdRef.current !== null) {
        cancelAnimationFrame(tabRafIdRef.current);
        tabRafIdRef.current = null;
      }
      if (scrollRafIdRef.current !== null) {
        cancelAnimationFrame(scrollRafIdRef.current);
        scrollRafIdRef.current = null;
      }
    };
  }, []);

  // Load non-core lowlight grammars lazily on demand
  const languageCandidate = useMemo(
    () => getLowlightLanguage(extension, fileName),
    [extension, fileName]
  );

  useEffect(() => {
    if (!languageCandidate) {
      setLoadedLanguage(null);
      return;
    }
    if (lowlight.registered(languageCandidate)) {
      setLoadedLanguage(languageCandidate);
      return;
    }

    let cancelled = false;
    setLoadedLanguage(null);
    ensureLowlightLanguage(languageCandidate).then((ready) => {
      if (!cancelled && ready) {
        setLoadedLanguage(languageCandidate);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [languageCandidate]);

  const flushContent = useCallback((): string => {
    const restored = restoreLineEndings(latestNormalizedRef.current, usesCrlfRef.current);
    if (isDirtyLocalRef.current) {
      isDirtyLocalRef.current = false;
      onContentChangeRef.current?.(restored);
    }
    return restored;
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

  // Defer syntax highlighting and line counting so urgent keystrokes stay O(1)
  const deferredContent = useDeferredValue(content);
  const isSynced = deferredContent === content;
  const highlightActive = loadedLanguage !== null && deferredContent.length <= MAX_HIGHLIGHT_CHARS;

  const highlightedNodes = useMemo(() => {
    if (!highlightActive || !loadedLanguage) {
      return null;
    }
    try {
      const tree = lowlight.highlight(loadedLanguage, deferredContent);
      return renderHastNodes(tree.children as HastNode[], "hl");
    } catch {
      return null;
    }
  }, [highlightActive, loadedLanguage, deferredContent]);

  const lineCount = useMemo(() => countLines(deferredContent), [deferredContent]);
  const gutterText = useMemo(
    () => (wordWrap ? "" : buildLineNumbersText(lineCount)),
    [wordWrap, lineCount]
  );

  // Defer CRLF restoration to flushContent/save instead of regex-replacing whole file per keystroke
  const handleChange = useCallback((nextNormalized: string) => {
    setContent(nextNormalized);
    latestNormalizedRef.current = nextNormalized;
    if (!isDirtyLocalRef.current) {
      isDirtyLocalRef.current = true;
      onDirtyRef.current?.();
    }
  }, []);

  const syncScrollPositions = useCallback(() => {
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

  // Coalesce high-frequency scroll events into at most one DOM write per animation frame
  const handleScroll = useCallback(() => {
    if (scrollRafIdRef.current !== null) return;
    scrollRafIdRef.current = requestAnimationFrame(() => {
      scrollRafIdRef.current = null;
      syncScrollPositions();
    });
  }, [syncScrollPositions]);

  // Keep <pre> overlay mounted (no DOM unmount/remount churn), hide it visually while deferred
  // highlighting catches up, and always re-sync scroll after deferred height updates.
  const useOverlay = highlightedNodes !== null;
  const showOverlay = useOverlay && isSynced;

  useLayoutEffect(() => {
    syncScrollPositions();
  }, [wordWrap, useOverlay, highlightedNodes, gutterText, syncScrollPositions]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        onSaveRef.current?.(flushContent());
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

        if (tabRafIdRef.current !== null) {
          cancelAnimationFrame(tabRafIdRef.current);
        }
        tabRafIdRef.current = requestAnimationFrame(() => {
          tabRafIdRef.current = null;
          if (textareaRef.current) {
            textareaRef.current.selectionStart = start + indent.length;
            textareaRef.current.selectionEnd = start + indent.length;
          }
        });
      }
    },
    [handleChange, flushContent]
  );

  const categoryLabel = getFileCategoryLabel(category, extension);
  const exceedsHighlightLimit = languageCandidate !== null && content.length > MAX_HIGHLIGHT_CHARS;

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
              style={{ visibility: isSynced ? "visible" : "hidden" }}
              aria-hidden="true"
            >
              <code>
                {highlightedNodes}
                {deferredContent.endsWith("\n") ? "\n" : ""}
              </code>
            </pre>
          )}
          <textarea
            ref={textareaRef}
            className={`code-text-input ${showOverlay ? "has-highlight-overlay" : ""}`}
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
});
