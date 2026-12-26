use crate::block::{Block, BlockType};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

//Document State

//Acik olan her dokuman icin bir DocumentState tutulur
// Bu struct tum bloklari ve history'i icerir.

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentState {
    // Dokumanin benzersiz kimligi
    pub id: String,
    //Dosya yolu (kaydetme icin)
    pub file_path: String,

    //Tum bloklar
    pub blocks: Vec<Block>,

    // History'deki kevcut pozisyon
    // 0 = old , len-1 = new
    #[serde(skip)]
    history_index: usize,

    // Kaydedilmemis degisiklik var mi?
    pub is_dirty: bool,
    // Son kaydedilen icerik (karsilastirma icin)
    #[serde(skip)]
    last_saved_content: String,

    // History of block states
    #[serde(skip)]
    history: Vec<Vec<Block>>,
}

// History  Settings

// maximum history size (for memory save)
const MAX_HISTORY_SIZE: usize = 100;

//Document State Implementasyonu

impl DocumentState {
    //Yeni DocumentState Olusturma

    pub fn new(id: &str, file_path: &str, blocks: Vec<Block>) -> Self {
        let inital_blocks = blocks.clone();

        Self {
            id: id.to_string(),
            file_path: file_path.to_string(),
            blocks,
            history: vec![inital_blocks], // Ilk durum history eklenir
            history_index: 0,
            is_dirty: false,
            last_saved_content: String::new(),
        }
    }

    // Bos dokuman Olusturma
    pub fn empty(id: &str, file_path: &str) -> Self {
        Self::new(id, file_path, vec![Block::empty()])
    }

    // History Managment

    fn save_to_history(&mut self) {
        if self.history.get(self.history_index) == Some(&self.blocks) {
            return;
        }

        // Mevcut pozisyondan sonraki history'yi sil (yani branch basliyor)
        self.history.truncate(self.history_index + 1);

        // Mevcut durumu klonla ekle (invariant: history[history_index] == blocks)
        self.history.push(self.blocks.clone());
        self.history_index = self.history.len() - 1;

        // Maximum boyutu asarsa, en eski durumlari sil
        if self.history.len() > MAX_HISTORY_SIZE {
            let remove_count = self.history.len() - MAX_HISTORY_SIZE;
            self.history.drain(0..remove_count);
            self.history_index = self.history_index.saturating_sub(remove_count);
        }
    }

    fn flush_pending_snapshot(&mut self) {
        self.save_to_history();
    }

    // Undo
    pub fn undo(&mut self) -> Option<Vec<Block>> {
        // Snapshot edilmemis update_block degisikliklerini history ucuna al
        self.flush_pending_snapshot();

        // En basa geldiysek, geri alinacak bir sey yok
        if self.history_index == 0 {
            return None;
        }

        self.history_index -= 1;
        self.blocks = self.history[self.history_index].clone();
        self.is_dirty = true;

        Some(self.blocks.clone())
    }

    // Redo
    pub fn redo(&mut self) -> Option<Vec<Block>> {
        // Undo sonrasi snapshot edilmemis duzenleme varsa yeni dal baslatir;
        // aksi halde redo bu duzenlemenin uzerine eski durumu yazar.
        self.flush_pending_snapshot();

        // En sona geldiysek, ileri alinacak bir sey yok
        if self.history_index >= self.history.len() - 1 {
            return None;
        }

        self.history_index += 1;
        self.blocks = self.history[self.history_index].clone();
        self.is_dirty = true;

        Some(self.blocks.clone())
    }

    //Blok CRUD islemleri
    //Behovier write call
    //nested block, scan full tree

