use serde::{Deserialize, Serialize};
use std::path::Path;

pub const MAX_TEXT_FILE_SIZE: u64 = 10 * 1024 * 1024; // 10 MiB
pub const MAX_PREVIEW_FILE_SIZE: u64 = 50 * 1024 * 1024; // 50 MiB
pub const BINARY_SNIFF_LEN: usize = 8192;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FileCategory {
    Markdown,
    Code,
    Text,
    Image,
    Pdf,
    Audio,
    Video,
    Binary,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtensionClassification {
    Known(FileCategory),
    Unknown,
}

pub fn extract_extension_lower(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?;
    if ext.is_empty() {
        return None;
    }
    Some(ext.to_ascii_lowercase())
}

fn classify_known_extension(ext: &str) -> ExtensionClassification {
    match ext {
        "md" | "markdown" | "mdx" | "mkd" => ExtensionClassification::Known(FileCategory::Markdown),

        "txt" | "log" | "csv" | "tsv" | "ini" | "cfg" | "conf" | "env" | "properties" | "nfo"
        | "rst" | "org" | "adoc" | "tex" | "bib" | "srt" | "vtt" | "ics" | "vcf" => {
            ExtensionClassification::Known(FileCategory::Text)
        }

        "js" | "jsx" | "mjs" | "cjs" | "ts" | "tsx" | "mts" | "cts" | "py" | "pyw" | "pyi"
        | "rs" | "go" | "java" | "kt" | "kts" | "c" | "h" | "cpp" | "cc" | "cxx" | "hpp"
        | "hh" | "cs" | "rb" | "php" | "swift" | "dart" | "scala" | "lua" | "pl" | "pm" | "r"
        | "sh" | "bash" | "zsh" | "fish" | "ps1" | "bat" | "cmd" | "html" | "htm" | "xhtml"
        | "css" | "scss" | "sass" | "less" | "xml" | "xsl" | "xsd" | "json" | "jsonc"
        | "json5" | "yaml" | "yml" | "toml" | "sql" | "graphql" | "gql" | "vue" | "svelte"
        | "astro" | "dockerfile" | "makefile" | "cmake" | "gradle" | "groovy" | "zig" | "nim"
        | "ex" | "exs" | "erl" | "hs" | "ml" | "clj" | "lisp" | "el" | "vim" | "tf" | "hcl"
        | "proto" | "prisma" | "diff" | "patch" | "lock" => {
            ExtensionClassification::Known(FileCategory::Code)
        }

        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "ico" | "avif" => {
            ExtensionClassification::Known(FileCategory::Image)
        }

        "pdf" => ExtensionClassification::Known(FileCategory::Pdf),

        "mp3" | "wav" | "ogg" | "oga" | "flac" | "m4a" | "aac" | "opus" => {
            ExtensionClassification::Known(FileCategory::Audio)
        }

        "mp4" | "webm" | "ogv" | "mov" | "mkv" => {
            ExtensionClassification::Known(FileCategory::Video)
        }

        "zip" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "7z" | "rar" | "docx" | "xlsx" | "pptx"
        | "doc" | "xls" | "ppt" | "odt" | "ods" | "odp" | "exe" | "msi" | "dll" | "so"
        | "dylib" | "bin" | "dmg" | "iso" | "deb" | "rpm" | "apk" | "jar" | "class" | "pyc"
        | "o" | "a" | "wasm" | "ttf" | "otf" | "woff" | "woff2" | "eot" | "db" | "sqlite"
        | "sqlite3" | "psd" | "ai" | "sketch" | "fig" | "blend" | "epub" | "com" | "scr"
        | "lnk" | "app" | "desktop" | "vbs" | "wsf" | "command" | "appimage" => {
            ExtensionClassification::Known(FileCategory::Binary)
        }

        _ => ExtensionClassification::Unknown,
    }
}

fn classify_special_filename(file_name: &str) -> ExtensionClassification {
    if file_name.eq_ignore_ascii_case("makefile")
        || file_name.eq_ignore_ascii_case("gnumakefile")
        || file_name.eq_ignore_ascii_case("dockerfile")
        || file_name.eq_ignore_ascii_case("containerfile")
        || file_name.eq_ignore_ascii_case("vagrantfile")
        || file_name.eq_ignore_ascii_case("procfile")
        || file_name.eq_ignore_ascii_case("gemfile")
        || file_name.eq_ignore_ascii_case("rakefile")
        || file_name.eq_ignore_ascii_case("justfile")
        || file_name.eq_ignore_ascii_case("cmakelists.txt")
        || file_name.eq_ignore_ascii_case("caddyfile")
    {
        return ExtensionClassification::Known(FileCategory::Code);
    }

    if file_name.eq_ignore_ascii_case("readme")
        || file_name.eq_ignore_ascii_case("license")
        || file_name.eq_ignore_ascii_case("licence")
        || file_name.eq_ignore_ascii_case("notice")
        || file_name.eq_ignore_ascii_case("authors")
        || file_name.eq_ignore_ascii_case("changelog")
        || file_name.eq_ignore_ascii_case("todo")
        || file_name.eq_ignore_ascii_case("copying")
        || file_name.eq_ignore_ascii_case("contributing")
    {
        return ExtensionClassification::Known(FileCategory::Text);
    }

    ExtensionClassification::Unknown
}

/// Extracts the lowercase extension and classifies the path in a single pass,
/// avoiding redundant per-file allocations during directory tree traversal.
pub fn classify_and_extract_ext(path: &Path) -> (Option<String>, ExtensionClassification) {
    let ext = extract_extension_lower(path);

    // Check special filenames (e.g. CMakeLists.txt, Makefile) before extension fallback
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        let by_name = classify_special_filename(name);
        if by_name != ExtensionClassification::Unknown {
            return (ext, by_name);
        }
    }

    let classification = match ext.as_deref() {
        Some(e) => classify_known_extension(e),
        None => ExtensionClassification::Unknown,
    };

    (ext, classification)
}

