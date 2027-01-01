# Share Menu & Browser Platform Links Design

**Date:** 2027-01-01
**Status:** Approved

## Intent & Why
Disconnect the WebRTC P2P transfer view from the topbar **Share** button for now and replace it with quick browser-based sharing links for WhatsApp, Telegram, Signal, Email, and clipboard copy so users can share the active note without needing an external signaling server.

## Goals
- Replace the full-page WebRTC Share tab with a lightweight popover menu anchored under the topbar **Share** button (keeps the active document visible).
- Support browser-based platform links opened via the system default browser (`@tauri-apps/plugin-opener` `openUrl`, with web fallback):
  - **WhatsApp** (`https://wa.me/?text=...`, or `https://web.whatsapp.com/` when no text is available)
  - **Telegram** (`https://t.me/share/url?url=%20&text=...`, or `https://web.telegram.org/` when no text is available)
  - **Signal** (`https://signal.org/`, automatically copying active text to the clipboard first since Signal has no browser `?text=` prefill endpoint)
  - **Discord** (`https://discord.com/channels/@me`, automatically copying active text to the clipboard first since Discord has no browser `?text=` prefill endpoint)
  - **X** (`https://x.com/intent/tweet?text=...`, or `https://x.com/intent/tweet` when no text is available)
  - **Bluesky** (`https://bsky.app/intent/compose?text=...`, or `https://bsky.app/intent/compose` when no text is available)
  - **Reddit** (`https://www.reddit.com/submit?type=TEXT&title=...&text=...`, or `https://www.reddit.com/submit` when empty)
  - **E-posta** (`mailto:?subject=...&body=...`, or `mailto:` when empty)
  - **İçeriği Kopyala** (copies full un-truncated text directly to the clipboard)
- Read the latest active document text (including unsaved edits in Tiptap or CodeTextEditor) for editable text/Markdown files; open platforms cleanly without text for binary/media/PDF files or when no file is open.
- Enforce safe URL budgets (`<= 2000` characters and `<= 3500` percent-encoded characters) without splitting Unicode surrogate pairs; when truncated, also copy the full text to the clipboard and inform the user via toast.
- Keep `src/Paylas.tsx` intact in the repository for future reuse while removing it from the active Share UI and bundle entry graph.

## Non-Goals & Anti-Goals
- Do not delete `src/Paylas.tsx` or uninstall WebRTC/SignalR packages yet.
- Do not add custom URI schemes (`sgnl://`, `tg://`) or relax Tauri opener/CSP permissions.
- Do not serialize binary/image/PDF file bytes into share URLs.

## Approaches Considered
1. **Topbar Popover with Active Text Payload (Selected):** Opens an accessible menu directly beneath the Share button, pre-fills supported platform URLs with active document text, handles Signal and URL truncation gracefully via clipboard + toast.
2. **Full-Screen Share Tab Replacement:** Unnecessarily hides the document the user is sharing.
3. **Static Platform Bookmarks Only:** Simpler, but forces manual copy-paste for every WhatsApp/Telegram/Email share.

## Key Technical Decisions
- **Pure URL Builder (`src/utils/shareLinks.ts`):** Handles CRLF normalization, UTF-16 surrogate-safe truncation bounded by both raw character count and percent-encoded length, platform URL generation, and `https:`/`mailto:` protocol validation.
- **Popover Component (`src/components/layout/ShareMenu.tsx`):** Accessible menu (`aria-haspopup="menu"`, `aria-expanded`, `role="menu"`, `role="menuitem"`), Escape and outside-click dismissal, Arrow/Home/End keyboard navigation, and theme-aware styles (`src/styles/components/ui/share-menu.css`).
- **App Integration (`src/App.tsx`):** Removes `Paylas` lazy import and `activeTab` tab-switching state; wires `<ShareMenu>` into `.workspace-topbar-actions` using `flushEditorContentRef` and `showToastMessage`.
