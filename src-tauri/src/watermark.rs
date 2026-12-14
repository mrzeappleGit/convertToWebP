use crate::{
    background,
    exports::{read_bytes, DOCUMENT_LIMIT},
    jobs::Job,
    variants::Variant,
};
use ab_glyph::{point, Font, FontRef, ScaleFont};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{imageops, ImageFormat, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::Cursor,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use tauri::{async_runtime::spawn_blocking, AppHandle};
use tempfile::NamedTempFile;

type Result<T> = std::result::Result<T, String>;
type Fonts = BTreeMap<String, (PathBuf, u32)>;

// Cache paths and collection indices only. Reopen the exact installed face
// before use so missing fonts never silently fall back to another family.
pub(crate) fn fonts() -> &'static Fonts {
    static INSTALLED: OnceLock<Fonts> = OnceLock::new();
    INSTALLED.get_or_init(|| {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        db.faces()
            .filter_map(|face| {
                let fontdb::Source::File(path) = &face.source else {
                    return None;
                };
                let name = &face.post_script_name;
                (!name.is_empty()).then(|| (name.clone(), (path.clone(), face.index)))
            })
            .collect()
    })
}

#[tauri::command]
pub(crate) async fn installed_fonts() -> Result<Vec<String>> {
    spawn_blocking(|| {
        fonts()
            .iter()
            .filter(|(_, (path, _))| path.is_file())
            .map(|(name, _)| name.clone())
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub(crate) enum Mark {
    Text {
        text: String,
        font: String,
        hash: Option<String>,
        color: [u8; 3],
    },
    Logo {
        path: PathBuf,
        hash: Option<String>,
    },
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Anchor {
    TopLeft,
    Top,
    TopRight,
    Left,
    Center,
    Right,
    BottomLeft,
    Bottom,
    BottomRight,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WatermarkOptions {
    pub mark: Mark,
    pub anchor: Anchor,
    pub margin_x: u32,
    pub margin_y: u32,
    pub scale: u32,
    pub opacity: u32,
}

fn text_pixels(
    text: &str,
    name: &str,
    [r, g, b]: [u8; 3],
    hash: Option<&str>,
) -> Result<RgbaImage> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 80 || text.chars().any(char::is_control) {
        return Err("Use a single line of 1 to 80 characters.".into());
    }
    let (path, index) = fonts()
        .get(name)
        .ok_or_else(|| format!("Missing installed font: {name}"))?;
    let data =
        read_bytes(path, DOCUMENT_LIMIT).map_err(|e| format!("Cannot read font {name}: {e}"))?;
    if hash.is_some_and(|expected| expected != STANDARD.encode(Sha256::digest(&data))) {
        return Err(format!("Font {name} changed. Preview the workflow again."));
    }
    let font =
        FontRef::try_from_slice_and_index(&data, *index).map_err(|_| "Invalid installed font.")?;
    // Lay out one baseline with kerning, then trim to actual ink bounds.
    let size = (6400. / text.chars().count() as f32).min(256.);
    let scaled = font.as_scaled(size);
    let mut outlines = Vec::new();
    let mut previous = None;
    let mut cursor = 0.;
    let (mut left, mut top, mut right, mut bottom) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
    for ch in text.chars() {
        let id = scaled.glyph_id(ch);
        if let Some(prev) = previous {
            cursor += scaled.kern(prev, id);
        }
        if !ch.is_whitespace() {
            let glyph = id.with_scale_and_position(size, point(cursor, 0.));
            let outline = font
                .outline_glyph(glyph)
                .filter(|_| id.0 != 0)
                .ok_or_else(|| format!("This font cannot draw “{ch}”. Choose another font."))?;
            let bounds = outline.px_bounds();
            left = left.min(bounds.min.x);
            top = top.min(bounds.min.y);
            right = right.max(bounds.max.x);
            bottom = bottom.max(bounds.max.y);
            outlines.push(outline);
        }
        cursor += scaled.h_advance(id);
        previous = Some(id);
    }
    let (width, height) = ((right - left) as u32, (bottom - top) as u32);
    if !(1..=8192).contains(&width) || !(1..=8192).contains(&height) || width * height > 16_777_216
    {
        return Err("Try shorter text or another font.".into());
    }
    let mut pixels = RgbaImage::new(width, height);
    for outline in outlines {
        let start = outline.px_bounds().min;
        outline.draw(|x, y, coverage| {
            let dest = &mut pixels[(x + (start.x - left) as u32, y + (start.y - top) as u32)];
            *dest = Rgba([r, g, b, dest[3].max((coverage * 255.).round() as u8)]);
        });
    }
    Ok(pixels)
}

fn read_image(path: &Path, hash: Option<&str>) -> Result<RgbaImage> {
    let image = background::read(path)?;
    if hash.is_some_and(|value| value != STANDARD.encode(image.hash)) {
        return Err("The image changed. Open it again.".into());
    }
    Ok(image.pixels)
}

impl WatermarkOptions {
    pub(crate) fn render(
        &self,
        path: &Path,
        source_hash: Option<&str>,
        job: &Job,
    ) -> Result<RgbaImage> {
        job.check_sources()?;
        if !(1..=100).contains(&self.scale)
            || !(1..=100).contains(&self.opacity)
            || self.margin_x > 8192
            || self.margin_y > 8192
        {
            return Err("Choose 1–100% width and opacity and 0–8192 px margins.".into());
        }
        let mark = match &self.mark {
            Mark::Text {
                text,
                font,
                color,
                hash,
            } => text_pixels(text, font, *color, hash.as_deref())?,
            Mark::Logo { path, hash } => {
                read_image(path, hash.as_deref()).map_err(|e| format!("Logo: {e}"))?
            }
        };
        if !mark.pixels().any(|p| p[3] > 0) {
            return Err("The watermark is fully transparent.".into());
        }
        job.progress(0.1);
        job.check_sources()?;
        let mut output = read_image(path, source_hash)?;
        let (w, h) = output.dimensions();
        // Keep aspect ratio and clamp insets for tiny photos in a mixed batch.
        let width = ((w * self.scale + 50) / 100).max(1);
        let mut layer = Variant::fit_image(&mark, width, h, job)?;
        let dx = w - layer.width();
        let dy = h - layer.height();
        use Anchor::*;
        let x = match self.anchor {
            TopLeft | Left | BottomLeft => self.margin_x.min(dx),
            TopRight | Right | BottomRight => dx.saturating_sub(self.margin_x),
            _ => dx / 2,
        };
        let y = match self.anchor {
            TopLeft | Top | TopRight => self.margin_y.min(dy),
            BottomLeft | Bottom | BottomRight => dy.saturating_sub(self.margin_y),
            _ => dy / 2,
        };
        job.check()?;
        let mut visible = false;
        for pixel in layer.pixels_mut() {
            pixel[3] = ((u32::from(pixel[3]) * self.opacity + 50) / 100) as u8;
            visible |= pixel[3] > 0;
        }
        if !visible {
            return Err("Increase watermark size or opacity.".into());
        }
        imageops::overlay(&mut output, &layer, x.into(), y.into());
        job.check()?;
        Ok(output)
    }

    fn preview(&self, path: &Path, source_hash: Option<&str>, job: &Job) -> Result<String> {
        let mut output = self.render(path, source_hash, job)?;
        if output.width().max(output.height()) > 1024 {
            output = Variant::fit_image(&output, 1024, 1024, job)?;
        }
        job.check()?;
        let mut bytes = Cursor::new(Vec::new());
        output
            .write_to(&mut bytes, ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        job.check()?;
        Ok(STANDARD.encode(bytes.into_inner()))
    }

    pub(crate) fn export(
        &self,
        path: &Path,
        source_hash: Option<&str>,
        target: &Path,
        job: &Job,
    ) -> Result<String> {
        if ImageFormat::from_path(target).ok() != Some(ImageFormat::Png) {
            return Err("Choose a PNG destination.".into());
        }
        let output = self.render(path, source_hash, job)?;
        job.progress(0.85);
        let mut file = NamedTempFile::new_in(target.parent().ok_or("Choose a destination.")?)
            .map_err(|e| e.to_string())?;
        output
            .write_to(file.as_file_mut(), ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        job.check()?;
        let path = job.publish(file, target)?;
        job.progress(1.);
        Ok(path)
    }
}

#[derive(Serialize)]
pub(crate) struct Info {
    width: u32,
    height: u32,
    hash: String,
}

#[tauri::command]
pub(crate) async fn watermark_info(path: String, logo: Option<bool>) -> Result<Info> {
    spawn_blocking(move || {
        let image = background::read(Path::new(&path))?;
        if logo == Some(true) && !image.pixels.pixels().any(|p| p[3] > 0) {
            return Err("Choose a logo with visible pixels.".into());
        }
        let (width, height) = image.pixels.dimensions();
        Ok(Info {
            width,
            height,
            hash: STANDARD.encode(image.hash),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn pick_watermark_images(app: AppHandle) -> Vec<String> {
    use tauri_plugin_dialog::DialogExt;
    app.dialog()
        .file()
        .set_title("Add images")
        .add_filter(
            "Images",
            &["jpg", "jpeg", "png", "gif", "bmp", "tif", "tiff", "webp"],
        )
        .blocking_pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.to_string())
        .collect()
}

#[tauri::command]
pub(crate) async fn preview_watermark(
    app: AppHandle,
    path: String,
    settings: WatermarkOptions,
    job: String,
    source_hash: Option<String>,
) -> Result<String> {
    let task = Job::start(&app, job)?;
    spawn_blocking(move || settings.preview(Path::new(&path), source_hash.as_deref(), &task))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn apply_watermark(
    app: AppHandle,
    path: String,
    settings: WatermarkOptions,
    target: String,
    job: String,
    source_hash: Option<String>,
) -> Result<String> {
    let task = Job::start(&app, job)?;
    spawn_blocking(move || {
        settings.export(
            Path::new(&path),
            source_hash.as_deref(),
            Path::new(&target),
            &task,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn logo(dir: &Path) -> WatermarkOptions {
        let path = dir.join("mark.png");
        RgbaImage::from_pixel(20, 10, Rgba([255, 0, 0, 128]))
            .save(&path)
            .unwrap();
        WatermarkOptions {
            mark: Mark::Logo { path, hash: None },
            anchor: Anchor::BottomRight,
            margin_x: 24,
            margin_y: 24,
            scale: 20,
            opacity: 50,
        }
    }

    #[test]
    fn preview_matches_export_with_inset_opacity_and_no_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo.png");
        let source = RgbaImage::from_pixel(100, 80, Rgba([0, 0, 255, 255]));
        source.save(&path).unwrap();
        let settings = logo(dir.path());
        let job = Job::test("watermark-inset");
        let preview = settings.preview(&path, None, &job).unwrap();
        let saved = settings.export(&path, None, &path, &job).unwrap();
        assert!(saved.ends_with("photo (2).png"));
        let output = image::open(saved).unwrap().into_rgba8();
        let decoded = image::load_from_memory(&STANDARD.decode(preview).unwrap())
            .unwrap()
            .into_rgba8();
        assert_eq!(decoded, output);
        assert_eq!(image::open(path).unwrap().into_rgba8(), source);
        let bottom_right_margin = output
            .rows()
            .rev()
            .take_while(|row| row.clone().all(|p| p[0] == 0))
            .count();
        assert_eq!(bottom_right_margin, 24);
        assert_eq!(output[(76, 55)], source[(76, 55)]);
        assert_eq!(output[(55, 55)], source[(55, 55)]);
        assert_eq!(output[(56, 45)], source[(56, 45)]);
        for p in [output[(56, 46)], output[(75, 55)]] {
            assert!(p[0].abs_diff(64) <= 1 && p[2].abs_diff(191) <= 1 && p[3] == 255);
        }
    }

    #[test]
    fn a_thin_logo_keeps_the_requested_width_and_right_inset() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo.png");
        RgbaImage::new(100, 80).save(&path).unwrap();
        let settings = logo(dir.path());
        RgbaImage::from_pixel(30, 2, Rgba([20, 30, 40, 255]))
            .save(dir.path().join("mark.png"))
            .unwrap();
        let output = settings
            .render(&path, None, &Job::test("watermark-thin"))
            .unwrap();
        assert_eq!(output[(75, 55)][3], 128);
        assert_eq!(output[(56, 55)][3], 128);
    }

    #[test]
    fn tiny_transparent_source_and_changed_or_missing_assets() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo.png");
        RgbaImage::new(1, 1).save(&path).unwrap();
        let job = Job::test("watermark-small");
        let mut settings = logo(dir.path());
        assert_eq!(
            settings.render(&path, None, &job).unwrap()[(0, 0)].0,
            [255, 0, 0, 64]
        );
        assert!(settings.render(&path, Some("stale"), &job).is_err());
        if let Mark::Logo { hash, .. } = &mut settings.mark {
            *hash = Some("stale".into());
        }
        assert!(settings.render(&path, None, &job).is_err());
        std::fs::remove_file(dir.path().join("mark.png")).unwrap();
        assert!(settings.render(&path, None, &job).is_err());
        settings.mark = Mark::Text {
            text: "ABC".into(),
            hash: None,
            font: "no-such-font-123456".into(),
            color: [255; 3],
        };
        assert!(settings
            .render(&path, None, &job)
            .unwrap_err()
            .contains("font"));
        crate::jobs::cancel_job("watermark-small".into()).unwrap();
        assert_eq!(
            settings.export(&path, None, &path, &job).unwrap_err(),
            "Canceled"
        );
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn installed_font_renders_colored_text_and_validates_bounds() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo.png");
        RgbaImage::new(480, 320).save(&path).unwrap();
        let job = Job::test("watermark-font");
        let mut settings = logo(dir.path());
        settings.anchor = Anchor::TopLeft;
        let fonts = fonts();
        #[cfg(windows)]
        assert!(!fonts.is_empty());
        if fonts.is_empty() {
            return;
        }
        for font in fonts.keys() {
            settings.mark = Mark::Text {
                text: "Studio".into(),
                hash: None,
                font: font.clone(),
                color: [34, 68, 102],
            };
            if let Ok(output) = settings.render(&path, None, &job) {
                assert!(output.pixels().any(|p| p.0 == [34, 68, 102, 128]));
                assert!(output
                    .enumerate_pixels()
                    .all(|(x, y, p)| p[3] == 0 || (x >= 24 && x < 120 && y >= 24)));
                settings.scale = 0;
                assert!(settings.render(&path, None, &job).is_err());
                settings.scale = 100;
                settings.opacity = 101;
                assert!(settings.render(&path, None, &job).is_err());
                return;
            }
        }
        panic!("No installed font rendered Studio");
    }
}