pub fn classify_path(path: &Path) -> ExtensionClassification {
    // Check special filenames (e.g. CMakeLists.txt, Makefile) before extension fallback
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        let by_name = classify_special_filename(name);
        if by_name != ExtensionClassification::Unknown {
            return by_name;
        }
    }

    if let Some(ext) = extract_extension_lower(path) {
        return classify_known_extension(&ext);
    }

    ExtensionClassification::Unknown
}

pub fn tree_extension_and_category(path: &Path) -> (Option<String>, FileCategory) {
    let (ext, classification) = classify_and_extract_ext(path);
    let category = match classification {
        ExtensionClassification::Known(cat) => cat,
        ExtensionClassification::Unknown => FileCategory::Binary,
    };
    (ext, category)
}

pub fn category_for_tree(path: &Path) -> FileCategory {
    match classify_path(path) {
        ExtensionClassification::Known(cat) => cat,
        ExtensionClassification::Unknown => FileCategory::Binary,
    }
}

/// Returns true if opening the file with the OS shell could directly execute code.
pub fn is_dangerous_executable(path: &Path) -> bool {
    is_dangerous_executable_with_meta(path, None)
}

/// Same as `is_dangerous_executable`, accepting already-fetched `Metadata` to avoid
/// an extra `symlink_metadata` syscall on Unix.
pub fn is_dangerous_executable_with_meta(
    path: &Path,
    metadata: Option<&std::fs::Metadata>,
) -> bool {
    if let Some(ext) = extract_extension_lower(path) {
        if matches!(
            ext.as_str(),
            "exe"
                | "msi"
                | "bat"
                | "cmd"
                | "ps1"
                | "vbs"
                | "vbe"
                | "js"
                | "jse"
                | "wsf"
                | "wsh"
                | "com"
                | "scr"
                | "pif"
                | "hta"
                | "jar"
                | "app"
                | "desktop"
                | "lnk"
                | "command"
                | "sh"
                | "bash"
                | "zsh"
                | "appimage"
                | "run"
                | "bin"
        ) {
            return true;
        }
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let owned_meta;
        let meta = match metadata {
            Some(m) => Some(m),
            None => {
                owned_meta = std::fs::symlink_metadata(path).ok();
                owned_meta.as_ref()
            }
        };
        if let Some(meta) = meta {
            if meta.is_file() && (meta.permissions().mode() & 0o111) != 0 {
                // Only flag executable bit for non-media / non-doc files or extensionless binaries
                if let ExtensionClassification::Known(cat) = classify_path(path) {
                    if matches!(
                        cat,
                        FileCategory::Image
                            | FileCategory::Pdf
                            | FileCategory::Audio
                            | FileCategory::Video
                    ) {
                        return false;
                    }
                }
                return true;
            }
        }
    }

    false
}

