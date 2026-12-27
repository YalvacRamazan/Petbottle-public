export const SIDEBAR_WIDTH_STORAGE_KEY = "petbottle:sidebar-width";
export const TOPBAR_HEIGHT_STORAGE_KEY = "petbottle:topbar-height";

export const DEFAULT_SIDEBAR_WIDTH = 260;
export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 520;
export const SIDEBAR_MAX_VIEWPORT_RATIO = 0.55;
export const SIDEBAR_KEY_STEP = 12;
export const SIDEBAR_KEY_SHIFT_STEP = 32;

export const DEFAULT_TOPBAR_HEIGHT = 52;
export const MIN_TOPBAR_HEIGHT = 40;
export const MAX_TOPBAR_HEIGHT = 96;
export const TOPBAR_KEY_STEP = 4;
export const TOPBAR_KEY_SHIFT_STEP = 12;

export interface StorageReader {
  getItem(key: string): string | null;
}

export interface StorageWriter {
  setItem(key: string, value: string): void;
}

export function getMaxSidebarWidth(viewportWidth?: number): number {
  if (
    typeof viewportWidth === "number" &&
    Number.isFinite(viewportWidth) &&
    viewportWidth > 0
  ) {
    const ratioMax = Math.floor(viewportWidth * SIDEBAR_MAX_VIEWPORT_RATIO);
    return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, ratioMax));
  }
  return MAX_SIDEBAR_WIDTH;
}

export function clampSidebarWidth(width: number, viewportWidth?: number): number {
  const max = getMaxSidebarWidth(viewportWidth);
  const safe = Number.isFinite(width) ? Math.round(width) : DEFAULT_SIDEBAR_WIDTH;
  return Math.min(max, Math.max(MIN_SIDEBAR_WIDTH, safe));
}

export function clampTopbarHeight(height: number): number {
  const safe = Number.isFinite(height) ? Math.round(height) : DEFAULT_TOPBAR_HEIGHT;
  return Math.min(MAX_TOPBAR_HEIGHT, Math.max(MIN_TOPBAR_HEIGHT, safe));
}

export function parseStoredNumber(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function readStoredSidebarWidth(
  storage?: StorageReader | null,
  viewportWidth?: number
): number {
  try {
    const parsed = parseStoredNumber(storage?.getItem(SIDEBAR_WIDTH_STORAGE_KEY) ?? null);
    if (parsed !== null) {
      return clampSidebarWidth(parsed, viewportWidth);
    }
  } catch {
    // Ignore storage access errors (e.g. restricted storage environments)
  }
  return clampSidebarWidth(DEFAULT_SIDEBAR_WIDTH, viewportWidth);
}

export function readStoredTopbarHeight(storage?: StorageReader | null): number {
  try {
    const parsed = parseStoredNumber(storage?.getItem(TOPBAR_HEIGHT_STORAGE_KEY) ?? null);
    if (parsed !== null) {
      return clampTopbarHeight(parsed);
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_TOPBAR_HEIGHT;
}

export function writeStoredDimension(
  storage: StorageWriter | null | undefined,
  key: string,
  value: number
): void {
  if (!storage || !Number.isFinite(value)) return;
  try {
    storage.setItem(key, String(Math.round(value)));
  } catch {
    // Ignore quota or restricted storage errors
  }
}

export function resolveSidebarKeyboardWidth(
  currentWidth: number,
  key: string,
  shiftKey: boolean,
  viewportWidth?: number
): number | null {
  const step = shiftKey ? SIDEBAR_KEY_SHIFT_STEP : SIDEBAR_KEY_STEP;
  switch (key) {
    case "ArrowLeft":
      return clampSidebarWidth(currentWidth - step, viewportWidth);
    case "ArrowRight":
      return clampSidebarWidth(currentWidth + step, viewportWidth);
    case "Home":
      return MIN_SIDEBAR_WIDTH;
    case "End":
      return getMaxSidebarWidth(viewportWidth);
    case "Enter":
    case " ":
      return clampSidebarWidth(DEFAULT_SIDEBAR_WIDTH, viewportWidth);
    default:
      return null;
  }
}

export function resolveTopbarKeyboardHeight(
  currentHeight: number,
  key: string,
  shiftKey: boolean
): number | null {
  const step = shiftKey ? TOPBAR_KEY_SHIFT_STEP : TOPBAR_KEY_STEP;
  switch (key) {
    case "ArrowUp":
      return clampTopbarHeight(currentHeight - step);
    case "ArrowDown":
      return clampTopbarHeight(currentHeight + step);
    case "Home":
      return MIN_TOPBAR_HEIGHT;
    case "End":
      return MAX_TOPBAR_HEIGHT;
    case "Enter":
    case " ":
      return DEFAULT_TOPBAR_HEIGHT;
    default:
      return null;
  }
}