    pub fn update_block(&mut self, block_id: &str, new_content: &str) -> bool {
        // Debounce mantigi geregi, history'ye hemen kaydetmiyoruz (前端 cagiracak)

        // Recursive helper: Blogu bul ve guncelle
        fn update_recursive(blocks: &mut Vec<Block>, id: &str, content: &str) -> bool {
            for block in blocks.iter_mut() {
                if block.id == id {
                    block.content = content.to_string();
                    return true;
                }

                // Children varsa onlari da tara
                if let Some(ref mut children) = block.children {
                    if update_recursive(children, id, content) {
                        return true;
                    }
                }
            }
            false
        }
        let result = update_recursive(&mut self.blocks, block_id, new_content);

        if result {
            self.is_dirty = true;
        }

        result
    }

    // History'ye kaydetme isiltesi (Debounce sonrasi frontend tarafindan cagirilir)
    pub fn save_content_snapshot(&mut self) {
        self.save_to_history();
    }

    // Block Add

    //Call 'ENTER'

    //exit_to_parent: true ise, nested yapidan cikip parent seviyesine ekle
    // (double enter effect)

    //Donus: Olusturulan yeni block

    pub fn add_block(
        &mut self,
        after_id: &str,
        exit_to_parent: bool,
        block_type: Option<BlockType>,
    ) -> Block {
        self.flush_pending_snapshot();

        let new_block = match block_type {
            Some(bt) => Block::empty_with_type(bt),
            None => Block::empty(),
        };
        let new_block_clone = new_block.clone();

        if exit_to_parent {
            // Parent seviyesine cik (double enter / bos blok)
            self.add_sibling_block(after_id, new_block);
        } else {
            // Toggle blogu ise, yeni blogu child olarak ekle
            let is_toggle = self
                .find_block(after_id)
                .map(|b| b.block_type == BlockType::Toggle)
                .unwrap_or(false);

            if is_toggle {
                // Toggle'in is_collapsed'ini false yap (acik hale getir)
                self.set_collapsed(after_id, false);
                self.add_as_child(after_id, new_block);
            } else {
                self.add_sibling_block(after_id, new_block);
            }
        }

        self.is_dirty = true;
        self.save_to_history();
        new_block_clone
    }

    // Belirtilen blogun hemen sonrasina kardes blok ekle
    fn add_sibling_block(&mut self, after_id: &str, new_block: Block) {
        fn add_after_recursive(
            blocks: &mut Vec<Block>,
            after_id: &str,
            new_block: &mut Option<Block>,
        ) -> bool {
            for i in 0..blocks.len() {
                if blocks[i].id == after_id {
                    if let Some(block) = new_block.take() {
                        blocks.insert(i + 1, block);
                    }
                    return true;
                }
                if let Some(ref mut children) = blocks[i].children {
                    if add_after_recursive(children, after_id, new_block) {
                        return true;
                    }
                }
            }

            false
        }
        let mut pending = Some(new_block);
        add_after_recursive(&mut self.blocks, after_id, &mut pending);
    }

    // Block silme (del)
    // Bos Blokta Backspace'e basildiginda cagirilir
    // Donus: Bir onceki blogun Id'si (focus icin)
    pub fn delete_block(&mut self, block_id: &str) -> Option<String> {
        self.flush_pending_snapshot();

        // Klonlamadan onceki blogun ID'sini bul
        let prev_block_id = self.find_prev_block_id(block_id);

        // Recursive helper: Blogu sil
        fn delete_recursive(blocks: &mut Vec<Block>, id: &str) -> bool {
            if let Some(pos) = blocks.iter().position(|b| b.id == id) {
                blocks.remove(pos);
                return true;
            }

            for block in blocks.iter_mut() {
                if let Some(ref mut children) = block.children {
                    if delete_recursive(children, id) {
                        if children.is_empty() {
                            block.children = None;
                        }
                        return true;
                    }
                }
            }
            false
        }

        let deleted = delete_recursive(&mut self.blocks, block_id);

        if deleted {
            self.is_dirty = true;

            // En az bir blok kalmali
            if self.blocks.is_empty() {
                self.blocks.push(Block::empty());
            }
            self.save_to_history();
        }
        prev_block_id
    }

