use crate::block::{Block, BlockType, Document};

// pulldown_cmark: Rust'in pop parser kutuphanesi
// Event tabanli calisir
use pulldown_cmark::{Event, HeadingLevel, Options, Parser, Tag, TagEnd};

// Parse
//React tarafindaki parseMarkDown() func karsiligi

// How work?
/*
1- pulldown_cmark, markdown'i "event"lere ayirir
2- Her event'i isleyip uygun Block'a ceviririz
3- Nested yapilar icin stack (yigin) kullaniliriz
*/

pub fn parse_markdown(content: &str) -> Document {
    // Parser Ayarlari

    // Options: hangi markdown ozelliklerinin aktif olacagini belirler
    // - ENABLE_TABLES: Tablo destegi
    // - ENABLE_STRIKETHROUGH: Ustu cizgili metin (~~metin~~)
    // - ENABLE_TASKLISTS: Checkbox listeler (- [ ] gorev )

    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;

    // Parser olustur
    let parser = Parser::new_ext(content, options);

    // Sonuc bloklar
    let mut blocks: Vec<Block> = Vec::new();

    // Ic ice listeler icin yiginlar
    let mut list_type_stack: Vec<BlockType> = Vec::new();
    let mut item_stack: Vec<Block> = Vec::new();

    // Mevcut metin biriktirici
    // Birden fazla Text event'i birlestirmek icin
    let mut current_text = String::new();

    // Mevcut blok turu (None = henuz blok baslamadi)
    let mut current_block_type: Option<BlockType> = None;

    // Baslik seviyesi (heading icin)
    let mut current_heading_level: Option<u8> = None;

    // Kod blogu icinde miyiz?
    let mut in_code_block = false;

    // Kod blogu dil bilgisi (ornegin: "rust", "javascript")
    let mut current_info_string: Option<String> = None;

    // Event isleme
    for event in parser {
        match event {
            // Baslangic eventleri (Start)
            Event::Start(tag) => {
                match tag {
                    // baslik
                    Tag::Heading { level, .. } => {
                        current_block_type = Some(BlockType::Heading);
                        current_heading_level = Some(heading_level_to_u8(level));
                    }
                    // paragraph
                    Tag::Paragraph => {
                        // Eger liste icinde degilsek ve baska blok acik degilse paragraf baslat
                        if item_stack.is_empty() && current_block_type.is_none() {
                            current_block_type = Some(BlockType::Paragraph);
                        }
                    }

                    // Listeler
                    Tag::List(ordered) => {
                        if let Some(parent_item) = item_stack.last_mut() {
                            let trimmed = current_text.trim();
                            if !trimmed.is_empty() {
                                parent_item.content = trimmed.to_string();
                                current_text.clear();
                            }
                        }
                        let list_type = if ordered.is_some() {
                            BlockType::NumberedList
                        } else {
                            BlockType::BulletList
                        };
                        list_type_stack.push(list_type);
                        current_block_type = Some(list_type);
                    }

                    // Liste elemanin baslangici
                    Tag::Item => {
                        let list_type = list_type_stack
                            .last()
                            .copied()
                            .unwrap_or(BlockType::BulletList);
                        item_stack.push(Block::new(list_type, ""));
                    }

                    // Alinti baslangici (>)
                    Tag::BlockQuote => {
                        current_block_type = Some(BlockType::Quote);
                    }

                    // Kod Blogu baslangici (```)
                    Tag::CodeBlock(kind) => {
                        current_block_type = Some(BlockType::Code);
                        in_code_block = true;
                        // Dil bilgisini al (```rust veya ```javascript gibi)
                        current_info_string = match kind {
                            pulldown_cmark::CodeBlockKind::Fenced(info) => {
                                let info_str = info.trim();
                                if info_str.is_empty() {
                                    None
                                } else {
                                    Some(info_str.to_string())
                                }
                            }
                            pulldown_cmark::CodeBlockKind::Indented => None,
                        };
                    }

                    // Digerleri 'ignore' for now
                    _ => {}
                }
            }

            // Bitis eventleri
            Event::End(tag_end) => {
                match tag_end {
                    // Baslik bitisi
                    TagEnd::Heading(_) => {
                        if let Some(level) = current_heading_level.take() {
                            let block = Block::heading(level, current_text.trim());
                            blocks.push(block);
                            current_text.clear();
                            current_block_type = None;
                        }
                    }

                    // Paragraf Bitisi
                    TagEnd::Paragraph => {
                        if item_stack.is_empty() && current_block_type == Some(BlockType::Paragraph)
                        {
                            let text = current_text.trim();
                            if !text.is_empty() {
                                blocks.push(Block::paragraph(text));
                            }
                            current_text.clear();
                            current_block_type = None;
                        } else if current_block_type == Some(BlockType::Quote)
                            && !current_text.ends_with('\n')
                        {
                            current_text.push('\n');
                        }
                    }

                    // Liste elemani bitisi
                    TagEnd::Item => {
                        if let Some(mut item) = item_stack.pop() {
                            let text = current_text.trim();
                            if !text.is_empty() {
                                if item.content.is_empty() {
                                    item.content = text.to_string();
                                } else {
                                    item.content.push(' ');
                                    item.content.push_str(text);
                                }
                                current_text.clear();
                            }

                            if let Some(parent) = item_stack.last_mut() {
                                parent.add_child(item);
                            } else {
                                blocks.push(item);
                            }
                        }
                    }

                    // Liste Bitisi
                    TagEnd::List(_) => {
                        list_type_stack.pop();
                        if list_type_stack.is_empty() {
                            current_block_type = None;
                        } else {
                            current_block_type = list_type_stack.last().copied();
                        }
                    }

                    // Alinti Bitisi
                    TagEnd::BlockQuote => {
                        let raw = current_text.trim();
                        let (block_type, content) = if let Some(rest) = raw.strip_prefix("[!info]") {
                            (BlockType::Callout, rest.trim())
                        } else if let Some(rest) = raw.strip_prefix("[!toggle]") {
                            (BlockType::Toggle, rest.trim())
                        } else {
                            (BlockType::Quote, raw)
                        };

                        let block = Block::new(block_type, content);
                        blocks.push(block);
                        current_text.clear();
                        current_block_type = None;
                    }

                    // Kod Blogunun Bitisi
                    TagEnd::CodeBlock => {
                        let block =
                            Block::code(current_text.trim_end(), current_info_string.as_deref());
                        blocks.push(block);
                        current_text.clear();
                        current_block_type = None;
                        in_code_block = false;
                        current_info_string = None;
                    }
                    _ => {}
                }
            }

            // metin
            Event::Text(text) => {
                current_text.push_str(&text);
            }

            // Checkbox (TaskListMarker)
            Event::TaskListMarker(checked) => {
                if let Some(item) = item_stack.last_mut() {
                    item.block_type = BlockType::Checkbox;
                    item.checked = Some(checked);
                } else {
                    current_block_type = Some(BlockType::Checkbox);
                }
            }

            // Kod Event
            Event::Code(code) => {
                // Inline code: `kod` seklinde
                current_text.push('`');
                current_text.push_str(&code);
                current_text.push('`');
            }

            // Yatay Cizgi
            Event::Rule => {
                blocks.push(Block::new(BlockType::Divider, ""));
            }

            // Sert/yumusak satir sonu
            Event::SoftBreak | Event::HardBreak => {
                if in_code_block || current_block_type == Some(BlockType::Quote) {
                    current_text.push('\n');
                } else {
                    current_text.push(' ');
                }
            }

            // Diger eventler simdilik ignore
            _ => {}
        }
    }
    // kalan son metin varsa paragraf olarak ekle
    if !current_text.trim().is_empty() {
        blocks.push(Block::paragraph(current_text.trim()));
    }

    // Bos dokuman icin en az bir blok olmali
    if blocks.is_empty() {
        blocks.push(Block::empty());
    }

    Document::from_blocks(blocks)
}

