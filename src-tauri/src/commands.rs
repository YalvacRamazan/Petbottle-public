// tauri komutlari (React ile Iletisim)
// React frontend' in cagirabilecegi Rust fonksiyonlarini tanimlar
// tauri' nin IPC (Inter-Process Communication) mekanizmasini kullanir.

use crate::file_types::{
    classify_and_extract_ext, classify_path, has_explicit_extension,
    is_dangerous_executable_with_meta, is_editable_category, is_preview_category,
    is_probably_binary, mime_type_for_extension, tree_extension_and_category,
    ExtensionClassification, FileCategory, BINARY_SNIFF_LEN, MAX_PREVIEW_FILE_SIZE,
    MAX_TEXT_FILE_SIZE,
};
use crate::AppLifecycleState;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use tauri_plugin_opener::OpenerExt;

const MAX_TREE_DEPTH: usize = 16;
const MAX_TREE_ENTRIES: usize = 5000;
const BINARY_READ_CHUNK_SIZE: usize = 64 * 1024;

const IGNORED_DIR_NAMES: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "__pycache__",
    "venv",
    ".venv",
    "vendor",
    ".next",
    ".nuxt",
    ".cache",
    "out",
    "coverage",
    ".turbo",
];

fn is_ignored_dir_name(name: &str) -> bool {
    IGNORED_DIR_NAMES
        .iter()
        .any(|ignored| name.eq_ignore_ascii_case(ignored))
}

fn safe_roots() -> &'static [PathBuf] {
    static SAFE_ROOTS: OnceLock<Vec<PathBuf>> = OnceLock::new();
    SAFE_ROOTS.get_or_init(|| {
        #[allow(unused_mut)]
        let mut candidates: Vec<PathBuf> = [
            dirs::data_local_dir(),
            dirs::data_dir(),
            dirs::home_dir(),
            dirs::document_dir(),
            dirs::desktop_dir(),
            dirs::download_dir(),
            dirs::public_dir(),
            dirs::picture_dir(),
            dirs::video_dir(),
        ]
        .into_iter()
        .flatten()
        .collect();

        #[cfg(target_os = "windows")]
        {
            if let Ok(user_profile) = std::env::var("USERPROFILE") {
                if !user_profile.is_empty() {
                    candidates.push(PathBuf::from(user_profile));
                }
            }
            if let (Ok(drive), Ok(homepath)) =
                (std::env::var("HOMEDRIVE"), std::env::var("HOMEPATH"))
            {
                if !drive.is_empty() || !homepath.is_empty() {
                    candidates.push(PathBuf::from(format!("{}{}", drive, homepath)));
                }
            }
        }

        let mut roots: Vec<PathBuf> = Vec::with_capacity(candidates.len());
        for p in candidates {
            // Her güvenli kökü canonicalize et (Windows symlink/OneDrive sorunu için)
            if let Ok(canonical) = p.canonicalize() {
                // Kok dizin ("/") guvenli kok sayilirsa tum dosya sistemi acilir
                if canonical.parent().is_some() && !roots.contains(&canonical) {
                    roots.push(canonical);
                }
            }
            #[cfg(target_os = "windows")]
            if p.parent().is_some() && !roots.contains(&p) {
                roots.push(p);
            }
        }
        roots
    })
}

/// Pre-initializes `safe_roots()` off the UI thread during application startup.
pub fn prewarm_safe_roots() {
    let _ = safe_roots();
}

/// Strips Windows extended-length path prefix (`\\?\`) for display, IPC equality,
/// and OS shell calls (`ShellExecuteW`) while leaving UNC paths intact.
fn to_display_path(path: &Path) -> String {
    let s = path.to_string_lossy();
    #[cfg(target_os = "windows")]
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        if !stripped.starts_with(r"UNC\") {
            return stripped.to_string();
        }
    }
    s.into_owned()
}

fn validate_entry_name(name: &str, label: &str) -> Result<String, String> {
    let clean = name.trim();
    if clean.is_empty() {
        return Err(format!("{} boş olamaz", label));
    }
    if clean.contains('/') || clean.contains('\\') || clean.contains("..") || clean.contains('\0') {
        return Err(format!("{} içinde geçersiz karakterler var", label));
    }
    Ok(clean.to_string())
}

