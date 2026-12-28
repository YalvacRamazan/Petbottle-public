import { memo, useEffect, useRef } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { createPortal } from "react-dom";
import {
  DEFAULT_SIDEBAR_WIDTH,
  DEFAULT_TOPBAR_HEIGHT,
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
} from "../../utils/layoutResize";

function readCssPxVar(name: string): number | null {
  const raw = document.documentElement.style.getPropertyValue(name).trim();
  if (!raw) return null;
  return parseStoredNumber(raw.endsWith("px") ? raw.slice(0, -2) : raw);
}

export const SidebarResizeHandle = memo(() => {
  const handleRef = useRef<HTMLDivElement | null>(null);
  const guideRef = useRef<HTMLDivElement | null>(null);
  const widthRef = useRef<number>(DEFAULT_SIDEBAR_WIDTH);
  const pendingWidthRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
  } | null>(null);

  const setGuidePosition = (width: number | null) => {
    const guide = guideRef.current;
    if (!guide) return;
    if (width === null) {
      guide.classList.remove("visible");
      return;
    }
    guide.style.transform = `translate3d(${width}px, 0, 0)`;
    guide.classList.add("visible");
  };

  const applyWidth = (nextWidth: number, viewportWidth?: number): number => {
    const vw = viewportWidth ?? window.innerWidth;
    const max = getMaxSidebarWidth(vw);
    const clamped = clampSidebarWidth(nextWidth, vw);
    widthRef.current = clamped;
    document.documentElement.style.setProperty("--sidebar-width", `${clamped}px`);
    const el = handleRef.current;
    if (el) {
      el.setAttribute("aria-valuenow", String(clamped));
      el.setAttribute("aria-valuemax", String(max));
    }
    return clamped;
  };

  useEffect(() => {
    const cssWidth = readCssPxVar("--sidebar-width");
    const initial =
      cssWidth !== null
        ? clampSidebarWidth(cssWidth, window.innerWidth)
        : readStoredSidebarWidth(window.localStorage, window.innerWidth);
    applyWidth(initial, window.innerWidth);

    let resizeRafId: number | null = null;
    const handleWindowResize = () => {
      if (resizeRafId !== null) return;
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = null;
        applyWidth(widthRef.current, window.innerWidth);
      });
    };

    window.addEventListener("resize", handleWindowResize, { passive: true });
    return () => {
      window.removeEventListener("resize", handleWindowResize);
      if (resizeRafId !== null) cancelAnimationFrame(resizeRafId);
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      dragRef.current = null;
      pendingWidthRef.current = null;
      setGuidePosition(null);
      document.body.classList.remove("is-resizing-x");
    };
  }, []);

  const finishDrag = (el: HTMLDivElement, pointerId: number, persist: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== pointerId) return;
    dragRef.current = null;

    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }

    setGuidePosition(null);

    let finalWidth = widthRef.current;
    if (persist && pendingWidthRef.current !== null) {
      finalWidth = applyWidth(pendingWidthRef.current);
    }
    pendingWidthRef.current = null;

    try {
      if (el.hasPointerCapture(pointerId)) {
        el.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore release errors when pointer capture was already lost
    }

    document.body.classList.remove("is-resizing-x");
    el.classList.remove("active");

    if (persist) {
      writeStoredDimension(window.localStorage, SIDEBAR_WIDTH_STORAGE_KEY, finalWidth);
    }
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const startWidth = clampSidebarWidth(widthRef.current, window.innerWidth);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startWidth,
    };
    pendingWidthRef.current = startWidth;

    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Fallback gracefully if synthetic event has no active pointer
    }

    document.body.classList.add("is-resizing-x");
    el.classList.add("active");
    setGuidePosition(startWidth);
  };

  // Update only the GPU-composited guide line while dragging (zero :root style invalidation
  // and zero 60fps reflow of Tiptap/CodeTextEditor/PDF iframe); commit layout once on pointerup.
  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    pendingWidthRef.current = clampSidebarWidth(
      drag.startWidth + (e.clientX - drag.startX),
      window.innerWidth
    );

    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        if (pendingWidthRef.current !== null) {
          setGuidePosition(pendingWidthRef.current);
        }
      });
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    finishDrag(e.currentTarget, e.pointerId, true);
  };

  const handlePointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    finishDrag(e.currentTarget, e.pointerId, false);
  };

  const handleLostPointerCapture = (e: PointerEvent<HTMLDivElement>) => {
    finishDrag(e.currentTarget, e.pointerId, true);
  };

  const handleDoubleClick = () => {
    const reset = applyWidth(DEFAULT_SIDEBAR_WIDTH);
    writeStoredDimension(window.localStorage, SIDEBAR_WIDTH_STORAGE_KEY, reset);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = resolveSidebarKeyboardWidth(
      widthRef.current,
      e.key,
      e.shiftKey,
      window.innerWidth
    );
    if (next === null) return;
    e.preventDefault();
    const applied = applyWidth(next);
    writeStoredDimension(window.localStorage, SIDEBAR_WIDTH_STORAGE_KEY, applied);
  };

  return (
    <>
      <div
        ref={handleRef}
        className="sidebar-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Yan menü genişliğini ayarla"
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={getMaxSidebarWidth(
          typeof window !== "undefined" ? window.innerWidth : undefined
        )}
        aria-valuenow={DEFAULT_SIDEBAR_WIDTH}
        tabIndex={0}
        title="Sürükleyerek genişliği ayarla (sıfırlamak için çift tıkla)"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
      />
      {typeof document !== "undefined"
        ? createPortal(
            <div ref={guideRef} className="resize-guide-x" aria-hidden="true" />,
            document.body
          )
        : null}
    </>
  );
});