pub fn mime_type_for_extension(ext: Option<&str>) -> &'static str {
    let Some(ext) = ext else {
        return "application/octet-stream";
    };

    match ext {
        "md" | "markdown" | "mdx" | "mkd" => "text/markdown; charset=utf-8",
        "txt" | "log" | "ini" | "cfg" | "conf" | "env" | "properties" => {
            "text/plain; charset=utf-8"
        }
        "csv" => "text/csv; charset=utf-8",
        "tsv" => "text/tab-separated-values; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "yaml" | "yml" => "text/yaml; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "oga" => "audio/ogg",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "opus" => "audio/opus",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// Validates UTF-8 content. When `truncated` is true (fixed-size sniff buffer
/// shorter than the full file), an incomplete trailing multi-byte sequence
/// (`error_len().is_none()`) is permitted; when `truncated` is false (entire
/// file read), incomplete trailing bytes are rejected as invalid UTF-8.
pub fn is_valid_utf8_prefix(sample: &[u8], truncated: bool) -> bool {
    match std::str::from_utf8(sample) {
        Ok(_) => true,
        Err(err) => truncated && err.error_len().is_none(),
    }
}

pub fn is_probably_binary(sample: &[u8], truncated: bool) -> bool {
    if sample.is_empty() {
        return false;
    }

    if sample.contains(&0) {
        return true;
    }

    if !is_valid_utf8_prefix(sample, truncated) {
        return true;
    }

    let suspicious = sample
        .iter()
        .filter(|&&b| b < 0x08 || ((0x0E..=0x1F).contains(&b) && b != 0x1B))
        .count();

    suspicious.saturating_mul(10) > sample.len()
}

/// Returns true if `filename` has a non-empty stem and an explicit file extension
/// (known extension or alphabetic/alphanumeric custom extension), while treating
/// version-like suffixes (`not.v1.2`, `settings.v2`, `rapor.2026`), dotfiles
/// (`.hidden`), and trailing dots (`foo.`) as having no explicit extension.
pub fn has_explicit_extension(filename: &str) -> bool {
    let trimmed = filename.trim();
    if trimmed.is_empty() || trimmed.starts_with('.') {
        return false;
    }

    let Some((stem, ext)) = trimmed.rsplit_once('.') else {
        return false;
    };

    if stem.is_empty() || ext.is_empty() || ext.len() > 16 {
        return false;
    }

    let lower = ext.to_ascii_lowercase();
    if classify_known_extension(&lower) != ExtensionClassification::Unknown {
        return true;
    }

    // Treat version suffixes like `.v1`, `.v2`, `.v12` as part of the filename stem
    if let Some(rest) = lower.strip_prefix('v') {
        if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }

    ext.chars().all(|c| c.is_ascii_alphanumeric()) && ext.chars().any(|c| c.is_ascii_alphabetic())
}

pub fn is_editable_category(category: FileCategory) -> bool {
    matches!(
        category,
        FileCategory::Markdown | FileCategory::Code | FileCategory::Text
    )
}

pub fn is_preview_category(category: FileCategory) -> bool {
    matches!(
        category,
        FileCategory::Image | FileCategory::Pdf | FileCategory::Audio | FileCategory::Video
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn test_classify_known_categories_case_insensitive() {
        assert_eq!(
            classify_path(Path::new("notes.MD")),
            ExtensionClassification::Known(FileCategory::Markdown)
        );
        assert_eq!(
            classify_path(Path::new("guide.markdown")),
            ExtensionClassification::Known(FileCategory::Markdown)
        );
        assert_eq!(
            classify_path(Path::new("main.RS")),
            ExtensionClassification::Known(FileCategory::Code)
        );
        assert_eq!(
            classify_path(Path::new("app.tsx")),
            ExtensionClassification::Known(FileCategory::Code)
        );
        assert_eq!(
            classify_path(Path::new("config.json")),
            ExtensionClassification::Known(FileCategory::Code)
        );
        assert_eq!(
            classify_path(Path::new("CMakeLists.txt")),
            ExtensionClassification::Known(FileCategory::Code)
        );
        assert_eq!(
            classify_path(Path::new("readme.txt")),
            ExtensionClassification::Known(FileCategory::Text)
        );
        assert_eq!(
            classify_path(Path::new("data.csv")),
            ExtensionClassification::Known(FileCategory::Text)
        );
        assert_eq!(
            classify_path(Path::new("photo.PNG")),
            ExtensionClassification::Known(FileCategory::Image)
        );
        assert_eq!(
            classify_path(Path::new("vector.svg")),
            ExtensionClassification::Known(FileCategory::Image)
        );
        assert_eq!(
            classify_path(Path::new("report.pdf")),
            ExtensionClassification::Known(FileCategory::Pdf)
        );
        assert_eq!(
            classify_path(Path::new("song.mp3")),
            ExtensionClassification::Known(FileCategory::Audio)
        );
        assert_eq!(
            classify_path(Path::new("clip.mp4")),
            ExtensionClassification::Known(FileCategory::Video)
        );
        assert_eq!(
            classify_path(Path::new("archive.zip")),
            ExtensionClassification::Known(FileCategory::Binary)
        );
        assert_eq!(
            classify_path(Path::new("doc.docx")),
            ExtensionClassification::Known(FileCategory::Binary)
        );
    }

    #[test]
    fn test_classify_extensionless_well_known_files_and_unknown() {
        assert_eq!(
            classify_path(Path::new("Makefile")),
            ExtensionClassification::Known(FileCategory::Code)
        );
        assert_eq!(
            classify_path(Path::new("Dockerfile")),
            ExtensionClassification::Known(FileCategory::Code)
        );
        assert_eq!(
            classify_path(Path::new("LICENSE")),
            ExtensionClassification::Known(FileCategory::Text)
        );
        assert_eq!(
            classify_path(Path::new("README")),
            ExtensionClassification::Known(FileCategory::Text)
        );
        assert_eq!(
            classify_path(Path::new("mystery.customext")),
            ExtensionClassification::Unknown
        );
        assert_eq!(
            classify_path(Path::new("plainfile")),
            ExtensionClassification::Unknown
        );
    }

    #[test]
    fn test_is_probably_binary_and_utf8_prefix_split_boundary() {
        assert!(!is_probably_binary(b"", false));
        assert!(!is_probably_binary(
            "Merhaba dünya — Türkçe metin!\n\t123".as_bytes(),
            false
        ));
        assert!(is_probably_binary(b"hello\x00world", false));
        assert!(is_probably_binary(
            &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00],
            false
        ));

        // Multi-byte UTF-8 char ('ş' = 0xC5 0x9F) cut at the end of a truncated sniff buffer
        let mut cut_utf8 = b"Merhaba ".to_vec();
        cut_utf8.push(0xC5);
        assert!(is_valid_utf8_prefix(&cut_utf8, true));
        assert!(!is_probably_binary(&cut_utf8, true));

        // Same trailing byte at EOF of a non-truncated short file MUST be flagged binary/invalid
        assert!(!is_valid_utf8_prefix(&cut_utf8, false));
        assert!(is_probably_binary(&cut_utf8, false));

        // Truly invalid UTF-8 bytes in the middle
        let invalid_utf8 = [0x61, 0xFF, 0xFE, 0x62];
        assert!(!is_valid_utf8_prefix(&invalid_utf8, true));
        assert!(!is_valid_utf8_prefix(&invalid_utf8, false));
    }

    #[test]
    fn test_is_dangerous_executable_flags_shell_and_binaries() {
        assert!(is_dangerous_executable(Path::new("setup.exe")));
        assert!(is_dangerous_executable(Path::new("install.MSI")));
        assert!(is_dangerous_executable(Path::new("run.bat")));
        assert!(is_dangerous_executable(Path::new("script.ps1")));
        assert!(is_dangerous_executable(Path::new("launch.desktop")));
        assert!(is_dangerous_executable(Path::new("app.jar")));
        assert!(!is_dangerous_executable(Path::new("report.pdf")));
        assert!(!is_dangerous_executable(Path::new("archive.zip")));
        assert!(!is_dangerous_executable(Path::new("notes.md")));
    }

    #[test]
    fn test_mime_types_and_explicit_extension() {
        assert_eq!(mime_type_for_extension(Some("png")), "image/png");
        assert_eq!(mime_type_for_extension(Some("svg")), "image/svg+xml");
        assert_eq!(mime_type_for_extension(Some("pdf")), "application/pdf");
        assert_eq!(mime_type_for_extension(Some("mp4")), "video/mp4");
        assert_eq!(mime_type_for_extension(Some("mp3")), "audio/mpeg");
        assert_eq!(
            mime_type_for_extension(Some("md")),
            "text/markdown; charset=utf-8"
        );
        assert_eq!(mime_type_for_extension(None), "application/octet-stream");

        assert!(has_explicit_extension("notes.txt"));
        assert!(has_explicit_extension("app.config.ts"));
        assert!(has_explicit_extension("file.mp3"));
        assert!(has_explicit_extension("archive.7z"));
        assert!(!has_explicit_extension("Toplantı"));
        assert!(!has_explicit_extension("not.v1.2"));
        assert!(!has_explicit_extension("settings.v2"));
        assert!(!has_explicit_extension("rapor.2026"));
        assert!(!has_explicit_extension(".hidden"));
        assert!(!has_explicit_extension("trailing."));
    }
}