fn atomic_write_str(target_path: &Path, content: &str) -> Result<(), String> {
    let existing_perms = match fs::symlink_metadata(target_path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("Sembolik bağlantılar üzerine doğrudan kayıt yapılamaz".to_string());
            }
            Some(meta.permissions())
        }
        Err(_) => None,
    };

    let parent = target_path
        .parent()
        .ok_or_else(|| "Ust klasor bulunamadi".to_string())?;
    let file_name = target_path
        .file_name()
        .ok_or_else(|| "Gecersiz dosya adi".to_string())?
        .to_string_lossy();
    let tmp_path = parent.join(format!(".{}.{}.tmp", file_name, uuid::Uuid::new_v4()));

    let write_result = (|| -> Result<(), String> {
        let mut file =
            fs::File::create(&tmp_path).map_err(|e| format!("Dosya olusturulamadi: {}", e))?;
        if let Some(perms) = existing_perms {
            fs::set_permissions(&tmp_path, perms)
                .map_err(|e| format!("Dosya izinleri korunamadı: {}", e))?;
        }
        file.write_all(content.as_bytes())
            .map_err(|e| format!("Dosya yazilamadi: {}", e))?;
        file.flush()
            .map_err(|e| format!("Dosya tamponu bosaltilamadi: {}", e))?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(e) = fs::rename(&tmp_path, target_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Dosya kaydedilemedi: {}", e));
    }

    Ok(())
}

// Guvenlik: Izin verilen dizin kontrolu
fn is_path_allowed(path: &Path) -> Result<(), String> {
    for root in safe_roots() {
        if path.starts_with(root) {
            return Ok(());
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let forbidden_prefixes = [
            "/etc", "/root", "/var", "/usr", "/bin", "/sbin", "/boot", "/dev", "/proc", "/sys",
            "/lib", "/lib64", "/opt", "/srv", "/run", "/snap",
        ];
        for prefix in &forbidden_prefixes {
            if path.starts_with(prefix) {
                return Err("Erişim Reddedildi: Sistem dizinlerine erişim yasaktır.".to_string());
            }
        }
    }

    Err("Erişim izni yok: Sadece kullanıcı klasörleri altında çalışabilirsiniz.".to_string())
}

/// Validates and canonicalizes a path for read-only media protocol streaming.
pub fn validate_preview_media_path(path: &Path) -> Result<PathBuf, String> {
    let canonical = path
        .canonicalize()
        .map_err(|_| "Gecersiz dosya yolu".to_string())?;
    is_path_allowed(&canonical)?;
    Ok(canonical)
}

fn modified_ms_from_meta(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn read_bounded_bytes_with_meta(
    path: &Path,
    meta: &fs::Metadata,
    max_bytes: u64,
    too_large_msg: &str,
    cancel_io: Option<&AtomicBool>,
) -> Result<Vec<u8>, String> {
    if !meta.is_file() {
        return Err("Belirtilen yol bir dosya değil".to_string());
    }
    if meta.len() > max_bytes {
        return Err(too_large_msg.to_string());
    }

    let file = fs::File::open(path).map_err(|_| "Dosya acilamadi".to_string())?;
    let initial_cap = usize::try_from(meta.len()).unwrap_or(0);
    let mut buf = Vec::with_capacity(initial_cap);
    let limit = max_bytes.saturating_add(1);

    if let Some(cancel) = cancel_io {
        let mut reader = file.take(limit);
        let mut chunk = [0u8; BINARY_READ_CHUNK_SIZE];
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err("Dosya okuma iptal edildi".to_string());
            }
            let n = reader
                .read(&mut chunk)
                .map_err(|_| "Dosya okunamadi".to_string())?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
        }
    } else {
        file.take(limit)
            .read_to_end(&mut buf)
            .map_err(|_| "Dosya okunamadi".to_string())?;
    }

    if (buf.len() as u64) > max_bytes {
        return Err(too_large_msg.to_string());
    }

    Ok(buf)
}

fn read_bounded_bytes(path: &Path, max_bytes: u64, too_large_msg: &str) -> Result<Vec<u8>, String> {
    let meta = fs::metadata(path).map_err(|_| "Dosya bilgisi okunamadi".to_string())?;
    read_bounded_bytes_with_meta(path, &meta, max_bytes, too_large_msg, None)
}

fn sniff_file_prefix(path: &Path) -> Result<Vec<u8>, String> {
    let file = fs::File::open(path).map_err(|_| "Dosya acilamadi".to_string())?;
    let mut buf = Vec::with_capacity(BINARY_SNIFF_LEN);
    file.take(BINARY_SNIFF_LEN as u64)
        .read_to_end(&mut buf)
        .map_err(|_| "Dosya okunamadi".to_string())?;
    Ok(buf)
}

fn cmp_name_case_insensitive(a: &str, b: &str) -> std::cmp::Ordering {
    a.bytes()
        .map(|c| c.to_ascii_lowercase())
        .cmp(b.bytes().map(|c| c.to_ascii_lowercase()))
        .then_with(|| a.cmp(b))
}

// Dosya Islemleri

#[derive(Serialize, Deserialize)]
pub struct FileNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub extension: Option<String>,
    pub category: Option<FileCategory>,
    pub children: Option<Vec<FileNode>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileInfo {
    pub path: String,
    pub name: String,
    pub extension: Option<String>,
    pub category: FileCategory,
    pub mime_type: String,
    pub size: u64,
    pub modified_ms: u64,
    pub is_editable: bool,
    pub can_preview: bool,
    pub too_large: bool,
    pub is_executable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenFileResult {
    pub info: FileInfo,
    pub content: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapResult {
    pub workspace_path: String,
    pub files: Vec<FileNode>,
    pub initial_file: Option<OpenFileResult>,
}

struct ArenaNode {
    name: String,
    path: String,
    is_dir: bool,
    extension: Option<String>,
    category: Option<FileCategory>,
    children_indices: Vec<usize>,
}

fn materialize_tree(indices: &[usize], arena: &mut [Option<ArenaNode>]) -> Vec<FileNode> {
    let mut out = Vec::with_capacity(indices.len());
    for &idx in indices {
        if let Some(node) = arena.get_mut(idx).and_then(|slot| slot.take()) {
            let children = if node.is_dir {
                Some(materialize_tree(&node.children_indices, arena))
            } else {
                None
            };
            out.push(FileNode {
                name: node.name,
                path: node.path,
                is_dir: node.is_dir,
                extension: node.extension,
                category: node.category,
                children,
            });
        }
    }
    out
}

/// Builds the workspace file tree breadth-first (BFS) so top-level files and
/// directories are always discovered before deep subdirectories can exhaust
/// `max_entries`. Protected against symlink loops, depth explosion,
/// unreadable subdirectories, heavy build/dependency directories, and shutdown cancellation.
fn build_file_tree_bfs(
    base_dir: &Path,
    max_depth: usize,
    max_entries: usize,
    cancel_io: Option<&AtomicBool>,
) -> Result<Vec<FileNode>, String> {
    let mut arena: Vec<Option<ArenaNode>> = Vec::new();
    let mut root_indices: Vec<usize> = Vec::new();
    let mut queue: VecDeque<(Option<usize>, PathBuf, usize)> = VecDeque::new();
    queue.push_back((None, base_dir.to_path_buf(), 0));

    while let Some((parent_idx, dir_path, depth)) = queue.pop_front() {
        if cancel_io.map_or(false, |flag| flag.load(Ordering::Relaxed)) {
            return Err("Dosya taraması iptal edildi".to_string());
        }

        if arena.len() >= max_entries {
            break;
        }

        let entries = match fs::read_dir(&dir_path) {
            Ok(rd) => rd,
            Err(_) => {
                if parent_idx.is_none() {
                    return Err("Dizin okunamadi".to_string());
                }
                continue;
            }
        };

        let mut level_items: Vec<(String, PathBuf, bool)> = Vec::new();
        for entry in entries.flatten() {
            if cancel_io.map_or(false, |flag| flag.load(Ordering::Relaxed)) {
                return Err("Dosya taraması iptal edildi".to_string());
            }

            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }

            let entry_path = entry.path();
            if !entry_path.starts_with(base_dir) {
                continue;
            }

            let file_name = entry.file_name().to_string_lossy().to_string();
            if file_name.starts_with('.') {
                continue;
            }

            if file_type.is_dir() {
                if is_ignored_dir_name(&file_name) {
                    continue;
                }
                level_items.push((file_name, entry_path, true));
            } else if file_type.is_file() {
                level_items.push((file_name, entry_path, false));
            }
        }

        // Folders first, then files, case-insensitive alphabetical
        level_items.sort_unstable_by(|a, b| {
            b.2.cmp(&a.2)
                .then_with(|| cmp_name_case_insensitive(&a.0, &b.0))
        });

        for (file_name, entry_path, is_dir) in level_items {
            if arena.len() >= max_entries {
                break;
            }

            let node_idx = arena.len();
            let (extension, category) = if is_dir {
                (None, None)
            } else {
                let (ext, cat) = tree_extension_and_category(&entry_path);
                (ext, Some(cat))
            };

            arena.push(Some(ArenaNode {
                name: file_name,
                path: to_display_path(&entry_path),
                is_dir,
                extension,
                category,
                children_indices: Vec::new(),
            }));

            if let Some(p_idx) = parent_idx {
                if let Some(Some(parent)) = arena.get_mut(p_idx) {
                    parent.children_indices.push(node_idx);
                }
            } else {
                root_indices.push(node_idx);
            }

            if is_dir && depth < max_depth {
                queue.push_back((Some(node_idx), entry_path, depth + 1));
            }
        }
    }

    Ok(materialize_tree(&root_indices, &mut arena))
}

fn find_preferred_initial_file(nodes: &[FileNode]) -> Option<&str> {
    let mut first_markdown: Option<&str> = None;
    let mut first_editable: Option<&str> = None;
    let mut first_any: Option<&str> = None;

    let mut stack: Vec<&FileNode> = Vec::with_capacity(nodes.len());
    for node in nodes.iter().rev() {
        stack.push(node);
    }

    while let Some(node) = stack.pop() {
        if !node.is_dir {
            if node.name == "Hosgeldin.md" {
                return Some(node.path.as_str());
            }
            if first_any.is_none() {
                first_any = Some(node.path.as_str());
            }
            if let Some(cat) = node.category {
                if first_markdown.is_none() && cat == FileCategory::Markdown {
                    first_markdown = Some(node.path.as_str());
                }
                if first_editable.is_none() && is_editable_category(cat) {
                    first_editable = Some(node.path.as_str());
                }
            }
        } else if let Some(children) = &node.children {
            for child in children.iter().rev() {
                stack.push(child);
            }
        }
    }

    first_markdown.or(first_editable).or(first_any)
}

pub fn list_files_sync(path: &str) -> Result<Vec<FileNode>, String> {
    list_files_sync_cancellable(path, None)
}

fn list_files_sync_cancellable(
    path: &str,
    cancel_io: Option<&AtomicBool>,
) -> Result<Vec<FileNode>, String> {
    if path.trim().is_empty() {
        return Err("Bir dizin yolu gir".to_string());
    }

    let base_path = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    is_path_allowed(&base_path)?;

    build_file_tree_bfs(&base_path, MAX_TREE_DEPTH, MAX_TREE_ENTRIES, cancel_io)
}

#[tauri::command]
pub async fn list_files(
    path: String,
    state: tauri::State<'_, AppLifecycleState>,
) -> Result<Vec<FileNode>, String> {
    let cancel_io = state.cancel_io.clone();
    tauri::async_runtime::spawn_blocking(move || list_files_sync_cancellable(&path, Some(&cancel_io)))
        .await
        .map_err(|_| "Dosya listeleme görevi başarısız oldu".to_string())?
}

/// Inspects and (when editable and within size limits) reads a file in a single
/// canonicalize + metadata + file-read pass.
pub fn open_file_sync(path: &str) -> Result<OpenFileResult, String> {
    let file_path = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| "Gecersiz dosya yolu".to_string())?;

    is_path_allowed(&file_path)?;

    let meta = fs::metadata(&file_path).map_err(|_| "Dosya bilgisi okunamadi".to_string())?;
    if !meta.is_file() {
        return Err("Belirtilen yol bir dosya değil".to_string());
    }

    let size = meta.len();
    let name = file_path
        .file_name()
        .ok_or_else(|| "Gecersiz dosya adi".to_string())?
        .to_string_lossy()
        .to_string();
    let (extension, classification) = classify_and_extract_ext(&file_path);
    let is_executable = is_dangerous_executable_with_meta(&file_path, Some(&meta));

    let mut content: Option<String> = None;
    let mut grew_too_large = false;

    let category = match classification {
        ExtensionClassification::Known(cat) if is_editable_category(cat) => {
            if size == 0 {
                content = Some(String::new());
                cat
            } else if size <= MAX_TEXT_FILE_SIZE {
                match read_bounded_bytes_with_meta(
                    &file_path,
                    &meta,
                    MAX_TEXT_FILE_SIZE,
                    "too_large",
                    None,
                ) {
                    Ok(bytes) => {
                        let sniff_end = bytes.len().min(BINARY_SNIFF_LEN);
                        let truncated = bytes.len() > sniff_end;
                        if is_probably_binary(&bytes[..sniff_end], truncated) {
                            FileCategory::Binary
                        } else {
                            match String::from_utf8(bytes) {
                                Ok(text) => {
                                    content = Some(text);
                                    cat
                                }
                                Err(_) => FileCategory::Binary,
                            }
                        }
                    }
                    Err(err) if err == "too_large" => {
                        grew_too_large = true;
                        cat
                    }
                    Err(err) => return Err(err),
                }
            } else {
                cat
            }
        }
        ExtensionClassification::Known(cat) => cat,
        ExtensionClassification::Unknown => {
            if size == 0 {
                content = Some(String::new());
                FileCategory::Text
            } else if size <= MAX_TEXT_FILE_SIZE {
                match read_bounded_bytes_with_meta(
                    &file_path,
                    &meta,
                    MAX_TEXT_FILE_SIZE,
                    "too_large",
                    None,
                ) {
                    Ok(bytes) => {
                        let sniff_end = bytes.len().min(BINARY_SNIFF_LEN);
                        let truncated = bytes.len() > sniff_end;
                        if is_probably_binary(&bytes[..sniff_end], truncated) {
                            FileCategory::Binary
                        } else {
                            match String::from_utf8(bytes) {
                                Ok(text) => {
                                    content = Some(text);
                                    FileCategory::Text
                                }
                                Err(_) => FileCategory::Binary,
                            }
                        }
                    }
                    Err(err) if err == "too_large" => FileCategory::Binary,
                    Err(err) => return Err(err),
                }
            } else {
                FileCategory::Binary
            }
        }
    };

    let is_editable = is_editable_category(category);
    let can_preview = is_preview_category(category);
    let too_large = grew_too_large
        || (is_editable && size > MAX_TEXT_FILE_SIZE)
        || (can_preview && size > MAX_PREVIEW_FILE_SIZE);

    let raw_mime = mime_type_for_extension(extension.as_deref());
    let mime_type = if is_editable && raw_mime == "application/octet-stream" {
        "text/plain; charset=utf-8".to_string()
    } else {
        raw_mime.to_string()
    };

    Ok(OpenFileResult {
        info: FileInfo {
            path: to_display_path(&file_path),
            name,
            extension,
            category,
            mime_type,
            size,
            modified_ms: modified_ms_from_meta(&meta),
            is_editable,
            can_preview,
            too_large,
            is_executable,
        },
        content,
    })
}

#[tauri::command]
pub async fn open_file(path: String) -> Result<OpenFileResult, String> {
    tauri::async_runtime::spawn_blocking(move || open_file_sync(&path))
        .await
        .map_err(|_| "Dosya açma görevi başarısız oldu".to_string())?
}

fn bootstrap_workspace_with_fallback<F>(
    saved_path: Option<&str>,
    cancel_io: Option<&AtomicBool>,
    fallback_dir: F,
) -> Result<BootstrapResult, String>
where
    F: FnOnce() -> Result<PathBuf, String>,
{
    let workspace_dir = saved_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| PathBuf::from(s).canonicalize().ok())
        .filter(|p| is_path_allowed(p).is_ok() && p.is_dir());

    let workspace_dir = match workspace_dir {
        Some(dir) => dir,
        None => fallback_dir()?,
    };

    let files = build_file_tree_bfs(&workspace_dir, MAX_TREE_DEPTH, MAX_TREE_ENTRIES, cancel_io)?;
    let preferred_path = find_preferred_initial_file(&files).map(|s| s.to_string());
    let initial_file = preferred_path.and_then(|p| open_file_sync(&p).ok());

    Ok(BootstrapResult {
        workspace_path: to_display_path(&workspace_dir),
        files,
        initial_file,
    })
}