export const TopbarResizeHandle = memo(() => {
  const handleRef = useRef<HTMLDivElement | null>(null);
  const guideRef = useRef<HTMLDivElement | null>(null);
  const heightRef = useRef<number>(DEFAULT_TOPBAR_HEIGHT);
  const pendingHeightRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
    topbarTop: number;
  } | null>(null);

  const setGuidePosition = (height: number | null, topbarTop = 10) => {
    const guide = guideRef.current;
    if (!guide) return;
    if (height === null) {
      guide.classList.remove("visible");
      return;
    }
    guide.style.transform = `translate3d(0, ${Math.round(topbarTop + height)}px, 0)`;
    guide.classList.add("visible");
  };

  const applyHeight = (nextHeight: number): number => {
    const clamped = clampTopbarHeight(nextHeight);
    heightRef.current = clamped;
    document.documentElement.style.setProperty("--topbar-height", `${clamped}px`);
    const el = handleRef.current;
    if (el) {
      el.setAttribute("aria-valuenow", String(clamped));
    }
    return clamped;
  };

  useEffect(() => {
    const cssHeight = readCssPxVar("--topbar-height");
    const initial =
      cssHeight !== null
        ? clampTopbarHeight(cssHeight)
        : readStoredTopbarHeight(window.localStorage);
    applyHeight(initial);

    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      dragRef.current = null;
      pendingHeightRef.current = null;
      setGuidePosition(null);
      document.body.classList.remove("is-resizing-y");
    };
  }, []);

  const finishDrag = (el: HTMLDivElement, pointerId: number, persist: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== pointerId) return;
    dragRef.current = null;

    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }

    setGuidePosition(null);

    let finalHeight = heightRef.current;
    if (persist && pendingHeightRef.current !== null) {
      finalHeight = applyHeight(pendingHeightRef.current);
    }
    pendingHeightRef.current = null;

    try {
      if (el.hasPointerCapture(pointerId)) {
        el.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore release errors when pointer capture was already lost
    }

    document.body.classList.remove("is-resizing-y");
    el.classList.remove("active");

    if (persist) {
      writeStoredDimension(window.localStorage, TOPBAR_HEIGHT_STORAGE_KEY, finalHeight);
    }
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const startHeight = clampTopbarHeight(heightRef.current);
    const parentTop = el.parentElement?.getBoundingClientRect().top ?? 10;
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startHeight,
      topbarTop: parentTop,
    };
    pendingHeightRef.current = startHeight;

    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Fallback gracefully if synthetic event has no active pointer
    }

    document.body.classList.add("is-resizing-y");
    el.classList.add("active");
    setGuidePosition(startHeight, parentTop);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    pendingHeightRef.current = clampTopbarHeight(
      drag.startHeight + (e.clientY - drag.startY)
    );

    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        if (pendingHeightRef.current !== null && dragRef.current) {
          setGuidePosition(pendingHeightRef.current, dragRef.current.topbarTop);
        }
      });
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    finishDrag(e.currentTarget, e.pointerId, true);
  };

  const handlePointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    finishDrag(e.currentTarget, e.pointerId, false);
  };

  const handleLostPointerCapture = (e: PointerEvent<HTMLDivElement>) => {
    finishDrag(e.currentTarget, e.pointerId, true);
  };

  const handleDoubleClick = () => {
    const reset = applyHeight(DEFAULT_TOPBAR_HEIGHT);
    writeStoredDimension(window.localStorage, TOPBAR_HEIGHT_STORAGE_KEY, reset);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = resolveTopbarKeyboardHeight(heightRef.current, e.key, e.shiftKey);
    if (next === null) return;
    e.preventDefault();
    const applied = applyHeight(next);
    writeStoredDimension(window.localStorage, TOPBAR_HEIGHT_STORAGE_KEY, applied);
  };

  return (
    <>
      <div
        ref={handleRef}
        className="topbar-resize-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Üst bar yüksekliğini ayarla"
        aria-valuemin={MIN_TOPBAR_HEIGHT}
        aria-valuemax={MAX_TOPBAR_HEIGHT}
        aria-valuenow={DEFAULT_TOPBAR_HEIGHT}
        tabIndex={0}
        title="Sürükleyerek yüksekliği ayarla (sıfırlamak için çift tıkla)"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
      />
      {typeof document !== "undefined"
        ? createPortal(
            <div ref={guideRef} className="resize-guide-y" aria-hidden="true" />,
            document.body
          )
        : null}
    </>
  );
});
