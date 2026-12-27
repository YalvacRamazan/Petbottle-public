// tauri komutlari (React ile Iletisim)
// React frontend' in cagirabilecegi Rust fonksiyonlarini tanimlar
// tauri' nin IPC (Inter-Process Communication) mekanizmasini kullanir.

use crate::file_types::{
    category_for_tree, classify_path, extract_extension_lower, has_explicit_extension,
    is_dangerous_executable, is_editable_category, is_preview_category, is_probably_binary,
    mime_type_for_extension, ExtensionClassification, FileCategory, BINARY_SNIFF_LEN,
    MAX_PREVIEW_FILE_SIZE, MAX_TEXT_FILE_SIZE,
};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tauri_plugin_opener::OpenerExt;

const MAX_TREE_DEPTH: usize = 16;
const MAX_TREE_ENTRIES: usize = 5000;

fn safe_roots() -> &'static [PathBuf] {
    static SAFE_ROOTS: OnceLock<Vec<PathBuf>> = OnceLock::new();
    SAFE_ROOTS.get_or_init(|| {
        [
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
        // Her güvenli kökü canonicalize et (Windows symlink/OneDrive sorunu için)
        .filter_map(|p| p.canonicalize().ok())
        // Kok dizin ("/") guvenli kok sayilirsa tum dosya sistemi acilir
        .filter(|p| p.parent().is_some())
        .collect()
    })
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
        file.sync_all()
            .map_err(|e| format!("Dosya senkronize edilemedi: {}", e))?;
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

    #[cfg(target_os = "windows")]
    {
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            let up = PathBuf::from(&user_profile);
            if path.starts_with(&up) {
                return Ok(());
            }
            if let Ok(canonical_up) = up.canonicalize() {
                if path.starts_with(&canonical_up) {
                    return Ok(());
                }
            }
        }
        if let (Ok(drive), Ok(homepath)) = (std::env::var("HOMEDRIVE"), std::env::var("HOMEPATH")) {
            let home = PathBuf::from(format!("{}{}", drive, homepath));
            if path.starts_with(&home) {
                return Ok(());
            }
        }
    }

    Err("Erişim izni yok: Sadece kullanıcı klasörleri altında çalışabilirsiniz.".to_string())
}

fn read_bounded_bytes(path: &Path, max_bytes: u64, too_large_msg: &str) -> Result<Vec<u8>, String> {
    let meta = fs::metadata(path).map_err(|_| "Dosya bilgisi okunamadi".to_string())?;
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

    file.take(limit)
        .read_to_end(&mut buf)
        .map_err(|_| "Dosya okunamadi".to_string())?;

    if (buf.len() as u64) > max_bytes {
        return Err(too_large_msg.to_string());
    }

    Ok(buf)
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
    pub is_editable: bool,
    pub can_preview: bool,
    pub too_large: bool,
    pub is_executable: bool,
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
/// `max_entries`. Protected against symlink loops, depth explosion, and
/// unreadable subdirectories.
fn build_file_tree_bfs(
    base_dir: &Path,
    max_depth: usize,
    max_entries: usize,
) -> Result<Vec<FileNode>, String> {
    let mut arena: Vec<Option<ArenaNode>> = Vec::new();
    let mut root_indices: Vec<usize> = Vec::new();
    let mut queue: VecDeque<(Option<usize>, PathBuf, usize)> = VecDeque::new();
    queue.push_back((None, base_dir.to_path_buf(), 0));

    while let Some((parent_idx, dir_path, depth)) = queue.pop_front() {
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
                (
                    extract_extension_lower(&entry_path),
                    Some(category_for_tree(&entry_path)),
                )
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

pub fn list_files_sync(path: &str) -> Result<Vec<FileNode>, String> {
    if path.trim().is_empty() {
        return Err("Bir dizin yolu gir".to_string());
    }

    let base_path = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    is_path_allowed(&base_path)?;

    build_file_tree_bfs(&base_path, MAX_TREE_DEPTH, MAX_TREE_ENTRIES)
}

#[tauri::command]
pub async fn list_files(path: String) -> Result<Vec<FileNode>, String> {
    tauri::async_runtime::spawn_blocking(move || list_files_sync(&path))
        .await
        .map_err(|_| "Dosya listeleme görevi başarısız oldu".to_string())?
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
    let extension = extract_extension_lower(&file_path);

    let category = match classify_path(&file_path) {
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
    let is_executable = is_dangerous_executable(&file_path);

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

#[tauri::command]
pub fn get_default_path() -> Result<String, String> {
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

    let resolved = default_path.canonicalize().unwrap_or(default_path);
    Ok(to_display_path(&resolved))
}

#[tauri::command]
pub fn check_path_exists(path: String) -> bool {
    let path_buf = PathBuf::from(&path);

    if let Ok(canonical_path) = path_buf.canonicalize() {
        if is_path_allowed(&canonical_path).is_ok() {
            return canonical_path.exists();
        }
    }
    false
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
    let file_path = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| "Gecersiz dosya yolu".to_string())?;

    is_path_allowed(&file_path)?;

    read_bounded_bytes(
        &file_path,
        MAX_PREVIEW_FILE_SIZE,
        "Dosya önizleme sınırını (50 MB) aşıyor",
    )
}

#[tauri::command]
pub async fn read_file_binary(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || read_file_binary_bytes(&path))
        .await
        .map_err(|_| "İkili dosya okuma görevi başarısız oldu".to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Opens a file safely: non-executable files open with the OS default app,
/// while executable files/scripts are revealed in the file manager instead of
/// being executed directly.
#[tauri::command]
pub async fn open_in_default_app(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let (display_path, dangerous) = tauri::async_runtime::spawn_blocking(move || {
        let file_path = PathBuf::from(&path)
            .canonicalize()
            .map_err(|_| "Gecersiz dosya yolu".to_string())?;

        is_path_allowed(&file_path)?;

        if !file_path.exists() {
            return Err("Dosya bulunamadi".to_string());
        }

        let dangerous = is_dangerous_executable(&file_path);
        Ok::<(String, bool), String>((to_display_path(&file_path), dangerous))
    })
    .await
    .map_err(|_| "Dosya açma görevi başarısız oldu".to_string())??;

    if dangerous {
        app.opener()
            .reveal_item_in_dir(&display_path)
            .map_err(|e| format!("Dosya klasörde gösterilemedi: {}", e))
    } else {
        app.opener()
            .open_path(&display_path, None::<&str>)
            .map_err(|e| format!("Dosya sistem uygulamasıyla açılamadı: {}", e))
    }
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
        let nodes = build_file_tree_bfs(&canonical, MAX_TREE_DEPTH, 6).unwrap();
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
}