pub fn bootstrap_workspace_sync(
    saved_path: Option<&str>,
    cancel_io: Option<&AtomicBool>,
) -> Result<BootstrapResult, String> {
    bootstrap_workspace_with_fallback(saved_path, cancel_io, get_default_path_buf_sync)
}

#[tauri::command]
pub async fn bootstrap_workspace(
    saved_path: Option<String>,
    state: tauri::State<'_, AppLifecycleState>,
) -> Result<BootstrapResult, String> {
    let cancel_io = state.cancel_io.clone();
    tauri::async_runtime::spawn_blocking(move || {
        bootstrap_workspace_sync(saved_path.as_deref(), Some(&cancel_io))
    })
    .await
    .map_err(|_| "Çalışma alanı başlatma görevi başarısız oldu".to_string())?
}

pub fn inspect_file_sync(path: &str) -> Result<FileInfo, String> {
    let file_path = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| "Gecersiz dosya yolu".to_string())?;

    is_path_allowed(&file_path)?;

    let meta = fs::metadata(&file_path).map_err(|_| "Dosya bilgisi okunamadi".to_string())?;
    if !meta.is_file() {
        return Err("Belirtilen yol bir dosya değil".to_string());
    }

    let size = meta.len();
    let name = file_path
        .file_name()
        .ok_or_else(|| "Gecersiz dosya adi".to_string())?
        .to_string_lossy()
        .to_string();
    let (extension, classification) = classify_and_extract_ext(&file_path);

    let category = match classification {
        ExtensionClassification::Known(cat) if is_editable_category(cat) => {
            if size > 0 && size <= MAX_TEXT_FILE_SIZE {
                let sample = sniff_file_prefix(&file_path)?;
                let truncated = size > (sample.len() as u64);
                if is_probably_binary(&sample, truncated) {
                    FileCategory::Binary
                } else {
                    cat
                }
            } else {
                cat
            }
        }
        ExtensionClassification::Known(cat) => cat,
        ExtensionClassification::Unknown => {
            if size == 0 {
                FileCategory::Text
            } else if size <= MAX_TEXT_FILE_SIZE {
                let sample = sniff_file_prefix(&file_path)?;
                let truncated = size > (sample.len() as u64);
                if is_probably_binary(&sample, truncated) {
                    FileCategory::Binary
                } else {
                    FileCategory::Text
                }
            } else {
                FileCategory::Binary
            }
        }
    };

    let is_editable = is_editable_category(category);
    let can_preview = is_preview_category(category);
    let too_large = (is_editable && size > MAX_TEXT_FILE_SIZE)
        || (can_preview && size > MAX_PREVIEW_FILE_SIZE);
    let is_executable = is_dangerous_executable_with_meta(&file_path, Some(&meta));

    let raw_mime = mime_type_for_extension(extension.as_deref());
    let mime_type = if is_editable && raw_mime == "application/octet-stream" {
        "text/plain; charset=utf-8".to_string()
    } else {
        raw_mime.to_string()
    };

    Ok(FileInfo {
        path: to_display_path(&file_path),
        name,
        extension,
        category,
        mime_type,
        size,
        modified_ms: modified_ms_from_meta(&meta),
        is_editable,
        can_preview,
        too_large,
        is_executable,
    })
}