// Block -> Markdown Donusumu Serialize
// React te serialize() func karsiligi

// Recursive
// kendi kendini cagirir (children)

pub fn serialize_blocks(blocks: &[Block]) -> String {
    let mut result = String::with_capacity(blocks.len() * 32);
    serialize_blocks_with_indent(blocks, 0, &mut result);
    result
}

// Belirli bir girinti seviyesiyle tek tampona serialize et
// indent_level: Kac seviye iceride oldugumuzu gosterir (nested lists icin)
fn serialize_blocks_with_indent(blocks: &[Block], indent_level: usize, out: &mut String) {
    let indent = "  ".repeat(indent_level);

    for block in blocks {
        match block.block_type {
            // Baslik (# ## ###) - Basliklar girinti almaz
            BlockType::Heading => {
                let level = block.depth.unwrap_or(1) as usize;
                for _ in 0..level {
                    out.push('#');
                }
                out.push(' ');
                out.push_str(&block.content);
                out.push('\n');
            }

            // Paragraf
            BlockType::Paragraph => {
                out.push_str(&indent);
                out.push_str(&block.content);
                out.push_str("\n\n");
            }

            // Madde Isaretli Liste (-)
            BlockType::BulletList => {
                out.push_str(&indent);
                out.push_str("- ");
                out.push_str(&block.content);
                out.push('\n');
            }

            // Numarali Liste
            BlockType::NumberedList => {
                out.push_str(&indent);
                out.push_str("1. ");
                out.push_str(&block.content);
                out.push('\n');
            }

            // CheckBox (- [ ])
            BlockType::Checkbox => {
                let check_mark = if block.checked.unwrap_or(false) { "x" } else { " " };
                out.push_str(&indent);
                out.push_str("- [");
                out.push_str(check_mark);
                out.push_str("] ");
                out.push_str(&block.content);
                out.push('\n');
            }

            // Alinti (>) - Cok satirli icerikte her satira onek ekle
            BlockType::Quote => {
                write_prefixed_lines(out, &indent, "> ", &block.content);
                out.push('\n');
            }

            // Yatay cizgi (---)
            BlockType::Divider => {
                out.push_str("---\n");
            }

            // Callout (> [!info])
            BlockType::Callout => {
                out.push_str(&indent);
                out.push_str("> [!info]\n");
                write_prefixed_lines(out, &indent, "> ", &block.content);
                out.push('\n');
            }

            // Acilir Blok (> [!toggle])
            BlockType::Toggle => {
                out.push_str(&indent);
                out.push_str("> [!toggle]\n");
                write_prefixed_lines(out, &indent, "> ", &block.content);
                out.push('\n');
            }

            // Kod Blogu (```)
            BlockType::Code => {
                let lang = block.info_string.as_deref().unwrap_or("");
                out.push_str("```");
                out.push_str(lang);
                out.push('\n');
                for line in block.content.lines() {
                    out.push_str(&indent);
                    out.push_str(line);
                    out.push('\n');
                }
                if block.content.is_empty() {
                    out.push('\n');
                }
                out.push_str("```\n");
            }
        }

        if let Some(children) = &block.children {
            if !children.is_empty() {
                serialize_blocks_with_indent(children, indent_level + 1, out);
            }
        }
    }
}

