# Share Menu & Browser Platform Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use gelistir-subagent-driven-development or gelistir-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Disconnect WebRTC (`Paylas`) from the topbar Share button for now and replace it with an accessible popover menu offering browser-based share links for WhatsApp, Telegram, Signal, Email, and clipboard copy.

**Architecture:** Extract pure URL-building, truncation, and protocol-validation logic into `src/utils/shareLinks.ts`, render a theme-aware accessible popover component in `src/components/layout/ShareMenu.tsx` styled by `src/styles/components/ui/share-menu.css`, and wire it into `src/App.tsx` using existing `@tauri-apps/plugin-opener` (`opener:default`) and toast infrastructure while leaving `src/Paylas.tsx` untouched on disk.

**Tech Stack:** React 19, TypeScript, Vite, Tauri v2 (`@tauri-apps/plugin-opener`), Lucide icons, Node built-in test runner (`node --test --experimental-strip-types`).

**Spec:** `docs/superpowers/specs/2027-01-01-share-menu-links-design.md`

## Global Constraints

- Keep `src/Paylas.tsx` untouched on disk; remove it only from `src/App.tsx` imports and UI.
- Only generate `https://` and `mailto:` URLs (already permitted by `opener:default` in `src-tauri/capabilities/default.json`; no Rust or capability changes).
- Support all 5 app themes (`light`, `dark`, `forest`, `ocean`, `sunset`) using existing CSS custom properties.
- All user-facing copy in the Share menu and toasts is Turkish, matching the rest of the app UI.
- Never split UTF-16 surrogate pairs (emojis) when truncating text for URLs, and bound both raw characters (`<= 2000`) and encoded query length (`<= 3500`).

## Review Focus

- Emoji / Turkish multi-byte notes near the URL limit: truncation must never emit lone surrogates and must respect percent-encoded length so OS URL launchers do not fail.
- Special characters (`&`, `#`, `?`, `%`, `+`, newlines) in file names and note text: must be properly percent-encoded in WhatsApp, Telegram, and `mailto:` URLs.
- Non-text files (images, PDFs, binaries, oversized text) and empty workspace: Share menu must still open platforms cleanly without leaking stale text from a previously open document.
- Clipboard API failure (e.g., unfocused window or denied permission): Signal and truncated-share flows must still open the browser URL and display an accurate toast instead of throwing an unhandled rejection.
- Keyboard and narrow-viewport ergonomics: `Escape` and outside click must close the popover and return focus cleanly; menu must not clip outside narrow windows.

---

### Task 1: Pure Share URL & Payload Builder (`src/utils/shareLinks.ts`)

**Files:**
- Create: `src/utils/shareLinks.ts`
- Test: `tests/frontend.test.ts`

**Interfaces:**
- Produces:
  - `MAX_SHARE_TEXT_CHARS = 2000`
  - `MAX_SHARE_ENCODED_LENGTH = 3500`
  - `SharePlatformId = "whatsapp" | "telegram" | "signal" | "email"`
  - `SharePayloadInput = { fileName?: string | null; content?: string | null; isTextFile?: boolean }`
  - `SharePayload = { title: string; text: string; fullText: string; hasText: boolean; truncated: boolean }`
  - `ShareTarget = { id: SharePlatformId; label: string; description: string; url: string; copyBeforeOpen: boolean }`
  - `truncateForShareUrl(text: string, maxChars?: number, maxEncodedLength?: number): { text: string; truncated: boolean }`
  - `prepareSharePayload(input: SharePayloadInput): SharePayload`
  - `buildShareUrl(platform: SharePlatformId, payload: Pick<SharePayload, "title" | "text" | "hasText">): string`
  - `buildShareTargets(payload: SharePayload): ShareTarget[]`
  - `isAllowedShareUrl(url: string): boolean`

- [ ] **Step 1: Write failing tests in `tests/frontend.test.ts`**
  Add tests for `prepareSharePayload`, `truncateForShareUrl` (including Turkish characters and emoji surrogate pairs), `buildShareUrl` (WhatsApp, Telegram, Signal, Email — with/without text and with special chars `&?#%+`), `buildShareTargets`, and `isAllowedShareUrl`.