#[tauri::command]
pub async fn inspect_file(path: String) -> Result<FileInfo, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_file_sync(&path))
        .await
        .map_err(|_| "Dosya inceleme görevi başarısız oldu".to_string())?
}

fn get_default_path_buf_sync() -> Result<PathBuf, String> {
    let base_dir = dirs::data_local_dir()
        .or_else(dirs::document_dir)
        .or_else(dirs::home_dir)
        .ok_or("Uygulama veri dizini bulunamadı")?;

    let default_path = base_dir.join("PetBottle");

    if !default_path.exists() {
        fs::create_dir_all(&default_path)
            .map_err(|_| "Varsayılan veri klasörü oluşturulamadı".to_string())?;

        let welcome_file = default_path.join("Hosgeldin.md");
        let welcome_content = "# PetBottle'a Hoşgeldiniz!\n\nPetBottle, markdown tabanlı modern bir not ve çalışma alanı uygulamasıdır. Notlarınızı, kod ve metin dosyalarınızı güvenle oluşturun, düzenleyin; görsel ve belgelerinizi önizleyin.\n\n## Nasıl Kullanılır?\n\n- **/** (slash) tuşuna basarak blok türünü seçebilirsiniz (Başlık, Liste, Kod, Bilgi Kutusu, Açılır Blok vb.)\n- **Markdown kısayollarını** doğrudan yazabilirsiniz (`#`, `-`, `1.`, `[ ]`, `>`, ```, `**kalın**`, `*italik*`)\n- Metin seçtiğinizde açılan **hızlı biçimlendirme çubuğu** ile stil verebilirsiniz\n- Sol panelden `.md`, `.txt`, `.json`, `.py`, `.ts` gibi farklı dosya türleri oluşturup düzenleyebilirsiniz\n\n## Klavye Kısayolları\n\n- **Ctrl + S** - Kaydet\n- **Ctrl + Z** - Geri Al\n- **Ctrl + Shift + Z / Ctrl + Y** - İleri Al\n- **Ctrl + B / I / E** - Kalın / İtalik / Kod\n\n---\n\nİyi çalışmalar! Yeni notlar veya dosyalar oluşturmak için sol paneli kullanabilirsiniz.\n";
        fs::write(&welcome_file, welcome_content).ok();
    }

    Ok(default_path.canonicalize().unwrap_or(default_path))
}

pub fn get_default_path_sync() -> Result<String, String> {
    let resolved = get_default_path_buf_sync()?;
    Ok(to_display_path(&resolved))
}

#[tauri::command]
pub async fn get_default_path() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(get_default_path_sync)
        .await
        .map_err(|_| "Varsayılan dizin görevi başarısız oldu".to_string())?
}

pub fn check_path_exists_sync(path: &str) -> bool {
    let path_buf = PathBuf::from(path);

    if let Ok(canonical_path) = path_buf.canonicalize() {
        if is_path_allowed(&canonical_path).is_ok() {
            return canonical_path.exists();
        }
    }
    false
}

#[tauri::command]
pub async fn check_path_exists(path: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || check_path_exists_sync(&path))
        .await
        .unwrap_or(false)
}

pub fn read_file_content_sync(path: &str) -> Result<String, String> {
    let file_path = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| "Gecersiz dosya yolu".to_string())?;

    is_path_allowed(&file_path)?;

    let bytes = read_bounded_bytes(
        &file_path,
        MAX_TEXT_FILE_SIZE,
        "Dosya metin editörü için çok büyük (maks. 10 MB)",
    )?;

    let sniff_end = bytes.len().min(BINARY_SNIFF_LEN);
    let truncated = bytes.len() > sniff_end;
    if is_probably_binary(&bytes[..sniff_end], truncated) {
        return Err("İkili dosya metin olarak okunamıyor".to_string());
    }

    String::from_utf8(bytes).map_err(|_| "Dosya geçerli UTF-8 metin değil".to_string())
}

