import {
  memo,
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  type MutableRefObject,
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
import {
  hastToSafeHtml,
  SYNC_HIGHLIGHT_CHARS,
  LARGE_HIGHLIGHT_DEBOUNCE_MS,
  type HastSyntaxNode,
} from "../../utils/syntaxHtml";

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
  const [overlayReady, setOverlayReady] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const highlightCodeRef = useRef<HTMLElement | null>(null);
  const gutterRef = useRef<HTMLPreElement | null>(null);
  const tabRafIdRef = useRef<number | null>(null);
  const highlightDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedFileKeyRef = useRef(fileKey);
  const lastHighlightedRef = useRef<{ lang: string | null; text: string } | null>(null);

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

    if (highlightDebounceRef.current) {
      clearTimeout(highlightDebounceRef.current);
      highlightDebounceRef.current = null;
    }

    const { normalized, usesCrlf: nextUsesCrlf } = normalizeLineEndings(initialContentRef.current);
    usesCrlfRef.current = nextUsesCrlf;
    latestNormalizedRef.current = normalized;
    isDirtyLocalRef.current = false;
    lastHighlightedRef.current = null;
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

  // Cancel any pending timers/rAFs on unmount
  useEffect(() => {
    return () => {
      if (tabRafIdRef.current !== null) {
        cancelAnimationFrame(tabRafIdRef.current);
        tabRafIdRef.current = null;
      }
      if (highlightDebounceRef.current) {
        clearTimeout(highlightDebounceRef.current);
        highlightDebounceRef.current = null;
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

  const canHighlight =
    loadedLanguage !== null && content.length <= MAX_HIGHLIGHT_CHARS;

  const paintHighlightNow = useCallback(
    (lang: string, text: string): boolean => {
      const codeEl = highlightCodeRef.current;
      if (!codeEl) return false;
      try {
        const tree = lowlight.highlight(lang, text);
        const safeHtml = hastToSafeHtml(tree.children as HastSyntaxNode[]);
        codeEl.innerHTML = text.endsWith("\n") ? `${safeHtml}\n` : safeHtml;
        lastHighlightedRef.current = { lang, text };
        syncScrollPositions();
        return true;
      } catch {
        codeEl.textContent = "";
        lastHighlightedRef.current = null;
        return false;
      }
    },
    [syncScrollPositions]
  );

  // Direct DOM highlight update (zero React Fiber <span> tree reconciliation).
  // - Files <= 12 KB highlight synchronously on the same frame: ZERO typing flicker.
  // - Larger files (12 KB - 50 KB) highlight immediately on open/language switch,
  //   and debounce cleanly after a typing burst without flashing every single keystroke.
  useLayoutEffect(() => {
    if (highlightDebounceRef.current) {
      clearTimeout(highlightDebounceRef.current);
      highlightDebounceRef.current = null;
    }

    if (!canHighlight || !loadedLanguage) {
      if (highlightCodeRef.current) {
        highlightCodeRef.current.textContent = "";
      }
      lastHighlightedRef.current = null;
      setOverlayReady(false);
      return;
    }

    const prev = lastHighlightedRef.current;
    if (prev && prev.lang === loadedLanguage && prev.text === content) {
      setOverlayReady(true);
      syncScrollPositions();
      return;
    }

    const isInitialForFileOrLang = !prev || prev.lang !== loadedLanguage;
    if (isInitialForFileOrLang || content.length <= SYNC_HIGHLIGHT_CHARS) {
      const ok = paintHighlightNow(loadedLanguage, content);
      setOverlayReady(ok);
      return;
    }

    // Large file edit: stay in crisp plain textarea mode until typing pauses,
    // avoiding per-keystroke monochrome/color flicker and main-thread stalls.
    setOverlayReady(false);
    const langSnapshot = loadedLanguage;
    const textSnapshot = content;
    highlightDebounceRef.current = setTimeout(() => {
      highlightDebounceRef.current = null;
      const ok = paintHighlightNow(langSnapshot, textSnapshot);
      setOverlayReady(ok);
    }, LARGE_HIGHLIGHT_DEBOUNCE_MS);
  }, [canHighlight, loadedLanguage, content, paintHighlightNow, syncScrollPositions]);

  const lineCount = useMemo(() => countLines(content), [content]);
  const gutterText = useMemo(
    () => (wordWrap ? "" : buildLineNumbersText(lineCount)),
    [wordWrap, lineCount]
  );

  // Re-sync scroll when toggling wordWrap or line count changes
  useLayoutEffect(() => {
    syncScrollPositions();
  }, [wordWrap, lineCount, syncScrollPositions]);

  // Defer CRLF restoration to flushContent/save instead of regex-replacing whole file per keystroke
  const handleChange = useCallback((nextNormalized: string) => {
    setContent(nextNormalized);
    latestNormalizedRef.current = nextNormalized;
    if (!isDirtyLocalRef.current) {
      isDirtyLocalRef.current = true;
      onDirtyRef.current?.();
    }
  }, []);

  // Synchronous scroll sync keeps textarea, syntax overlay, and gutter locked on the exact same frame
  const handleScroll = useCallback(() => {
    syncScrollPositions();
  }, [syncScrollPositions]);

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
          <pre
            ref={highlightRef}
            className="code-text-highlight"
            style={{ visibility: overlayReady ? "visible" : "hidden" }}
            aria-hidden="true"
          >
            <code ref={highlightCodeRef} />
          </pre>
          <textarea
            ref={textareaRef}
            className={`code-text-input ${overlayReady ? "has-highlight-overlay" : ""}`}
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
