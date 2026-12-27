# Multi-Filetype Support Implementation Plan

> **For agentic workers:** Implementing natively task-by-task with strict TDD (red-green-refactor), followed by `/algorithm-code-reviewer` audit and fresh verification.

**Goal:** Enable PetBottle to list, inspect, create, rename, delete, edit, preview, and externally open most workspace file types safely without corrupting non-Markdown files.

**Architecture:** A pure Rust classification and binary-sniffing module (`file_types.rs`) powers upgraded Tauri file commands (`list_files`, `inspect_file`, `read_file_content`, `read_file_binary`, `save_file_content`, `create_file`, `delete_file`, `rename_file`, `open_in_default_app`). The React frontend routes each opened file by `FileInfo.category` to `TiptapEditor` (Markdown rich mode), `CodeTextEditor` (text/code/raw Markdown), `MediaPreview` (image/PDF/audio/video via `blob:` URLs), or `BinaryFileCard` (binary/oversized fallback).

**Tech Stack:** Rust (Tauri v2, `tauri-plugin-opener`), TypeScript, React 19, Tiptap v3, `lowlight`, `lucide-react`, `node:test`, `cargo test`.

**Spec:** `docs/superpowers/specs/2026-12-27-multi-filetype-support-design.md`

## Global Constraints
- `MAX_TEXT_FILE_SIZE = 10 * 1024 * 1024` (10 MiB), `MAX_PREVIEW_FILE_SIZE = 50 * 1024 * 1024` (50 MiB), `BINARY_SNIFF_LEN = 8192`, `MAX_TREE_DEPTH = 16`, `MAX_TREE_ENTRIES = 5000`.
- All path-taking Rust commands must canonicalize and pass `is_path_allowed`; `delete_file` must check `symlink_metadata` so symlinks are never followed outside allowed directories.
- No new npm or Cargo dependencies required (reuse `lowlight`, `lucide-react`, `tauri-plugin-opener`).
- Preserve existing modified files' unrelated changes (`src-tauri/tauri.conf.json` existing `connect-src`, `src/Paylas.tsx`, `src/vite-env.d.ts`).

## Review Focus
1. **Extensionless & multi-dot filenames** (`Makefile`, `not.v1.2`, `archive.tar.gz`): must classify accurately, never lose version suffixes on rename, and render cleanly in Sidebar.
2. **Binary content disguised with text/unknown extension** (e.g. NUL bytes or invalid UTF-8 in `data.dat` or `notes`): `inspect_file` and `read_file_content` must detect binary bytes in bounded 8 KB sniff and refuse text editing.
3. **Oversized files** (>10 MiB text or >50 MiB media): must not OOM or freeze UI; `inspect_file` flags `too_large: true` and routes to fallback card with system opener.
4. **Rapid file switching & unmount cleanup**: stale async `openFile` / `read_file_binary` responses must be ignored via request IDs, and every `URL.createObjectURL` must be revoked on cleanup.
5. **UTF-8 multi-byte boundary in 8 KB binary sniff**: slicing/reading 8192 bytes may cut a multi-byte UTF-8 character in half; binary detection must treat valid UTF-8 with incomplete trailing sequence (`error_len().is_none()`) as valid text, not binary.

---

### Task 1: Rust File Classification & Binary Sniffing (`file_types.rs`)
- Create `src-tauri/src/file_types.rs` and expose `pub mod file_types;` in `src-tauri/src/lib.rs`.
- TDD unit tests covering: extension classification (case-insensitive, Markdown/Code/Text/Image/Pdf/Audio/Video/Binary/Unknown), extensionless text filenames (`Makefile`, `README`, `Dockerfile`), `is_probably_binary` (empty, ASCII, Turkish UTF-8, trailing split multi-byte UTF-8 at 8192 boundary, NUL byte, binary header), `mime_type_for_extension`, `has_explicit_extension`.

### Task 2: Rust Multi-File Commands & CSP Update
- Modify `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs`, `src-tauri/tauri.conf.json`.
- TDD tests in `commands::tests` covering:
  - `list_files` includes `.md`, `.txt`, `.ts`, `.png`, `.pdf`, `.zip`, extensionless files; populates `extension` & `category`; respects `MAX_TREE_ENTRIES` and symlink loop guards.
  - `inspect_file` detects text, code, image, binary-by-extension, binary-by-content (NUL bytes in unknown ext), valid UTF-8 split at 8192 boundary, and oversized flags.
  - `read_file_content` reads `.txt`/`.json`/`.rs`/`.md`, rejects binary bytes & oversized files.
  - `save_file_content` saves `.txt`/`.json`/`.md` atomically, rejects known binary extensions (`.png`, `.zip`).
  - `create_file` appends `.md` with `# Title` when no alphabetic ext; keeps explicit `.txt`/`.json`/`.py` empty; rejects `.png`/`.pdf`.
  - `rename_file` preserves original extension for `not.v1.2`, allows explicit ext change (`a.txt` -> `a.md`), blocks traversal.
  - `delete_file` deletes non-md files and blocks deleting symlinks.
- Register `inspect_file`, `read_file_binary`, `open_in_default_app` in `lib.rs`.
- Update `tauri.conf.json` CSP with `blob:` for `img-src`, `media-src`, `frame-src`, `object-src`.

### Task 3: Frontend File Types Registry & Helpers (`src/utils/fileTypes.ts`)
- Update `src/types/index.ts` (`FileCategory`, `FileInfo`, extended `FileNode`).
- Create `src/utils/fileTypes.ts` (`getLowlightLanguage`, `formatFileSize`, `getDisplayFileName`, `getFileCategoryLabel`, `buildLowlightHighlight`).
- TDD unit tests in `tests/frontend.test.ts` covering all helpers and edge cases (empty/NaN sizes, extensionless names, multi-dot names, case-insensitive language lookup, Turkish labels).

### Task 4: Frontend Components (`CodeTextEditor`, `MediaPreview`, `BinaryFileCard`, CSS)
- Create `src/styles/components/ui/multi-file.css` and import in `src/styles/main.css`.
- Create `src/components/editor/CodeTextEditor.tsx` (syntax-highlighted overlay via safe React AST rendering of `lowlight`, 150 KB cutoff, line numbers, Tab indentation, word-wrap toggle, `Ctrl+S`, `flushContentRef`).
- Create `src/components/viewer/MediaPreview.tsx` (binary IPC -> `Blob` URL with strict revocation, zoom controls for images, native PDF/audio/video viewers, race-safe loading, external opener button).
- Create `src/components/viewer/BinaryFileCard.tsx` (metadata card + external opener button for binary & oversized files).

### Task 5: Sidebar & App Integration
- Update `src/Sidebar.tsx`: category-specific icons + colors, display name helper, allow creating items even in empty workspaces (`path` check instead of `files.length > 0`), updated placeholder hint.
- Update `src/App.tsx`: `inspect_file`-driven file opening with race-condition guard (`openRequestIdRef`), routing to `TiptapEditor` / `CodeTextEditor` / `MediaPreview` / `BinaryFileCard`, Markdown Rich/Source toggle preserving unsaved edits, top bar file name + category badge, safe `savePendingChanges` only for editable files, external open handler.

### Task 6: Algorithm Code Review & Full Verification
- Apply `/algorithm-code-reviewer` (all 4 layers + `rust.md` and `typescript.md` references) across the full diff.
- Fix any findings with tests.
- Run fresh `cargo test`, `node --test tests/frontend.test.ts`, and `npm run build` and verify 0 failures / 0 warnings.