#[tauri::command]
pub async fn read_file_content(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_file_content_sync(&path))
        .await
        .map_err(|_| "Dosya okuma görevi başarısız oldu".to_string())?
}

pub fn read_file_binary_bytes(path: &str) -> Result<Vec<u8>, String> {
    read_file_binary_bytes_cancellable(path, None)
}

fn read_file_binary_bytes_cancellable(
    path: &str,
    cancel_io: Option<&AtomicBool>,
) -> Result<Vec<u8>, String> {
    let file_path = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| "Gecersiz dosya yolu".to_string())?;

    is_path_allowed(&file_path)?;

    let meta = fs::metadata(&file_path).map_err(|_| "Dosya bilgisi okunamadi".to_string())?;
    read_bounded_bytes_with_meta(
        &file_path,
        &meta,
        MAX_PREVIEW_FILE_SIZE,
        "Dosya önizleme sınırını (50 MB) aşıyor",
        cancel_io,
    )
}

#[tauri::command]
pub async fn read_file_binary(
    path: String,
    state: tauri::State<'_, AppLifecycleState>,
) -> Result<tauri::ipc::Response, String> {
    let cancel_io = state.cancel_io.clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        read_file_binary_bytes_cancellable(&path, Some(&cancel_io))
    })
    .await
    .map_err(|_| "İkili dosya okuma görevi başarısız oldu".to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Opens a file safely: non-executable files open with the OS default app,
/// while executable files/scripts are revealed in the file manager instead of
/// being executed directly.
#[tauri::command]
pub async fn open_in_default_app(app: tauri::AppHandle, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let file_path = PathBuf::from(&path)
            .canonicalize()
            .map_err(|_| "Gecersiz dosya yolu".to_string())?;

        is_path_allowed(&file_path)?;

        let meta = fs::metadata(&file_path).map_err(|_| "Dosya bulunamadi".to_string())?;
        let dangerous = is_dangerous_executable_with_meta(&file_path, Some(&meta));
        let display_path = to_display_path(&file_path);

        if dangerous {
            app.opener()
                .reveal_item_in_dir(&display_path)
                .map_err(|e| format!("Dosya klasörde gösterilemedi: {}", e))
        } else {
            app.opener()
                .open_path(&display_path, None::<&str>)
                .map_err(|e| format!("Dosya sistem uygulamasıyla açılamadı: {}", e))
        }
    })
    .await
    .map_err(|_| "Dosya açma görevi başarısız oldu".to_string())?
}

pub fn save_file_content_sync(path: &str, content: &str) -> Result<(), String> {
    let file_path = PathBuf::from(path);

    let raw_name = file_path
        .file_name()
        .ok_or_else(|| "Gecersiz dosya adi".to_string())?
        .to_string_lossy();
    let file_name = validate_entry_name(&raw_name, "Dosya adı")?;

    let parent = file_path
        .parent()
        .ok_or_else(|| "Ust klasor bulunamadi".to_string())?;

    let canonical_parent = parent
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    is_path_allowed(&canonical_parent)?;

    if (content.len() as u64) > MAX_TEXT_FILE_SIZE {
        return Err("Dosya metin kaydetme sınırını (10 MB) aşıyor".to_string());
    }

    let full_path = canonical_parent.join(file_name);

    if !full_path.starts_with(&canonical_parent) {
        return Err("Dosya yolu izin verilen dizin dışında".to_string());
    }

    if let ExtensionClassification::Known(cat) = classify_path(&full_path) {
        if !is_editable_category(cat) {
            return Err("Bu dosya türü metin olarak kaydedilemez".to_string());
        }
    }

    atomic_write_str(&full_path, content)
}

#[tauri::command]
pub async fn save_file_content(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || save_file_content_sync(&path, &content))
        .await
        .map_err(|_| "Dosya kaydetme görevi başarısız oldu".to_string())?
}

pub fn create_file_sync(directory: &str, filename: &str) -> Result<String, String> {
    let dir_path = PathBuf::from(directory);

    let canonical_dir = dir_path
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    is_path_allowed(&canonical_dir)?;

    let clean_name = validate_entry_name(filename, "Dosya adı")?;

    let clean_path = Path::new(&clean_name);
    let clean_classification = classify_path(clean_path);

    let final_name = if has_explicit_extension(&clean_name)
        || clean_classification != ExtensionClassification::Unknown
    {
        if let ExtensionClassification::Known(cat) = clean_classification {
            if !is_editable_category(cat) {
                return Err(
                    "Yeni dosya yalnızca metin, Markdown veya kod formatında oluşturulabilir"
                        .to_string(),
                );
            }
        }
        clean_name
    } else {
        format!("{}.md", clean_name)
    };

    let file_path = canonical_dir.join(&final_name);

    if !file_path.starts_with(&canonical_dir) {
        return Err("Dosya yolu izin verilen dizin dışında".to_string());
    }

    if file_path.exists() {
        return Err("Bu isimde bir dosya zaten mevcut".to_string());
    }

    let initial_content = match classify_path(&file_path) {
        ExtensionClassification::Known(FileCategory::Markdown) => {
            let title = file_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&final_name);
            format!("# {}\n\n", title)
        }
        _ => String::new(),
    };

    atomic_write_str(&file_path, &initial_content)?;

    Ok(final_name)
}

#[tauri::command]
pub async fn create_file(directory: String, filename: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || create_file_sync(&directory, &filename))
        .await
        .map_err(|_| "Dosya oluşturma görevi başarısız oldu".to_string())?
}

pub fn delete_file_sync(directory: &str, filename: &str) -> Result<(), String> {
    let dir_path = PathBuf::from(directory);

    let canonical_dir = dir_path
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    is_path_allowed(&canonical_dir)?;

    let clean_name = validate_entry_name(filename, "Dosya adı")?;
    let file_path = canonical_dir.join(&clean_name);

    if !file_path.starts_with(&canonical_dir) {
        return Err("Dosya yolu izin verilen dizin dışında".to_string());
    }

    let sym_meta =
        fs::symlink_metadata(&file_path).map_err(|_| "Dosya bulunamadi".to_string())?;

    if sym_meta.file_type().is_symlink() {
        return Err("Sembolik bağlantılar silinemez".to_string());
    }

    if !sym_meta.file_type().is_file() {
        return Err("Bu bir klasör".to_string());
    }

    fs::remove_file(&file_path).map_err(|e| format!("Dosya silinemedi: {}", e))?;

    Ok(())
}

#[tauri::command]
pub async fn delete_file(directory: String, filename: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || delete_file_sync(&directory, &filename))
        .await
        .map_err(|_| "Dosya silme görevi başarısız oldu".to_string())?
}