- [ ] **Step 2: Run test to verify it fails**
  Run: `node --test --experimental-strip-types tests/frontend.test.ts`
  Expected: FAIL because `../src/utils/shareLinks.ts` does not exist.
- [ ] **Step 3: Implement `src/utils/shareLinks.ts`**
  Implement the pure helpers using `Array.from(text)` binary search for surrogate-safe & percent-encoded-safe truncation, clean URL builders, and strict `https:`/`mailto:` protocol checking.
- [ ] **Step 4: Run test to verify it passes**
  Run: `node --test --experimental-strip-types tests/frontend.test.ts`
  Expected: PASS (all tests green).

---

### Task 2: ShareMenu Popover Component & Theme-Aware Styles

**Files:**
- Create: `src/components/layout/ShareMenu.tsx`
- Create: `src/styles/components/ui/share-menu.css`
- Modify: `src/styles/main.css`

**Interfaces:**
- Consumes: `SharePayloadInput`, `ShareTarget`, `prepareSharePayload`, `buildShareTargets`, `isAllowedShareUrl` from `../../utils/shareLinks`.
- Produces: `ShareMenu` React memo component with props:
  - `getShareInput: () => SharePayloadInput`
  - `onNotify: (message: string, type?: "success" | "error" | "info") => void`
  - `openExternalUrl?: (url: string) => Promise<void>`
  - `copyToClipboard?: (text: string) => Promise<void>`

- [ ] **Step 1: Create `src/styles/components/ui/share-menu.css` and import it in `src/styles/main.css`**
  Style `.share-menu-anchor`, `.share-menu-popover`, `.share-menu-header`, `.share-menu-item`, platform icon badges (`.share-badge-whatsapp`, `.share-badge-telegram`, `.share-badge-signal`, `.share-badge-email`, `.share-badge-copy`), divider, disabled state, focus-visible ring, and reduced-motion query.
- [ ] **Step 2: Implement `src/components/layout/ShareMenu.tsx`**
  Implement the button + popover with `aria-haspopup="menu"`, `aria-expanded`, `aria-controls`, `role="menu"`, `role="menuitem"`, outside-click dismissal (`pointerdown`), `Escape` close + focus return, ArrowUp/ArrowDown/Home/End menu item navigation, Tauri `openUrl` default with browser fallback, clipboard copy with graceful error handling, and Turkish toast notifications.
- [ ] **Step 3: Type-check**
  Run: `npx tsc --noEmit`
  Expected: Exit 0 with no TypeScript errors.

---

### Task 3: Wire ShareMenu into `src/App.tsx` and Disconnect WebRTC

**Files:**
- Modify: `src/App.tsx`
- Test: `tests/frontend.test.ts`

**Interfaces:**
- Consumes: `ShareMenu` from `./components/layout/ShareMenu` and `SharePayloadInput` from `./utils/shareLinks`.

- [ ] **Step 1: Write failing regression test in `tests/frontend.test.ts`**
  Assert `src/App.tsx` imports `ShareMenu` and does not import or render `Paylas`, while `src/Paylas.tsx` remains preserved on disk.
- [ ] **Step 2: Run test to verify it fails**
  Run: `node --test --experimental-strip-types tests/frontend.test.ts`
  Expected: FAIL because `src/App.tsx` still imports `Paylas` and does not use `ShareMenu`.
- [ ] **Step 3: Update `src/App.tsx`**
  Remove `Paylas` lazy import, `activeTab` state, `handleToggleShareTab`, unused `Share2` import, and hidden-editor slot styles. Add `getShareInput` callback reading latest active file metadata and flushed editor content, and render `<ShareMenu getShareInput={getShareInput} onNotify={showToastMessage} />` in `.workspace-topbar-actions`.
- [ ] **Step 4: Run full verification suite**
  Run:
  - `node --test --experimental-strip-types tests/frontend.test.ts`
  - `npm run build`
  Expected: All tests pass, `tsc && vite build` succeeds with exit 0, and `dist/assets/` no longer emits a `Paylas` or `signalr` chunk.
