// tauri komutlari (React ile Iletisim)
// React frontend' in cagirabilecegi Rust fonksiyonlarini tanimlar
//tauri' nin IPC (Inter-Process Communication) mekanizmasini kullanir.

/* Nasil calisir

1- React: invoke("komut adi", {parametreler})
2- Tauri: Rust fonkisyonunu cagirir
3- Rust: islem yapar, sonucu dondurur
4- Reack: Sonucu alir ve UI' yi gunceller

*/

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const MAX_TREE_DEPTH: usize = 16;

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
    // Kullanıcı klasörlerinden biri altında mı? (Önce kontrol edilir: Fedora
    // Silverblue/Kinoite gibi sistemlerde home dizini /var/home altındadır.)
    for root in safe_roots() {
        if path.starts_with(root) {
            return Ok(());
        }
    }

    // Linux/macOS: sistem dizinleri yasak
    #[cfg(not(target_os = "windows"))]
    {
        let forbidden_prefixes = [
            "/etc", "/root", "/var", "/usr", "/bin", "/sbin", "/boot",
            "/dev", "/proc", "/sys", "/lib", "/lib64", "/opt",
            "/srv", "/run", "/snap",
        ];
        for prefix in &forbidden_prefixes {
            if path.starts_with(prefix) {
                return Err("Erişim Reddedildi: Sistem dizinlerine erişim yasaktır.".to_string());
            }
        }
    }

    // Windows'ta USERPROFILE/HOMEDRIVE fallback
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
        // HOMEDRIVE + HOMEPATH
        if let (Ok(drive), Ok(homepath)) = (
            std::env::var("HOMEDRIVE"),
            std::env::var("HOMEPATH"),
        ) {
            let home = PathBuf::from(format!("{}{}", drive, homepath));
            if path.starts_with(&home) {
                return Ok(());
            }
        }
    }

    Err("Erişim izni yok: Sadece kullanıcı klasörleri altında çalışabilirsiniz.".to_string())
}

// Dosya uzantisini kontrol
fn validate_extension(path: &Path) -> Result<(), String> {
    match path.extension() {
        Some(ext) if ext == "md" => Ok(()),
        Some(_) => Err("Sadece markdown (.md) dosyalari desteklenir".to_string()),
        None => Err("Dosya Uzantisi Belirtilmeli (.md)".to_string()),
    }
}

// Dosya Islemleri

#[derive(Serialize, Deserialize)]
pub struct FileNode {
    pub name: String,
    pub path: String, // relative to the base directory, or absolute (for simplicity we will use absolute)
    pub is_dir: bool,
    pub children: Option<Vec<FileNode>>,
}

// Helper: Rekürsif olarak dosya ağacını oluşturur (symlink döngüsü ve derinlik korumalı)
fn build_file_tree(dir: &Path, allowed_base: &Path, depth: usize) -> Result<Vec<FileNode>, String> {
    if depth > MAX_TREE_DEPTH {
        return Ok(Vec::new());
    }

    let mut nodes = Vec::new();
    let entries = fs::read_dir(dir).map_err(|_| "Dizin okunamadi".to_string())?;

    // Tek bir okunamayan girdi/alt klasor tum agaci bozmasin: atla ve devam et
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };

        // Sembolik link döngülerini ve izin verilen dizin dışına çıkışları engelle
        if file_type.is_symlink() {
            continue;
        }

        let path = entry.path();
        if !path.starts_with(allowed_base) {
            continue;
        }

        let file_name = entry.file_name().to_string_lossy().to_string();

        // Hidden files filter
        if file_name.starts_with('.') {
            continue;
        }

        if file_type.is_dir() {
            let Ok(children) = build_file_tree(&path, allowed_base, depth + 1) else {
                continue;
            };
            nodes.push(FileNode {
                name: file_name,
                path: path.to_string_lossy().to_string(),
                is_dir: true,
                children: Some(children),
            });
        } else if file_type.is_file() && file_name.ends_with(".md") {
            // Sadece .md uzantılı dosyaları ekle
            nodes.push(FileNode {
                name: file_name,
                path: path.to_string_lossy().to_string(),
                is_dir: false,
                children: None,
            });
        }
    }

    // Klasörler önce, sonra dosyalar, alfabetik sıralı
    nodes.sort_unstable_by(|a, b| {
        if a.is_dir != b.is_dir {
            if a.is_dir {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        } else {
            a.name.cmp(&b.name)
        }
    });

    Ok(nodes)
}

// Klasordeki dosyalari listele (Nested)
#[tauri::command]
pub fn list_files(path: String) -> Result<Vec<FileNode>, String> {
    // Bos path kontrolu
    if path.trim().is_empty() {
        return Err("Bir dizin yolu gir".to_string());
    }

    // Path'i normalize et
    let base_path = PathBuf::from(&path)
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    // Security Check
    is_path_allowed(&base_path)?;

    build_file_tree(&base_path, &base_path, 0)
}

