use crate::commands::validate_preview_media_path;
use crate::file_types::{classify_and_extract_ext, is_preview_category, mime_type_for_extension, MAX_PREVIEW_FILE_SIZE};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use tauri::http::{header, Request, Response, StatusCode};

const MAX_RANGE_CHUNK_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB per Range slice

pub fn percent_decode_path(raw: &str) -> Result<String, String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("Geçersiz yüzde kodlaması".to_string());
            }
            let hi = hex_val(bytes[i + 1]).ok_or_else(|| "Geçersiz yüzde kodlaması".to_string())?;
            let lo = hex_val(bytes[i + 2]).ok_or_else(|| "Geçersiz yüzde kodlaması".to_string())?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }

    String::from_utf8(out).map_err(|_| "Dosya yolu geçerli UTF-8 değil".to_string())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Parses a single HTTP `Range: bytes=...` header against `file_len`.
/// Returns `Ok(Some((start, end_inclusive)))`, `Ok(None)` if no Range header,
/// or `Err(())` if the range is malformed or unsatisfiable (HTTP 416).
pub fn parse_single_byte_range(range_header: &str, file_len: u64) -> Result<(u64, u64), ()> {
    if file_len == 0 {
        return Err(());
    }
    let spec = range_header.trim().strip_prefix("bytes=").ok_or(())?;
    // Only single-range requests are supported; multi-range falls back to first or error
    if spec.contains(',') {
        return Err(());
    }
    let (start_str, end_str) = spec.split_once('-').ok_or(())?;
    let start_str = start_str.trim();
    let end_str = end_str.trim();

    if start_str.is_empty() {
        // Suffix byte range: bytes=-N
        let suffix: u64 = end_str.parse().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        let start = file_len.saturating_sub(suffix);
        return Ok((start, file_len - 1));
    }

    let start: u64 = start_str.parse().map_err(|_| ())?;
    if start >= file_len {
        return Err(());
    }

    let end = if end_str.is_empty() {
        (start.saturating_add(MAX_RANGE_CHUNK_BYTES - 1)).min(file_len - 1)
    } else {
        let parsed_end: u64 = end_str.parse().map_err(|_| ())?;
        if parsed_end < start {
            return Err(());
        }
        parsed_end
            .min(file_len - 1)
            .min(start.saturating_add(MAX_RANGE_CHUNK_BYTES - 1))
    };

    Ok((start, end))
}

fn error_response(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

pub fn build_media_response(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let raw_uri_path = request.uri().path();
    let trimmed = raw_uri_path.strip_prefix('/').unwrap_or(raw_uri_path);
    let decoded_path = match percent_decode_path(trimmed) {
        Ok(p) if !p.is_empty() => p,
        _ => return error_response(StatusCode::BAD_REQUEST, "Geçersiz dosya yolu"),
    };

    let canonical = match validate_preview_media_path(&PathBuf::from(&decoded_path)) {
        Ok(p) => p,
        Err(err) => return error_response(StatusCode::FORBIDDEN, &err),
    };

    let (ext, classification) = classify_and_extract_ext(&canonical);
    let is_preview = matches!(
        classification,
        crate::file_types::ExtensionClassification::Known(cat) if is_preview_category(cat)
    );
    if !is_preview {
        return error_response(StatusCode::FORBIDDEN, "Bu dosya türü medya protokolünden sunulamaz");
    }

    let mime_type = mime_type_for_extension(ext.as_deref());

    let mut file = match File::open(&canonical) {
        Ok(f) => f,
        Err(_) => return error_response(StatusCode::NOT_FOUND, "Dosya açılamadı"),
    };

    let meta = match file.metadata() {
        Ok(m) if m.is_file() => m,
        _ => return error_response(StatusCode::NOT_FOUND, "Dosya bulunamadı"),
    };

    let file_len = meta.len();
    if file_len > MAX_PREVIEW_FILE_SIZE {
        return error_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Dosya önizleme sınırını (50 MB) aşıyor",
        );
    }

    if let Some(range_val) = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
    {
        let Ok((start, end)) = parse_single_byte_range(range_val, file_len) else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{file_len}"))
                .body(Vec::new())
                .unwrap_or_else(|_| Response::new(Vec::new()));
        };

        let chunk_len = (end - start + 1) as usize;
        if file.seek(SeekFrom::Start(start)).is_err() {
            return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Dosya okunamadı");
        }

        let mut buf = vec![0u8; chunk_len];
        if file.read_exact(&mut buf).is_err() {
            return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Dosya okunamadı");
        }

        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, mime_type)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, buf.len().to_string())
            .header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{end}/{file_len}"),
            )
            .header(header::CACHE_CONTROL, "private, max-age=300")
            .body(buf)
            .unwrap_or_else(|_| Response::new(Vec::new()));
    }

    let mut buf = Vec::with_capacity(usize::try_from(file_len).unwrap_or(0));
    if file.take(MAX_PREVIEW_FILE_SIZE + 1).read_to_end(&mut buf).is_err() {
        return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Dosya okunamadı");
    }
    if (buf.len() as u64) > MAX_PREVIEW_FILE_SIZE {
        return error_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Dosya önizleme sınırını (50 MB) aşıyor",
        );
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime_type)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, buf.len().to_string())
        .header(header::CACHE_CONTROL, "private, max-age=300")
        .body(buf)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_percent_decode_path_handles_utf8_spaces_and_symbols() {
        assert_eq!(
            percent_decode_path("%2Fhome%2Frumata%2FBelgeler%2FS%C4%B1nav%20Takvimi.pdf").unwrap(),
            "/home/rumata/Belgeler/Sınav Takvimi.pdf"
        );
        assert_eq!(
            percent_decode_path("C%3A%5CUsers%5Ctest%20file.png").unwrap(),
            r"C:\Users\test file.png"
        );
        assert!(percent_decode_path("%ZZbad").is_err());
        assert!(percent_decode_path("trailing%2").is_err());
    }

    #[test]
    fn test_parse_single_byte_range() {
        assert_eq!(parse_single_byte_range("bytes=0-99", 1000), Ok((0, 99)));
        assert_eq!(parse_single_byte_range("bytes=500-", 1000), Ok((500, 999)));
        assert_eq!(parse_single_byte_range("bytes=-100", 1000), Ok((900, 999)));
        // Open-ended range on large file is bounded to MAX_RANGE_CHUNK_BYTES
        assert_eq!(
            parse_single_byte_range("bytes=0-", 10 * 1024 * 1024),
            Ok((0, MAX_RANGE_CHUNK_BYTES - 1))
        );
        // Invalid / unsatisfiable ranges
        assert!(parse_single_byte_range("bytes=1000-1005", 1000).is_err());
        assert!(parse_single_byte_range("bytes=200-100", 1000).is_err());
        assert!(parse_single_byte_range("bytes=0-10,20-30", 1000).is_err());
        assert!(parse_single_byte_range("bytes=0-10", 0).is_err());
    }
}