pub fn rename_file_sync(old_path: &str, new_name: &str) -> Result<(), String> {
    let old = PathBuf::from(old_path)
        .canonicalize()
        .map_err(|_| "Gecersiz Dizin".to_string())?;

    is_path_allowed(&old)?;

    if !old.is_file() {
        return Err("Bu bir klasor".to_string());
    }

    let clean_name = validate_entry_name(new_name, "Dosya adı")?;

    let parent = old
        .parent()
        .ok_or_else(|| "Üst dizin bulunamadı".to_string())?;
    is_path_allowed(parent)?;

    let final_name = if has_explicit_extension(&clean_name)
        || classify_path(Path::new(&clean_name)) != ExtensionClassification::Unknown
    {
        clean_name
    } else if let Some(orig_ext) = old.extension().and_then(|e| e.to_str()) {
        format!("{}.{}", clean_name, orig_ext)
    } else {
        clean_name
    };

    let new_path = parent.join(&final_name);
    if !new_path.starts_with(parent) {
        return Err("Dosya yolu izin verilen dizin dışında".to_string());
    }

    if new_path.exists() {
        return Err("Bu isimde bir dosya zaten var".to_string());
    }

    fs::rename(old, new_path).map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn rename_file(old_path: String, new_name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || rename_file_sync(&old_path, &new_name))
        .await
        .map_err(|_| "Yeniden adlandırma görevi başarısız oldu".to_string())?
}

pub fn create_directory_sync(directory: &str, dirname: &str) -> Result<String, String> {
    let dir_path = PathBuf::from(directory);

    let canonical_dir = dir_path
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    is_path_allowed(&canonical_dir)?;

    let clean_name = validate_entry_name(dirname, "Klasör adı")?;
    let new_dir_path = canonical_dir.join(&clean_name);

    if !new_dir_path.starts_with(&canonical_dir) {
        return Err("Klasör yolu izin verilen dizin dışında".to_string());
    }

    if new_dir_path.exists() {
        return Err("Bu isimde bir klasör veya dosya zaten mevcut".to_string());
    }

    fs::create_dir(&new_dir_path).map_err(|e| format!("Klasör oluşturulamadı: {}", e))?;

    Ok(clean_name)
}

#[tauri::command]
pub async fn create_directory(directory: String, dirname: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || create_directory_sync(&directory, &dirname))
        .await
        .map_err(|_| "Klasör oluşturma görevi başarısız oldu".to_string())?
}

pub fn delete_directory_sync(directory: &str, dirname: &str) -> Result<(), String> {
    let dir_path = PathBuf::from(directory);

    let canonical_dir = dir_path
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    is_path_allowed(&canonical_dir)?;

    let clean_name = validate_entry_name(dirname, "Klasör adı")?;
    let target_dir_path = canonical_dir.join(&clean_name);

    if !target_dir_path.starts_with(&canonical_dir) {
        return Err("Klasör yolu izin verilen dizin dışında".to_string());
    }

    let sym_meta =
        fs::symlink_metadata(&target_dir_path).map_err(|_| "Klasör bulunamadı".to_string())?;

    if sym_meta.file_type().is_symlink() {
        return Err("Sembolik bağlantılar silinemez".to_string());
    }

    if !sym_meta.file_type().is_dir() {
        return Err("Belirtilen yol bir klasör değil".to_string());
    }

    fs::remove_dir_all(&target_dir_path).map_err(|e| format!("Klasör silinemedi: {}", e))?;

    Ok(())
}

