//! Resolve local assets off the UI thread. The digest and preview always come
//! from the same read. Only names, paths, dimensions and hashes are persisted.
use crate::{
    background,
    exports::{read_bytes, DOCUMENT_LIMIT},
    watermark,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::ImageFormat;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{io::Cursor, path::Path};
use tauri::async_runtime::spawn_blocking;

#[derive(Debug, Serialize)]
pub(crate) struct Logo {
    width: u32,
    height: u32,
    hash: String,
    preview: Option<String>,
}

fn logo(path: &Path, expected: Option<&str>, preview: bool) -> Result<Logo, String> {
    if !path.is_absolute() {
        return Err("Select a local logo.".into());
    }
    let source =
        background::read(path).map_err(|e| format!("Cannot read logo {}. {e}", path.display()))?;
    let hash = STANDARD.encode(source.hash);
    if expected.is_some_and(|value| value != hash) {
        return Err(format!(
            "Logo changed. Choose {} again in Brand Kits.",
            path.display()
        ));
    }
    if !source.pixels.pixels().any(|p| p[3] > 0) {
        return Err("Choose a logo with visible pixels.".into());
    }
    let (width, height) = source.pixels.dimensions();
    let preview = if preview {
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(source.pixels)
            .thumbnail(512.min(width), 512.min(height))
            .write_to(&mut png, ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        Some(STANDARD.encode(png.into_inner()))
    } else {
        None
    };
    Ok(Logo {
        width,
        height,
        hash,
        preview,
    })
}

#[tauri::command]
pub(crate) async fn brand_logo(
    path: String,
    hash: Option<String>,
    preview: bool,
) -> Result<Logo, String> {
    spawn_blocking(move || logo(Path::new(&path), hash.as_deref(), preview))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Debug, Serialize)]
pub(crate) struct Face {
    name: String,
    family: String,
    hash: String,
    weight: u16,
    style: &'static str,
}

fn font(name: &str, expected: Option<&str>) -> Result<Face, String> {
    let (path, index) = watermark::fonts()
        .get(name)
        .ok_or_else(|| format!("Missing installed font {name}."))?;
    let data = read_bytes(path, DOCUMENT_LIMIT)
        .map_err(|e| format!("Cannot read installed font {name}. {e}"))?;
    let hash = STANDARD.encode(Sha256::digest(&data));
    if expected.is_some_and(|value| value != hash) {
        return Err(format!(
            "Font {name} changed. Select it again in Brand Kits."
        ));
    }
    // The path cache may outlive an installed face. Check its collection index
    // and PostScript name again and resolve the family for canvas previews.
    let mut db = fontdb::Database::new();
    db.load_font_data(data);
    let face = db
        .faces()
        .find(|face| face.index == *index && face.post_script_name == name)
        .ok_or_else(|| format!("Missing installed font {name}."))?;
    let (family, _) = face
        .families
        .first()
        .ok_or_else(|| format!("Missing font family for {name}."))?;
    Ok(Face {
        name: name.into(),
        family: family.clone(),
        hash,
        weight: face.weight.0,
        style: match face.style {
            fontdb::Style::Normal => "normal",
            fontdb::Style::Italic => "italic",
            fontdb::Style::Oblique => "oblique",
        },
    })
}

#[tauri::command]
pub(crate) async fn brand_font(name: String, hash: Option<String>) -> Result<Face, String> {
    spawn_blocking(move || font(&name, hash.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    #[test]
    fn pinned_logo_detects_replacement_deletion_and_transparency() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("logo.png");
        let write = |value| {
            RgbaImage::from_pixel(800, 200, Rgba([value; 4]))
                .save(&path)
                .unwrap()
        };
        write(255u8);
        let first = logo(&path, None, true).unwrap();
        assert_eq!((first.width, first.height), (800, 200));
        let bytes = STANDARD.decode(first.preview.unwrap()).unwrap();
        let thumb = image::load_from_memory(&bytes).unwrap();
        assert!(thumb.width() <= 512);
        assert_eq!(thumb.width(), thumb.height() * 4);
        let hash = Some(first.hash.as_str());
        assert!(logo(&path, hash, false).unwrap().preview.is_none());
        write(50);
        assert!(logo(&path, hash, false).unwrap_err().contains("changed"));
        write(0);
        assert!(logo(&path, None, false).unwrap_err().contains("visible"));
        std::fs::remove_file(&path).unwrap();
        assert!(logo(&path, hash, false).unwrap_err().contains("logo.png"));
    }

    #[test]
    fn missing_or_changed_font_never_falls_back() {
        assert!(font("missing-face-example", None)
            .unwrap_err()
            .contains("missing-face-example"));
        if let Some(name) = crate::watermark::fonts()
            .keys()
            .find(|n| font(n, None).is_ok())
        {
            let face = font(name, None).unwrap();
            assert!(!face.family.is_empty());
            assert!((1..=1000).contains(&face.weight));
            assert!(font(name, Some(&face.hash)).is_ok());
            assert!(font(name, Some("other")).unwrap_err().contains("changed"));
        } else {
            assert!(crate::watermark::fonts().is_empty());
        }
    }
}
