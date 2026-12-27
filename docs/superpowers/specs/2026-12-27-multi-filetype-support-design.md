# Multi-Filetype Support Design

**Date:** 2026-12-27
**Status:** Approved

## Intent & Why
Expand PetBottle from a Markdown-only note app into a safe, fast multi-filetype workspace where users can view, organize, and edit Markdown notes alongside plain text, source code, configuration files, images, PDFs, audio, video, and binary files without leaving the app or corrupting non-Markdown formats.

## Goals
- List all non-hidden files in the workspace with category-aware icons and extension badges.
- Keep Markdown (`.md`, `.markdown`, `.mdx`, `.mkd`) in the existing Tiptap rich editor, with an optional toggle to edit raw source.
- Open plain text, code, and config files (and extensionless UTF-8 text files) in a format-preserving syntax-highlighted text/code editor with `Ctrl+S`, dirty tracking, and atomic saves.
- Preview images (including SVG safely via `<img>`), PDFs, audio, and video read-only inside the main workspace.
- Show a clean metadata card with "Varsayılan Uygulamayla Aç" for unsupported binary files and oversized files.
- Preserve existing security invariants: safe root path allowlist, symlink loop/escape blocking, traversal checks, atomic writes, and bounded file sizes.

## Non-Goals & Anti-Goals
- No in-app editing of binary Office documents (`.docx`, `.xlsx`, `.pptx`).
- No P2P Share (`Paylas.tsx`) format policy changes in this task.
- Never pass non-Markdown files through `markdownToHtml` / `htmlToMarkdown`.
- Never execute scripts inside previewed SVGs or freeze the UI on massive files.

## Approaches Considered
1. **Broad Workspace Support (Selected):** Rich editor for Markdown, syntax-highlighted plain/code editor for text/code, read-only in-app preview for images/PDF/audio/video, and system-opener fallback card for binary/oversized files.
2. **Text & Code Only:** Simpler, but hides workspace assets like images and PDFs.
3. **Office Editing Included:** Adds heavy dependencies and risks format loss.

## Key Technical Decisions
- **Backend (`src-tauri/src/file_types.rs`, `commands.rs`):** Dedicated pure classification module (`FileCategory`, MIME map, 8 KB binary sniff). Bounded limits: `MAX_TEXT_FILE_SIZE = 10 MiB`, `MAX_PREVIEW_FILE_SIZE = 50 MiB`, `MAX_TREE_ENTRIES = 5000`, `MAX_TREE_DEPTH = 16`. Raw binary IPC via `tauri::ipc::Response` for preview files. Safe system opening via `tauri_plugin_opener` gated by `is_path_allowed`.
- **Smart File Creation & Rename:** `create_file` defaults to `.md` (with `# Title\n\n`) when no alphabetic extension is provided; preserves explicit text/code extensions with empty initial content; rejects creating empty known-binary files. `rename_file` preserves the original extension when the new name omits an alphabetic extension, and allows changing extensions explicitly.
- **CSP (`src-tauri/tauri.conf.json`):** Allow `blob:` in `img-src`, `media-src`, `frame-src`, `object-src` for local in-memory previews while keeping `script-src 'self'`.
- **Frontend:** `src/utils/fileTypes.ts` registry (`Map`-based O(1) lookups), `CodeTextEditor` (lowlight AST rendered as safe React elements with 150 KB syntax-highlight cutoff), `MediaPreview` (with strict `URL.revokeObjectURL` cleanup and request cancellation), `BinaryFileCard`, updated `Sidebar` and `App`.
