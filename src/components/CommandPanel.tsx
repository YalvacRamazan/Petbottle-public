import { useState, useRef, useEffect, memo, useCallback, useMemo } from "react";
import { BlockTypeOption } from "../types";
import { BLOCK_TYPES } from "../constants/blocks";
import { stepCyclicIndex } from "../utils/editorHelpers";

interface CommandPanelProps {
  isOpen: boolean;
  position: { top: number; left: number };
  onSelect: (option: BlockTypeOption) => void;
  onClose: (restoreFocus?: boolean) => void;
}

const PANEL_WIDTH = 420;
const PANEL_MAX_HEIGHT = 450;
const MARGIN = 8;

export const CommandPanel = memo(({ isOpen, position, onSelect, onClose }: CommandPanelProps) => {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [searchText, setSearchText] = useState("");
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 1280,
    height: typeof window !== "undefined" ? window.innerHeight : 800,
  }));

  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);

  const filteredTypes = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    if (!query) return BLOCK_TYPES;
    return BLOCK_TYPES.filter((item) => item.label.toLowerCase().includes(query));
  }, [searchText]);

  const selectedIndexRef = useRef(selectedIndex);
  const filteredTypesRef = useRef(filteredTypes);
  const onSelectRef = useRef(onSelect);
  const onCloseRef = useRef(onClose);
  selectedIndexRef.current = selectedIndex;
  filteredTypesRef.current = filteredTypes;
  onSelectRef.current = onSelect;
  onCloseRef.current = onClose;

  // Instant scroll into view so rapid arrow key repeats never stack smooth animations
  const scrollSelectedIntoView = useCallback((index: number) => {
    const element = itemRefs.current[index];
    if (element && listRef.current) {
      element.scrollIntoView({
        behavior: "auto",
        block: "nearest",
      });
    }
  }, []);

  // Cache viewport bounds on open and resize instead of reading innerWidth/Height during render
  useEffect(() => {
    if (!isOpen) return;

    const syncViewport = () => {
      setViewport({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    };

    syncViewport();
    window.addEventListener("resize", syncViewport, { passive: true });
    return () => window.removeEventListener("resize", syncViewport);
  }, [isOpen]);

  // Attach keyboard navigation listener ONCE per open (no churn on hover/arrow keys)
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const items = filteredTypesRef.current;
      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          if (items.length === 0) break;
          setSelectedIndex((prev) => {
            const newIndex = stepCyclicIndex(prev, items.length, 1);
            selectedIndexRef.current = newIndex;
            requestAnimationFrame(() => scrollSelectedIntoView(newIndex));
            return newIndex;
          });
          break;
        case "ArrowUp":
          e.preventDefault();
          if (items.length === 0) break;
          setSelectedIndex((prev) => {
            const newIndex = stepCyclicIndex(prev, items.length, -1);
            selectedIndexRef.current = newIndex;
            requestAnimationFrame(() => scrollSelectedIntoView(newIndex));
            return newIndex;
          });
          break;
        case "Enter":
          e.preventDefault();
          if (items[selectedIndexRef.current]) {
            onSelectRef.current(items[selectedIndexRef.current]);
          }
          break;
        case "Escape":
          e.preventDefault();
          onCloseRef.current(true);
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, scrollSelectedIntoView]);

  // Reset selected index when search filter changes
  useEffect(() => {
    setSelectedIndex(0);
    selectedIndexRef.current = 0;
  }, [searchText]);

  // Reset panel state on open
  useEffect(() => {
    if (isOpen) {
      setSearchText("");
      setSelectedIndex(0);
      selectedIndexRef.current = 0;
    }
  }, [isOpen]);

  // Outside click closes panel without stealing focus back to the editor
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onCloseRef.current(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen]);

  const panelPosition = useMemo(() => {
    const viewportW = viewport.width;
    const viewportH = viewport.height;

    let clampedLeft = position.left;
    if (clampedLeft + PANEL_WIDTH + MARGIN > viewportW) {
      clampedLeft = viewportW - PANEL_WIDTH - MARGIN;
    }
    if (clampedLeft < MARGIN) {
      clampedLeft = MARGIN;
    }

    let clampedTop = position.top;
    const spaceBelow = viewportH - position.top;
    const spaceAbove = position.top;

    if (spaceBelow < PANEL_MAX_HEIGHT + MARGIN && spaceAbove > spaceBelow) {
      clampedTop = Math.max(MARGIN, position.top - PANEL_MAX_HEIGHT);
    } else {
      clampedTop = Math.min(position.top, viewportH - PANEL_MAX_HEIGHT - MARGIN);
      if (clampedTop < MARGIN) {
        clampedTop = MARGIN;
      }
    }

    return { top: clampedTop, left: clampedLeft };
  }, [position.left, position.top, viewport.width, viewport.height]);

  if (!isOpen) return null;

  // Trim stale ref entries during render (avoids wiping commit-phase refs in useEffect)
  itemRefs.current.length = filteredTypes.length;

  return (
    <>
      <div className="command-backdrop" />
      <div
        ref={panelRef}
        className="command-panel"
        style={{
          position: "fixed",
          top: panelPosition.top,
          left: panelPosition.left,
        }}
      >
        <div className="command-search-container">
          <input
            type="text"
            className="command-search"
            placeholder="Blok türü ara..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            autoFocus
          />
        </div>
        <div className="command-list" ref={listRef}>
          {filteredTypes.map((item, index) => (
            <div
              key={item.type + (item.depth || "")}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              className={`command-item ${selectedIndex === index ? "selected" : ""}`}
              onClick={() => onSelect(item)}
              onMouseEnter={() => {
                if (selectedIndexRef.current !== index) {
                  selectedIndexRef.current = index;
                  setSelectedIndex(index);
                }
              }}
            >
              <div className="command-icon">{item.icon}</div>
              <div className="command-details">
                <div className="command-title">{item.label}</div>
                {item.description && (
                  <div className="command-description">{item.description}</div>
                )}
              </div>
            </div>
          ))}
          {filteredTypes.length === 0 && (
            <div className="command-item">
              <div className="command-details">
                <div className="command-description">Sonuç bulunamadı</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
});