    fn find_prev_block_id(&self, target_id: &str) -> Option<String> {
        fn walk<'a>(
            blocks: &'a [Block],
            target_id: &str,
            prev: &mut Option<&'a str>,
        ) -> Option<Option<&'a str>> {
            for block in blocks {
                if block.id == target_id {
                    return Some(*prev);
                }
                *prev = Some(block.id.as_str());
                if let Some(ref children) = block.children {
                    if let Some(found) = walk(children, target_id, prev) {
                        return Some(found);
                    }
                }
            }
            None
        }

        let mut prev = None;
        walk(&self.blocks, target_id, &mut prev)
            .flatten()
            .map(|id| id.to_string())
    }

    fn subtree_contains(block: &Block, target_id: &str) -> bool {
        if block.id == target_id {
            return true;
        }
        block
            .children
            .as_ref()
            .map_or(false, |c| c.iter().any(|b| Self::subtree_contains(b, target_id)))
    }

    // Blok tasima (move)
    // as_child: true ise, hedefin children'ina ekle (nesting)
    pub fn move_block(&mut self, block_id: &str, target_id: &str, as_child: bool) -> bool {
        if block_id == target_id || self.find_block(target_id).is_none() {
            return false;
        }
        match self.find_block(block_id) {
            Some(src) if Self::subtree_contains(src, target_id) => return false,
            None => return false,
            Some(_) => {}
        }

        self.flush_pending_snapshot();

        // Blogu mevcut konumdan cikar
        if let Some(block) = self.remove_block_by_id(block_id) {
            if as_child {
                self.add_as_child(target_id, block);
            } else {
                self.add_sibling_block(target_id, block);
            }
            self.is_dirty = true;
            self.save_to_history();
            return true;
        }
        false
    }

    // Blogu ID'ye gore cikar ve dondur
    fn remove_block_by_id(&mut self, id: &str) -> Option<Block> {
        fn remove_recursive(blocks: &mut Vec<Block>, id: &str) -> Option<Block> {
            if let Some(pos) = blocks.iter().position(|b| b.id == id) {
                return Some(blocks.remove(pos));
            }

            for block in blocks.iter_mut() {
                if let Some(ref mut children) = block.children {
                    if let Some(removed) = remove_recursive(children, id) {
                        if children.is_empty() {
                            block.children = None;
                        }
                        return Some(removed);
                    }
                }
            }
            None
        }
        remove_recursive(&mut self.blocks, id)
    }

    // Hedef blogun children'ina ekle
    fn add_as_child(&mut self, parent_id: &str, child: Block) {
        fn add_child_recursive(
            blocks: &mut Vec<Block>,
            parent_id: &str,
            child: &mut Option<Block>,
        ) -> bool {
            for block in blocks.iter_mut() {
                if block.id == parent_id {
                    if let Some(node) = child.take() {
                        block.add_child(node);
                    }
                    return true;
                }
                if let Some(ref mut children) = block.children {
                    if add_child_recursive(children, parent_id, child) {
                        return true;
                    }
                }
            }
            false
        }
        let mut pending = Some(child);
        add_child_recursive(&mut self.blocks, parent_id, &mut pending);
    }

    // Blok Turu Degistirme
    // command panel den blok turu secildiginde cagirilir
    pub fn change_block_type(
        &mut self,
        block_id: &str,
        new_type: BlockType,
        depth: Option<u8>,
    ) -> bool {
        self.flush_pending_snapshot();

        fn change_type_recursive(
            blocks: &mut Vec<Block>,
            id: &str,
            new_type: BlockType,
            depth: Option<u8>,
        ) -> bool {
            for block in blocks.iter_mut() {
                if block.id == id {
                    if new_type == BlockType::Toggle {
                        block.is_collapsed = Some(true);
                    } else if block.block_type == BlockType::Toggle {
                        block.is_collapsed = None;
                    }
                    block.block_type = new_type;
                    block.depth = depth;
                    return true;
                }
                if let Some(ref mut children) = block.children {
                    if change_type_recursive(children, id, new_type, depth) {
                        return true;
                    }
                }
            }
            false
        }

        let result = change_type_recursive(&mut self.blocks, block_id, new_type, depth);
        if result {
            self.is_dirty = true;
            self.save_to_history();
        }
        result
    }

    // Blok depth seviyesini dusur
    pub fn decrease_depth(&mut self, block_id: &str) -> bool {
        self.flush_pending_snapshot();

        fn decrease_recursive(blocks: &mut Vec<Block>, id: &str) -> bool {
            for block in blocks.iter_mut() {
                if block.id == id {
                    if let Some(d) = block.depth {
                        if d > 0 {
                            block.depth = Some(d - 1);
                        } else {
                            block.depth = None;
                        }
                    }
                    return true;
                }
                if let Some(ref mut children) = block.children {
                    if decrease_recursive(children, id) {
                        return true;
                    }
                }
            }
            false
        }

        let result = decrease_recursive(&mut self.blocks, block_id);
        if result {
            self.is_dirty = true;
            self.save_to_history();
        }
        result
    }

    // Toggle blogu ac/kapat
    pub fn toggle_collapse(&mut self, block_id: &str) -> Option<bool> {
        fn toggle_recursive(blocks: &mut Vec<Block>, id: &str) -> Option<bool> {
            for block in blocks.iter_mut() {
                if block.id == id {
                    let new_state = !block.is_collapsed.unwrap_or(true);
                    block.is_collapsed = Some(new_state);
                    return Some(new_state);
                }
                if let Some(ref mut children) = block.children {
                    if let Some(result) = toggle_recursive(children, id) {
                        return Some(result);
                    }
                }
            }
            None
        }

        let result = toggle_recursive(&mut self.blocks, block_id);
        if result.is_some() {
            self.is_dirty = true;
        }
        result
    }

    // Checkbox blogunu isaretle/kaldir
    pub fn toggle_checkbox(&mut self, block_id: &str) -> Option<bool> {
        fn toggle_recursive(blocks: &mut Vec<Block>, id: &str) -> Option<bool> {
            for block in blocks.iter_mut() {
                if block.id == id {
                    let new_state = !block.checked.unwrap_or(false);
                    block.checked = Some(new_state);
                    return Some(new_state);
                }
                if let Some(ref mut children) = block.children {
                    if let Some(result) = toggle_recursive(children, id) {
                        return Some(result);
                    }
                }
            }
            None
        }

        let result = toggle_recursive(&mut self.blocks, block_id);
        if result.is_some() {
            self.is_dirty = true;
        }
        result
    }

    // Toggle blogu belirli bir duruma ayarla
    fn set_collapsed(&mut self, block_id: &str, collapsed: bool) {
        fn set_recursive(blocks: &mut Vec<Block>, id: &str, collapsed: bool) -> bool {
            for block in blocks.iter_mut() {
                if block.id == id {
                    block.is_collapsed = Some(collapsed);
                    return true;
                }
                if let Some(ref mut children) = block.children {
                    if set_recursive(children, id, collapsed) {
                        return true;
                    }
                }
            }
            false
        }
        set_recursive(&mut self.blocks, block_id, collapsed);
    }

    // Kod blogu dilini (infoString) guncelle
    pub fn update_info_string(&mut self, block_id: &str, info_string: String) -> bool {
        self.flush_pending_snapshot();

        fn update_recursive(blocks: &mut Vec<Block>, id: &str, info: &str) -> bool {
            for block in blocks.iter_mut() {
                if block.id == id {
                    block.info_string = Some(info.to_string());
                    return true;
                }
                if let Some(ref mut children) = block.children {
                    if update_recursive(children, id, info) {
                        return true;
                    }
                }
            }
            false
        }

        let result = update_recursive(&mut self.blocks, block_id, &info_string);
        if result {
            self.is_dirty = true;
            self.save_to_history();
        }
        result
    }

    // Yardimdi metotlar

    // Bloklari Duzelestir (Flatten)

    // Nested yapiyi tek boyutlu listeye cevir
    // Navigasyon icine kullanilir (undo/ redo blok)

    pub fn flatten_blocks(&self) -> Vec<Block> {
        fn flatten_recursive(blocks: &[Block], result: &mut Vec<Block>) {
            for block in blocks {
                result.push(block.clone());
                if let Some(ref children) = block.children {
                    flatten_recursive(children, result);
                }
            }
        }
        let mut result = Vec::new();
        flatten_recursive(&self.blocks, &mut result);
        result
    }

    // Blogu ID'ye gore bul
    pub fn find_block(&self, id: &str) -> Option<&Block> {
        fn find_recursive<'a>(blocks: &'a [Block], id: &str) -> Option<&'a Block> {
            for block in blocks {
                if block.id == id {
                    return Some(block);
                }
                if let Some(ref children) = block.children {
                    if let Some(found) = find_recursive(children, id) {
                        return Some(found);
                    }
                }
            }
            None
        }
        find_recursive(&self.blocks, id)
    }

    // Degisiklik Var mi
    pub fn has_changes(&self) -> bool {
        self.is_dirty
    }

    // Kaydedildi Olarak Isaretle
    pub fn mark_saved(&mut self, content: &str) {
        self.is_dirty = false;
        self.last_saved_content = content.to_string();
    }
}