fn write_prefixed_lines(out: &mut String, indent: &str, prefix: &str, content: &str) {
    let mut wrote_any = false;
    for line in content.lines() {
        out.push_str(indent);
        out.push_str(prefix);
        out.push_str(line);
        out.push('\n');
        wrote_any = true;
    }
    if !wrote_any {
        out.push_str(indent);
        out.push_str(prefix.trim_end());
        out.push('\n');
    }
}

// yardimci func.
//headinglevel enum
fn heading_level_to_u8(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

//Round-Trip Fonksiyonu
pub fn round_trip(markdown: &str) -> String {
    let document = parse_markdown(markdown);
    serialize_blocks(&document.children)
}

// testler
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_heading() {
        let markdown = " # Ana Baslik\n\n## Alt Baslik";
        let doc = parse_markdown(markdown);

        assert_eq!(doc.children.len(), 2);
        assert_eq!(doc.children[0].block_type, BlockType::Heading);
        assert_eq!(doc.children[0].depth, Some(1));
        assert_eq!(doc.children[0].content, "Ana Baslik");
    }
    #[test]
    fn test_parse_paragraph() {
        let markdown = "Bu bir paragraf.\n\nBu da başka bir paragraf.";
        let doc = parse_markdown(markdown);

        assert_eq!(doc.children.len(), 2);
        assert_eq!(doc.children[0].block_type, BlockType::Paragraph);
    }

    #[test]
    fn test_parse_bullet_list() {
        let markdown = "- Madde 1\n- Madde 2\n- Madde 3";
        let doc = parse_markdown(markdown);

        assert_eq!(doc.children.len(), 3);
        assert_eq!(doc.children[0].block_type, BlockType::BulletList);
        assert_eq!(doc.children[0].content, "Madde 1");
    }

    #[test]
    fn test_serialize_heading() {
        let blocks = vec![Block::heading(1, "Başlık 1"), Block::heading(2, "Başlık 2")];

        let markdown = serialize_blocks(&blocks);
        assert!(markdown.contains("# Başlık 1"));
        assert!(markdown.contains("## Başlık 2"));
    }

    #[test]
    fn test_serialize_list() {
        let blocks = vec![Block::bullet_list("Madde 1"), Block::bullet_list("Madde 2")];

        let markdown = serialize_blocks(&blocks);
        assert!(markdown.contains("- Madde 1"));
        assert!(markdown.contains("- Madde 2"));
    }

    #[test]
    fn test_round_trip_simple() {
        let original = "# Başlık\n\nBu bir paragraf.\n\n- Liste 1\n- Liste 2\n";
        let result = round_trip(original);

        // Temel yapı korunmalı
        assert!(result.contains("# Başlık"));
        assert!(result.contains("paragraf"));
        assert!(result.contains("- Liste 1"));
    }

    #[test]
    fn test_parse_nested_lists() {
        let markdown = "- Parent 1\n  - Child 1a\n  - [x] Child 1b\n- Parent 2\n";
        let doc = parse_markdown(markdown);

        assert_eq!(doc.children.len(), 2);
        assert_eq!(doc.children[0].content, "Parent 1");
        let children = doc.children[0].children.as_ref().expect("children expected");
        assert_eq!(children.len(), 2);
        assert_eq!(children[0].content, "Child 1a");
        assert_eq!(children[1].block_type, BlockType::Checkbox);
        assert_eq!(children[1].checked, Some(true));
        assert_eq!(doc.children[1].content, "Parent 2");
    }

    #[test]
    fn test_serialize_multiline_quote_and_callout() {
        let blocks = vec![
            Block::new(BlockType::Quote, "Satir 1\nSatir 2"),
            Block::new(BlockType::Callout, "Bilgi 1\nBilgi 2"),
        ];
        let md = serialize_blocks(&blocks);
        assert!(md.contains("> Satir 1\n> Satir 2\n"), "got:\n{}", md);
        assert!(md.contains("> [!info]\n> Bilgi 1\n> Bilgi 2\n"), "got:\n{}", md);

        let parsed = parse_markdown(&md);
        assert_eq!(parsed.children.len(), 2);
        assert_eq!(parsed.children[0].block_type, BlockType::Quote);
        assert_eq!(parsed.children[0].content, "Satir 1\nSatir 2");
        assert_eq!(parsed.children[1].block_type, BlockType::Callout);
        assert_eq!(parsed.children[1].content, "Bilgi 1\nBilgi 2");
    }
}
