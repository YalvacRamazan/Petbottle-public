pub mod block; //Block veri yapisi
pub mod commands;
pub mod file_types; // Dosya turu siniflandirma ve ikili icerik algilama
pub mod media_protocol; // Sifir kopyali medya/PDF akis protokolu
pub mod parser; // Markdown <--> Block donusumleri
pub mod state; // Document state yonetimi

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tauri::Manager;

pub struct AppLifecycleState {
    pub cancel_io: Arc<AtomicBool>,
}

impl AppLifecycleState {
    pub fn new() -> Self {
        Self {
            cancel_io: Arc::new(AtomicBool::new(false)),
        }
    }
}

impl Default for AppLifecycleState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppLifecycleState::new())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .register_asynchronous_uri_scheme_protocol("petbottle-media", |_ctx, request, responder| {
            tauri::async_runtime::spawn_blocking(move || {
                let response = media_protocol::build_media_response(&request);
                responder.respond(response);
            });
        })
        .setup(|app| {
            // Pre-warm canonical safe roots off the UI thread during startup
            tauri::async_runtime::spawn_blocking(commands::prewarm_safe_roots);

            // Safety fallback: ensure main window never stays hidden if frontend JS fails to show it
            let cancel_io = app.state::<AppLifecycleState>().cancel_io.clone();
            if let Some(window) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(1500));
                    if !cancel_io.load(Ordering::Relaxed)
                        && matches!(window.is_visible(), Ok(false))
                    {
                        let _ = window.show();
                    }
                });
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                if let Some(state) = window.try_state::<AppLifecycleState>() {
                    state.cancel_io.store(true, Ordering::Relaxed);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap_workspace,
            commands::open_file,
            commands::list_files,
            commands::inspect_file,
            commands::get_default_path,
            commands::check_path_exists,
            commands::read_file_content,
            commands::read_file_binary,
            commands::open_in_default_app,
            commands::save_file_content,
            commands::create_file,
            commands::delete_file,
            commands::rename_file,
            commands::create_directory,
            commands::delete_directory,
        ])
        .run(tauri::generate_context!())
        .expect("Tauri uygulamasi baslatilirken hata olustu");
}

#[cfg(test)]
mod tests {
    use crate::block::Block;
    use crate::parser::{parse_markdown, serialize_blocks};

    #[test]
    fn test_full_round_trip() {
        let markdown = "# Baslik \n\nParagraf metni.\n\n- Liste 1\n- Liste 2\n";

        let doc = parse_markdown(markdown);
        let result = serialize_blocks(&doc.children);

        assert!(result.contains("# Baslik"));
        assert!(result.contains("Paragraf"));
        assert!(result.contains("- Liste 1"));
    }

    #[test]
    fn test_block_creation() {
        let block = Block::paragraph("Test");
        assert!(!block.id.is_empty());
    }
}
