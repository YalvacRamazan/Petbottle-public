pub mod block; //Block veri yapisi
pub mod commands;
pub mod file_types; // Dosya turu siniflandirma ve ikili icerik algilama
pub mod parser; // Markdown <--> Block donusumleri
pub mod state; // Document state yonetimi

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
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