// Document Manager

// Her acik dosya icin ayri bir DocumentState tutulur

#[derive(Debug, Default)]
pub struct DocumentManager {
    // Acik dokumanlar: id -> DocumentState
    documents: HashMap<String, DocumentState>,

    // ID sayaci (basit ID uretimi icin)
    next_id: u64,
}

impl DocumentManager {
    pub fn new() -> Self {
        Self {
            documents: HashMap::new(),
            next_id: 1,
        }
    }

    // Yeni Dokuman Ac
    pub fn open_document(&mut self, file_path: &str, blocks: Vec<Block>) -> String {
        let id = format!("doc_{}", self.next_id);
        self.next_id += 1;

        let state = DocumentState::new(&id, file_path, blocks);
        self.documents.insert(id.clone(), state);

        id
    }

    // Dokumani Kapat
    pub fn close_document(&mut self, id: &str) -> bool {
        self.documents.remove(id).is_some()
    }

    // Dokumana Eris
    pub fn get_document(&self, id: &str) -> Option<&DocumentState> {
        self.documents.get(id)
    }

    // Dokumana Degistirilebilir eris
    pub fn get_document_mut(&mut self, id: &str) -> Option<&mut DocumentState> {
        self.documents.get_mut(id)
    }
}

// Testler

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_document_state_creation() {
        let blocks = vec![Block::paragraph("Test")];
        let state = DocumentState::new("doc_1", "/test/path.md", blocks);

        assert_eq!(state.id, "doc_1");
        assert_eq!(state.blocks.len(), 1);
        assert!(!state.is_dirty);
    }

    #[test]
    fn test_update_block() {
        let blocks = vec![Block::paragraph("Eski Icerik")];
        let id = blocks[0].id.clone();
        let mut state = DocumentState::new("doc_1", "/test.md", blocks);

        let result = state.update_block(&id, "Yeni Icerik");

        assert!(result);
        assert_eq!(state.blocks[0].content, "Yeni Icerik");
        assert!(state.is_dirty);
    }

    #[test]
    fn test_undo_redo_preserves_latest_change() {
        let blocks = vec![Block::paragraph("Baslangic")];
        let id = blocks[0].id.clone();
        let mut state = DocumentState::new("doc_1", "/test.md", blocks);

        state.update_block(&id, "Degisiklik 1");
        state.save_content_snapshot();
        state.update_block(&id, "Degisiklik 2");

        // Undo without calling save_content_snapshot first
        let result = state.undo();
        assert!(result.is_some());
        assert_eq!(state.blocks[0].content, "Degisiklik 1");

        let result = state.undo();
        assert!(result.is_some());
        assert_eq!(state.blocks[0].content, "Baslangic");

        assert!(state.undo().is_none());

        let result = state.redo();
        assert!(result.is_some());
        assert_eq!(state.blocks[0].content, "Degisiklik 1");

        let result = state.redo();
        assert!(result.is_some());
        assert_eq!(state.blocks[0].content, "Degisiklik 2");

        assert!(state.redo().is_none());

        // Also test with explicit save_content_snapshot before undo
        state.update_block(&id, "Degisiklik 3");
        state.save_content_snapshot();
        let result = state.undo();
        assert!(result.is_some());
        assert_eq!(state.blocks[0].content, "Degisiklik 2");
        let result = state.redo();
        assert!(result.is_some());
        assert_eq!(state.blocks[0].content, "Degisiklik 3");
    }

    #[test]
    fn test_redo_does_not_discard_unsnapshotted_edit_after_undo() {
        let blocks = vec![Block::paragraph("A")];
        let id = blocks[0].id.clone();
        let mut state = DocumentState::new("doc_1", "/test.md", blocks);

        state.update_block(&id, "B");
        state.save_content_snapshot();
        assert!(state.undo().is_some());
        assert_eq!(state.blocks[0].content, "A");

        // Undo sonrasi yeni duzenleme (henuz snapshot alinmamis)
        state.update_block(&id, "C");

        // Yeni dal basladigi icin redo yapilacak bir sey olmamali ve "C" korunmali
        assert!(state.redo().is_none());
        assert_eq!(state.blocks[0].content, "C");
    }

    #[test]
    fn test_move_block_into_own_descendant_rejected() {
        let mut parent = Block::bullet_list("Parent");
        let mut child = Block::bullet_list("Child");
        let grandchild = Block::bullet_list("Grandchild");

        let parent_id = parent.id.clone();
        let child_id = child.id.clone();
        let grandchild_id = grandchild.id.clone();

        child.add_child(grandchild);
        parent.add_child(child);

        let mut state = DocumentState::new("doc_1", "/test.md", vec![parent]);

        assert!(!state.move_block(&parent_id, &parent_id, true));
        assert!(!state.move_block(&parent_id, &child_id, true));
        assert!(!state.move_block(&parent_id, &grandchild_id, false));
        assert_eq!(state.flatten_blocks().len(), 3);
    }

    #[test]
    fn test_move_block_nonexistent_target_preserves_block() {
        let block = Block::paragraph("Keep me");
        let id = block.id.clone();
        let mut state = DocumentState::new("doc_1", "/test.md", vec![block]);

        assert!(!state.move_block(&id, "missing_id", false));
        assert_eq!(state.blocks.len(), 1);
        assert_eq!(state.blocks[0].id, id);
    }

    #[test]
    fn test_add_and_delete_block() {
        let blocks = vec![Block::paragraph("İlk blok")];
        let first_id = blocks[0].id.clone();
        let mut state = DocumentState::new("doc_1", "/test.md", blocks);

        // Yeni blok ekle
        let new_block = state.add_block(&first_id, false, None);
        assert_eq!(state.blocks.len(), 2);

        // Yeni bloğu sil
        let prev_id = state.delete_block(&new_block.id);
        assert_eq!(state.blocks.len(), 1);
        assert_eq!(prev_id, Some(first_id));
    }

    #[test]
    fn test_flatten_blocks() {
        let mut parent = Block::bullet_list("Parent");
        parent.add_child(Block::bullet_list("Child 1"));
        parent.add_child(Block::bullet_list("Child 2"));

        let state = DocumentState::new("doc_1", "/test.md", vec![parent]);
        let flat = state.flatten_blocks();

        assert_eq!(flat.len(), 3); // Parent + 2 child
    }
}