// Varsayilan Uygulama Veri Dizinini olustur ve dondur
// Linux: ~/.local/share/PetBottle
// macOS: ~/Library/Application Support/PetBottle
// Windows: %LOCALAPPDATA%\PetBottle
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

        // İlk açılışta hoşgeldin notu oluştur
        let welcome_file = default_path.join("Hosgeldin.md");
        let welcome_content = "# PetBottle'a Hoşgeldiniz!\n\nPetBottle, markdown tabanlı modern bir not alma uygulamasıdır. Notlarınızı güvenle oluşturun, düzenleyin ve yönetin.\n\n## Nasıl Kullanılır?\n\n- **/** (slash) tuşuna basarak blok türünü seçebilirsiniz (Başlık, Liste, Kod, Bilgi Kutusu, Açılır Blok vb.)\n- **Markdown kısayollarını** doğrudan yazabilirsiniz (`#`, `-`, `1.`, `[ ]`, `>`, ```, `**kalın**`, `*italik*`)\n- Metin seçtiğinizde açılan **hızlı biçimlendirme çubuğu** ile stil verebilirsiniz\n\n## Klavye Kısayolları\n\n- **Ctrl + S** - Kaydet\n- **Ctrl + Z** - Geri Al\n- **Ctrl + Shift + Z / Ctrl + Y** - İleri Al\n- **Ctrl + B / I / E** - Kalın / İtalik / Kod\n\n---\n\nİyi çalışmalar! Yeni notlar oluşturmak için sol paneli kullanabilirsiniz.\n";
        fs::write(&welcome_file, welcome_content).ok();
    }
    Ok(default_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn check_path_exists(path: String) -> bool {
    let path_buf = PathBuf::from(&path);

    // Sembolik linkleri ve ..'ları çözmek için önce canonicalize et
    if let Ok(canonical_path) = path_buf.canonicalize() {
        // Sonra izin verilen bir dizinde olup olmadığını kontrol et
        if is_path_allowed(&canonical_path).is_ok() {
            return canonical_path.exists();
        }
    }
    false
}
// Dosya icerigini okuma (parse etmeden ham metin)
#[tauri::command]
pub fn read_file_content(path: String) -> Result<String, String> {
    let file_path = PathBuf::from(&path)
        .canonicalize()
        .map_err(|_| "Gecersiz dosya yolu".to_string())?;

    is_path_allowed(&file_path)?;
    validate_extension(&file_path)?;

    fs::read_to_string(file_path).map_err(|_| "Dosya okunamadi".to_string())
}

// Dosya kaydetme (ham metin, atomik yazim)
#[tauri::command]
pub fn save_file_content(path: String, content: String) -> Result<(), String> {
    let file_path = PathBuf::from(&path);

    // Dosya adında path traversal kontrolü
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
    validate_extension(&file_path)?;

    let full_path = canonical_parent.join(file_name);

    // Son yolun izin verilen dizinde olduğunu doğrula
    if !full_path.starts_with(&canonical_parent) {
        return Err("Dosya yolu izin verilen dizin dışında".to_string());
    }

    atomic_write_str(&full_path, &content)
}

// Yeni dosya olustur
#[tauri::command]
pub fn create_file(directory: String, filename: String) -> Result<String, String> {
    let dir_path = PathBuf::from(&directory);

    // Dizin kontrolu
    let canonical_dir = dir_path
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    is_path_allowed(&canonical_dir)?;

    // Dosya adini temizle ve dogrula
    let clean_name = validate_entry_name(&filename, "Dosya adı")?;

    // .md uzantisi yoksa ekle
    let final_name = if clean_name.ends_with(".md") {
        clean_name.clone()
    } else {
        format!("{}.md", clean_name)
    };

    let file_path = canonical_dir.join(&final_name);

    // Oluşturulan yolun hâlâ izin verilen dizinde olduğunu doğrula
    if !file_path.starts_with(&canonical_dir) {
        return Err("Dosya yolu izin verilen dizin dışında".to_string());
    }

    // Dosya zaten var mi?
    if file_path.exists() {
        return Err("Bu isimde bir dosya zaten mevcut".to_string());
    }

    // Bos dosya olustur
    let title = clean_name.strip_suffix(".md").unwrap_or(&clean_name);
    let initial_content = format!("# {}\n\n", title);

    atomic_write_str(&file_path, &initial_content)?;

    Ok(final_name)
}

// Dosya sil
#[tauri::command]
pub fn delete_file(directory: String, filename: String) -> Result<(), String> {
    let dir_path = PathBuf::from(&directory);

    // Dizin kontrolu
    let canonical_dir = dir_path
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    is_path_allowed(&canonical_dir)?;

    let clean_name = validate_entry_name(&filename, "Dosya adı")?;
    let file_path = canonical_dir.join(&clean_name);

    // Oluşturulan yolun hâlâ izin verilen dizinde olduğunu doğrula
    if !file_path.starts_with(&canonical_dir) {
        return Err("Dosya yolu izin verilen dizin dışında".to_string());
    }

    // Dosya var mi?
    if !file_path.exists() {
        return Err("Dosya bulunamadi".to_string());
    }

    // Uzanti kontrolu
    validate_extension(&file_path)?;

    // Dosyayi sil
    fs::remove_file(&file_path).map_err(|e| format!("Dosya silinemedi: {}", e))?;

    Ok(())
}

#[tauri::command]
pub fn rename_file(old_path: String, new_name: String) -> Result<(), String> {
    let old = PathBuf::from(&old_path)
        .canonicalize()
        .map_err(|_| "Gecersiz Dizin".to_string())?;

    is_path_allowed(&old)?;
    validate_extension(&old)?;

    if !old.is_file() {
        return Err("Bu bir klasor".to_string());
    }

    let clean_name = validate_entry_name(&new_name, "Dosya adı")?;

    let parent = old
        .parent()
        .ok_or_else(|| "Üst dizin bulunamadı".to_string())?;
    is_path_allowed(parent)?;

    let final_name = if clean_name.ends_with(".md") {
        clean_name
    } else {
        format!("{}.md", clean_name)
    };

    let new_path = parent.join(&final_name);
    if !new_path.starts_with(parent) {
        return Err("Dosya yolu izin verilen dizin dışında".to_string());
    }
    validate_extension(&new_path)?;

    if new_path.exists() {
        return Err("Bu isimde bir dosya zaten var".to_string());
    }

    fs::rename(old, new_path).map_err(|e| e.to_string())?;

    Ok(())
}

// Klasör oluştur
#[tauri::command]
pub fn create_directory(directory: String, dirname: String) -> Result<String, String> {
    let dir_path = PathBuf::from(&directory);

    // Dizin kontrolu
    let canonical_dir = dir_path
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    is_path_allowed(&canonical_dir)?;

    let clean_name = validate_entry_name(&dirname, "Klasör adı")?;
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

// Klasör sil
#[tauri::command]
pub fn delete_directory(directory: String, dirname: String) -> Result<(), String> {
    let dir_path = PathBuf::from(&directory);

    // Dizin kontrolu
    let canonical_dir = dir_path
        .canonicalize()
        .map_err(|_| "Gecersiz dizin yolu".to_string())?;

    is_path_allowed(&canonical_dir)?;

    let clean_name = validate_entry_name(&dirname, "Klasör adı")?;
    let target_dir_path = canonical_dir.join(&clean_name);

    if !target_dir_path.starts_with(&canonical_dir) {
        return Err("Klasör yolu izin verilen dizin dışında".to_string());
    }

    if !target_dir_path.exists() || !target_dir_path.is_dir() {
        return Err("Klasör bulunamadı veya bir dizin değil".to_string());
    }

    fs::remove_dir_all(&target_dir_path).map_err(|e| format!("Klasör silinemedi: {}", e))?;

    Ok(())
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

        let result = list_files(tmp_dir.to_string_lossy().to_string());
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

        // root kullanicisi izinleri yok sayar; o durumda test anlamsiz
        let unreadable = fs::read_dir(&locked).is_err();

        let result = list_files(tmp_dir.to_string_lossy().to_string());
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        let _ = fs::remove_dir_all(&tmp_dir);

        if unreadable {
            let nodes = result.expect("okunamayan alt klasor tum agaci bozmamali");
            assert!(nodes.iter().any(|n| n.name == "note.md"));
        }
    }

    #[test]
    fn test_rename_file_blocks_traversal_and_preserves_dots() {
        let tmp_dir = make_temp_dir();
        let dir_str = tmp_dir.to_string_lossy().to_string();
        let created = create_file(dir_str.clone(), "a".to_string()).unwrap();
        let old_path = tmp_dir.join(&created).to_string_lossy().to_string();

        assert!(rename_file(old_path.clone(), "../../evil.md".to_string()).is_err());
        assert!(rename_file(old_path.clone(), "/tmp/evil.md".to_string()).is_err());

        assert!(rename_file(old_path, "not.v1.2".to_string()).is_ok());
        assert!(tmp_dir.join("not.v1.2.md").exists());

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_save_file_content_atomic_leaves_no_tmp_files() {
        let tmp_dir = make_temp_dir();
        let file_path = tmp_dir.join("doc.md");
        let path_str = file_path.to_string_lossy().to_string();

        save_file_content(path_str.clone(), "# Initial\n".to_string()).unwrap();
        save_file_content(path_str, "# Updated\n".to_string()).unwrap();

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
}