#[tauri::command]
pub async fn delete_directory(directory: String, dirname: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || delete_directory_sync(&directory, &dirname))
        .await
        .map_err(|_| "Klasör silme görevi başarısız oldu".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir() -> PathBuf {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("test_tmp_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("failed to create temp test dir");
        dir
    }

    #[cfg(unix)]
    #[test]
    fn test_list_files_skips_symlink_loop_and_outside_links() {
        let tmp_dir = make_temp_dir();
        let note_path = tmp_dir.join("note.md");
        fs::write(&note_path, "# Note\n").unwrap();

        std::os::unix::fs::symlink(&tmp_dir, tmp_dir.join("loop_dir")).unwrap();
        std::os::unix::fs::symlink("/etc", tmp_dir.join("etc_link")).unwrap();

        let result = list_files_sync(&tmp_dir.to_string_lossy());
        let _ = fs::remove_dir_all(&tmp_dir);

        let nodes = result.expect("list_files should succeed without looping");
        assert_eq!(nodes.len(), 1);
        assert_eq!(nodes[0].name, "note.md");
    }

    #[cfg(unix)]
    #[test]
    fn test_list_files_skips_unreadable_subdirectory() {
        use std::os::unix::fs::PermissionsExt;

        let tmp_dir = make_temp_dir();
        fs::write(tmp_dir.join("note.md"), "# Note\n").unwrap();
        let locked = tmp_dir.join("locked");
        fs::create_dir(&locked).unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();

        let unreadable = fs::read_dir(&locked).is_err();

        let result = list_files_sync(&tmp_dir.to_string_lossy());
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        let _ = fs::remove_dir_all(&tmp_dir);

        if unreadable {
            let nodes = result.expect("okunamayan alt klasor tum agaci bozmamali");
            assert!(nodes.iter().any(|n| n.name == "note.md"));
        }
    }

    #[test]
    fn test_bfs_tree_preserves_root_files_when_subdirectory_exceeds_budget() {
        let tmp_dir = make_temp_dir();
        let big_sub = tmp_dir.join("aaa_huge_dir");
        fs::create_dir(&big_sub).unwrap();
        for i in 0..20 {
            fs::write(big_sub.join(format!("item_{:02}.txt", i)), "x").unwrap();
        }
        fs::write(tmp_dir.join("zzz_root.md"), "# Root\n").unwrap();

        let canonical = tmp_dir.canonicalize().unwrap();
        let nodes = build_file_tree_bfs(&canonical, MAX_TREE_DEPTH, 6, None).unwrap();
        let _ = fs::remove_dir_all(&tmp_dir);

        // Root folder + zzz_root.md must both be present even with a tiny 6-node cap
        assert!(nodes.iter().any(|n| n.name == "aaa_huge_dir"));
        assert!(nodes.iter().any(|n| n.name == "zzz_root.md"));
    }

    #[test]
    fn test_rename_file_blocks_traversal_and_preserves_dots() {
        let tmp_dir = make_temp_dir();
        let dir_str = tmp_dir.to_string_lossy().to_string();
        let created = create_file_sync(&dir_str, "a").unwrap();
        let old_path = tmp_dir.join(&created).to_string_lossy().to_string();

        assert!(rename_file_sync(&old_path, "../../evil.md").is_err());
        assert!(rename_file_sync(&old_path, "/tmp/evil.md").is_err());

        assert!(rename_file_sync(&old_path, "not.v1.2").is_ok());
        assert!(tmp_dir.join("not.v1.2.md").exists());

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_save_file_content_atomic_leaves_no_tmp_files() {
        let tmp_dir = make_temp_dir();
        let file_path = tmp_dir.join("doc.md");
        let path_str = file_path.to_string_lossy().to_string();

        save_file_content_sync(&path_str, "# Initial\n").unwrap();
        save_file_content_sync(&path_str, "# Updated\n").unwrap();

        let content = fs::read_to_string(&file_path).unwrap();
        assert_eq!(content, "# Updated\n");

        let entries: Vec<String> = fs::read_dir(&tmp_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        let _ = fs::remove_dir_all(&tmp_dir);

        assert!(entries.iter().all(|name| !name.ends_with(".tmp")));
        assert_eq!(entries, vec!["doc.md".to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn test_save_file_preserves_unix_permissions_and_rejects_symlinks() {
        use std::os::unix::fs::PermissionsExt;

        let tmp_dir = make_temp_dir();
        let script = tmp_dir.join("deploy.sh");
        fs::write(&script, "#!/bin/sh\necho hi\n").unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();

        save_file_content_sync(&script.to_string_lossy(), "#!/bin/sh\necho updated\n").unwrap();
        let mode = fs::metadata(&script).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o755);

        let link = tmp_dir.join("link.sh");
        std::os::unix::fs::symlink(&script, &link).unwrap();
        assert!(save_file_content_sync(&link.to_string_lossy(), "nope").is_err());

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_list_files_includes_multiple_file_types_and_categories() {
        let tmp_dir = make_temp_dir();
        fs::write(tmp_dir.join("note.md"), "# Hi\n").unwrap();
        fs::write(tmp_dir.join("notes.txt"), "plain text").unwrap();
        fs::write(tmp_dir.join("script.py"), "print(1)\n").unwrap();
        fs::write(tmp_dir.join("photo.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        fs::write(tmp_dir.join("doc.pdf"), b"%PDF-1.4").unwrap();
        fs::write(tmp_dir.join("archive.zip"), b"PK\x03\x04").unwrap();
        fs::write(tmp_dir.join(".hidden"), "secret").unwrap();

        let nodes = list_files_sync(&tmp_dir.to_string_lossy()).unwrap();
        let _ = fs::remove_dir_all(&tmp_dir);

        let names: Vec<&str> = nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "archive.zip",
                "doc.pdf",
                "note.md",
                "notes.txt",
                "photo.png",
                "script.py"
            ]
        );
        assert_eq!(nodes[0].category, Some(FileCategory::Binary));
        assert_eq!(nodes[1].category, Some(FileCategory::Pdf));
        assert_eq!(nodes[2].category, Some(FileCategory::Markdown));
        assert_eq!(nodes[3].category, Some(FileCategory::Text));
        assert_eq!(nodes[4].category, Some(FileCategory::Image));
        assert_eq!(nodes[5].category, Some(FileCategory::Code));
        assert_eq!(nodes[5].extension.as_deref(), Some("py"));
    }

    #[test]
    fn test_inspect_file_detects_text_code_binary_and_utf8_boundary() {
        let tmp_dir = make_temp_dir();

        let py_path = tmp_dir.join("app.py");
        fs::write(&py_path, "x = 1\n").unwrap();
        let py_info = inspect_file_sync(&py_path.to_string_lossy()).unwrap();
        assert_eq!(py_info.category, FileCategory::Code);
        assert!(py_info.is_editable);
        assert!(!py_info.can_preview);
        assert!(!py_info.too_large);

        let empty_path = tmp_dir.join("empty_notes");
        fs::write(&empty_path, b"").unwrap();
        let empty_info = inspect_file_sync(&empty_path.to_string_lossy()).unwrap();
        assert_eq!(empty_info.category, FileCategory::Text);
        assert!(empty_info.is_editable);

        // Unknown extension with valid UTF-8 text split across BINARY_SNIFF_LEN boundary
        let custom_text = tmp_dir.join("custom.myext");
        let mut payload = vec![b'a'; BINARY_SNIFF_LEN - 1];
        payload.extend_from_slice("ş".as_bytes());
        payload.extend_from_slice(b" tail");
        fs::write(&custom_text, &payload).unwrap();
        let custom_info = inspect_file_sync(&custom_text.to_string_lossy()).unwrap();
        assert_eq!(custom_info.category, FileCategory::Text);
        assert!(custom_info.is_editable);

        // Short corrupt UTF-8 file (< 8192 bytes) ending with lone lead byte MUST be Binary
        let short_corrupt = tmp_dir.join("broken.txt");
        fs::write(&short_corrupt, &[b'a', b'b', 0xC5]).unwrap();
        let corrupt_info = inspect_file_sync(&short_corrupt.to_string_lossy()).unwrap();
        assert_eq!(corrupt_info.category, FileCategory::Binary);
        assert!(!corrupt_info.is_editable);

        // Binary bytes disguised with .txt extension
        let fake_txt = tmp_dir.join("fake.txt");
        fs::write(&fake_txt, b"hello\x00world\x01\x02").unwrap();
        let fake_info = inspect_file_sync(&fake_txt.to_string_lossy()).unwrap();
        assert_eq!(fake_info.category, FileCategory::Binary);
        assert!(!fake_info.is_editable);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_read_save_create_rename_delete_non_markdown_files() {
        let tmp_dir = make_temp_dir();
        let dir_str = tmp_dir.to_string_lossy().to_string();

        let md_name = create_file_sync(&dir_str, "Toplanti").unwrap();
        assert_eq!(md_name, "Toplanti.md");
        assert!(
            read_file_content_sync(&tmp_dir.join(&md_name).to_string_lossy())
                .unwrap()
                .starts_with("# Toplanti")
        );

        let json_name = create_file_sync(&dir_str, "config.json").unwrap();
        assert_eq!(json_name, "config.json");
        let json_path = tmp_dir.join(&json_name).to_string_lossy().to_string();
        assert_eq!(read_file_content_sync(&json_path).unwrap(), "");

        let makefile_name = create_file_sync(&dir_str, "Makefile").unwrap();
        assert_eq!(makefile_name, "Makefile");

        assert!(create_file_sync(&dir_str, "photo.png").is_err());

        save_file_content_sync(&json_path, "{\"ok\":true}\n").unwrap();
        assert_eq!(
            read_file_content_sync(&json_path).unwrap(),
            "{\"ok\":true}\n"
        );
        let png_path = tmp_dir.join("img.png");
        fs::write(&png_path, b"\x89PNG\r\n\x1a\n").unwrap();
        assert!(save_file_content_sync(&png_path.to_string_lossy(), "bad").is_err());
        assert_eq!(
            read_file_binary_bytes(&png_path.to_string_lossy()).unwrap(),
            b"\x89PNG\r\n\x1a\n"
        );

        rename_file_sync(&json_path, "settings.v2").unwrap();
        let renamed_json = tmp_dir.join("settings.v2.json");
        assert!(renamed_json.exists());
        rename_file_sync(&renamed_json.to_string_lossy(), "settings.yaml").unwrap();
        assert!(tmp_dir.join("settings.yaml").exists());

        delete_file_sync(&dir_str, "settings.yaml").unwrap();
        assert!(!tmp_dir.join("settings.yaml").exists());

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_delete_file_and_directory_refuse_symlinks() {
        let tmp_dir = make_temp_dir();
        let target = tmp_dir.join("real.txt");
        fs::write(&target, "keep").unwrap();
        let link = tmp_dir.join("link.txt");
        std::os::unix::fs::symlink(&target, &link).unwrap();

        let res = delete_file_sync(&tmp_dir.to_string_lossy(), "link.txt");
        assert!(res.is_err());
        assert!(target.exists());

        let real_dir = tmp_dir.join("real_dir");
        fs::create_dir(&real_dir).unwrap();
        let dir_link = tmp_dir.join("dir_link");
        std::os::unix::fs::symlink(&real_dir, &dir_link).unwrap();

        let dir_res = delete_directory_sync(&tmp_dir.to_string_lossy(), "dir_link");
        assert!(dir_res.is_err());
        assert!(real_dir.exists());

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_read_file_content_rejects_binary_and_size_constants_sane() {
        assert!(MAX_TEXT_FILE_SIZE < MAX_PREVIEW_FILE_SIZE);
        let tmp_dir = make_temp_dir();
        let bin_path = tmp_dir.join("data.bin");
        fs::write(&bin_path, b"\x00\x01\x02\x03").unwrap();
        assert!(read_file_content_sync(&bin_path.to_string_lossy()).is_err());
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_open_file_sync_editable_binary_and_utf8_fallback() {
        let tmp_dir = make_temp_dir();

        // 1. Editable markdown returns info + content in one pass
        let md_path = tmp_dir.join("note.md");
        fs::write(&md_path, "# Merhaba\n\nİçerik").unwrap();
        let md_res = open_file_sync(&md_path.to_string_lossy()).unwrap();
        assert_eq!(md_res.info.category, FileCategory::Markdown);
        assert!(md_res.info.is_editable);
        assert!(!md_res.info.too_large);
        assert_eq!(md_res.content.as_deref(), Some("# Merhaba\n\nİçerik"));

        // 2. Previewable image returns info without reading content string
        let img_path = tmp_dir.join("pic.png");
        fs::write(&img_path, b"\x89PNG\r\n\x1a\n").unwrap();
        let img_res = open_file_sync(&img_path.to_string_lossy()).unwrap();
        assert_eq!(img_res.info.category, FileCategory::Image);
        assert!(!img_res.info.is_editable);
        assert!(img_res.info.can_preview);
        assert_eq!(img_res.content, None);

        // 3. File passing 8 KB ASCII prefix but containing invalid UTF-8 later falls back cleanly to Binary
        let bad_utf8_path = tmp_dir.join("late_corrupt.txt");
        let mut bad_bytes = vec![b'a'; BINARY_SNIFF_LEN + 64];
        bad_bytes.extend_from_slice(&[0xFF, 0xFE]);
        fs::write(&bad_utf8_path, &bad_bytes).unwrap();
        let bad_res = open_file_sync(&bad_utf8_path.to_string_lossy()).unwrap();
        assert_eq!(bad_res.info.category, FileCategory::Binary);
        assert!(!bad_res.info.is_editable);
        assert_eq!(bad_res.content, None);

        // 4. Empty unknown extension file is editable text with empty string content
        let empty_path = tmp_dir.join("scratch");
        fs::write(&empty_path, b"").unwrap();
        let empty_res = open_file_sync(&empty_path.to_string_lossy()).unwrap();
        assert_eq!(empty_res.info.category, FileCategory::Text);
        assert!(empty_res.info.is_editable);
        assert_eq!(empty_res.content.as_deref(), Some(""));

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_bfs_tree_skips_heavy_ignored_directories_and_respects_cancel() {
        let tmp_dir = make_temp_dir();
        fs::write(tmp_dir.join("readme.md"), "# Keep").unwrap();
        fs::create_dir_all(tmp_dir.join("src")).unwrap();
        fs::write(tmp_dir.join("src").join("main.rs"), "fn main() {}").unwrap();

        for ignored in [
            "node_modules",
            "target",
            "dist",
            "build",
            "__pycache__",
            "venv",
            "vendor",
            "out",
            "coverage",
        ] {
            let dir = tmp_dir.join(ignored);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("junk.txt"), "ignore me").unwrap();
        }

        let canonical = tmp_dir.canonicalize().unwrap();
        let nodes = build_file_tree_bfs(&canonical, MAX_TREE_DEPTH, MAX_TREE_ENTRIES, None).unwrap();
        let names: Vec<&str> = nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, vec!["src", "readme.md"]);

        // Pre-set cancellation flag aborts traversal immediately
        let cancel = AtomicBool::new(true);
        let cancelled = build_file_tree_bfs(&canonical, MAX_TREE_DEPTH, MAX_TREE_ENTRIES, Some(&cancel));
        assert!(cancelled.is_err());

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_bootstrap_workspace_prefers_markdown_and_falls_back_when_invalid() {
        let tmp_dir = make_temp_dir();
        fs::write(tmp_dir.join("a_archive.zip"), b"PK\x03\x04").unwrap();
        fs::write(tmp_dir.join("b_code.ts"), "export const x = 1;\n").unwrap();
        fs::write(tmp_dir.join("z_notes.md"), "# First Markdown\n").unwrap();

        let dir_str = tmp_dir.to_string_lossy().to_string();
        let boot = bootstrap_workspace_sync(Some(&dir_str), None).unwrap();
        assert_eq!(boot.files.len(), 3);
        let initial = boot.initial_file.expect("initial file should be opened");
        assert_eq!(initial.info.name, "z_notes.md");
        assert_eq!(initial.content.as_deref(), Some("# First Markdown\n"));

        // Non-existent saved path falls back cleanly to fallback workspace and prioritizes Hosgeldin.md
        let fallback_dir = make_temp_dir();
        fs::write(fallback_dir.join("a_other.md"), "# Other\n").unwrap();
        fs::write(fallback_dir.join("Hosgeldin.md"), "# Hosgeldin\n").unwrap();
        let fallback_canon = fallback_dir.canonicalize().unwrap();

        let missing = tmp_dir.join("does_not_exist_12345");
        let fallback = bootstrap_workspace_with_fallback(
            Some(&missing.to_string_lossy()),
            None,
            || Ok(fallback_canon.clone()),
        )
        .unwrap();
        assert_eq!(fallback.workspace_path, to_display_path(&fallback_canon));
        let fallback_initial = fallback.initial_file.expect("fallback initial file");
        assert_eq!(fallback_initial.info.name, "Hosgeldin.md");
        assert_eq!(fallback_initial.content.as_deref(), Some("# Hosgeldin\n"));

        // Non-directory saved path (pointing to a file) also falls back cleanly
        let file_as_dir = tmp_dir.join("z_notes.md");
        let fallback_from_file = bootstrap_workspace_with_fallback(
            Some(&file_as_dir.to_string_lossy()),
            None,
            || Ok(fallback_canon.clone()),
        )
        .unwrap();
        assert_eq!(
            fallback_from_file.workspace_path,
            to_display_path(&fallback_canon)
        );

        let _ = fs::remove_dir_all(&tmp_dir);
        let _ = fs::remove_dir_all(&fallback_dir);
    }
}
