use crate::{
    exports::{read_bytes, DOCUMENT_LIMIT},
    jobs::Job,
    models,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{
    imageops::{self, FilterType},
    DynamicImage, GrayImage, ImageDecoder, ImageFormat, ImageReader, RgbaImage,
};
use rten_tensor::{prelude::*, NdTensor};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Cursor, path::Path};
use tauri::{async_runtime::spawn_blocking, AppHandle};
use tempfile::NamedTempFile;

const MAX_PIXELS: u64 = 16_777_216;
const SIZE: usize = 320;
type Result<T> = std::result::Result<T, String>;

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(crate) struct Source {
    pub(crate) pixels: RgbaImage,
    pub(crate) hash: [u8; 32],
}

// Final, straight alpha. One byte per pixel rather than a JSON number per sample.
#[derive(Deserialize, Serialize)]
pub(crate) struct Mask {
    width: u32,
    height: u32,
    hash: String,
    alpha: String,
}

impl Source {
    fn preview(self) -> Vec<u8> {
        // Unpremultiplied RGBA + little-endian dimensions + SHA-256. The WebView
        // can wrap the binary response directly without a second image decoder.
        let (w, h) = self.pixels.dimensions();
        let mut bytes = self.pixels.into_raw();
        bytes.extend(w.to_le_bytes());
        bytes.extend(h.to_le_bytes());
        bytes.extend(self.hash);
        bytes
    }

    fn mask(self, mut matte: GrayImage) -> Mask {
        let (width, height) = self.pixels.dimensions();
        for (a, p) in matte.iter_mut().zip(self.pixels.pixels()) {
            *a = ((u16::from(*a) * u16::from(p[3]) + 127) / 255) as u8;
        }
        Mask {
            width,
            height,
            hash: STANDARD.encode(self.hash),
            alpha: STANDARD.encode(matte.into_raw()),
        }
    }
}

pub(crate) fn read(path: &Path) -> Result<Source> {
    let data = read_bytes(path, DOCUMENT_LIMIT)?;
    let mut reader = ImageReader::new(Cursor::new(&data))
        .with_guessed_format()
        .map_err(error)?;
    if !matches!(
        reader.format(),
        Some(
            ImageFormat::Png
                | ImageFormat::Jpeg
                | ImageFormat::Gif
                | ImageFormat::WebP
                | ImageFormat::Tiff
                | ImageFormat::Bmp
        )
    ) {
        return Err("Choose a PNG, JPEG, GIF, WebP, TIFF or BMP photo.".into());
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits.clone());
    let mut decoder = reader.into_decoder().map_err(error)?;
    let (width, height) = decoder.dimensions();
    let count = u64::from(width) * u64::from(height);
    if count == 0 || count > MAX_PIXELS || limits.check_dimensions(width, height).is_err() {
        return Err("Choose a photo up to 8192 px per side and 16,777,216 pixels total.".into());
    }
    limits
        .reserve(decoder.total_bytes().max(count * 4))
        .map_err(error)?;
    decoder.set_limits(limits).map_err(error)?;
    let orientation = decoder.orientation().map_err(error)?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(error)?;
    image.apply_orientation(orientation);
    Ok(Source {
        pixels: image.into_rgba8(),
        hash: Sha256::digest(&data).into(),
    })
}

fn segment(path: &Path, model: &models::VerifiedModel, job: &Job) -> Result<Mask> {
    job.check_sources()?;
    let mut source = read(path)?;
    job.progress(0.15);
    job.check()?;
    // Composite hidden RGB on neutral gray before shrinking for the model.
    // Export always reads the untouched full-resolution colors.
    for p in source.pixels.pixels_mut() {
        let a = u16::from(p[3]);
        if a < 255 {
            for c in &mut p.0[..3] {
                *c = ((u16::from(*c) * a + 127 * (255 - a) + 127) / 255) as u8;
            }
        }
    }
    let rgb = imageops::resize(
        &source.pixels,
        SIZE as u32,
        SIZE as u32,
        FilterType::Triangle,
    );
    let input = NdTensor::from_fn([1, 3, SIZE, SIZE], |[_, c, y, x]| {
        (rgb[(x as u32, y as u32)][c] as f32 / 255. - [0.485, 0.456, 0.406][c])
            / [0.229, 0.224, 0.225][c]
    });
    job.progress(0.30);
    job.check()?;
    let net = rten::Model::load(model.bytes().to_vec()).map_err(error)?;
    job.check()?;
    let result = net
        .run_one(input.into(), None)
        .map_err(error)?
        .into_tensor::<f32>()
        .ok_or("Unexpected background model output.")?;
    job.check()?;
    job.progress(0.78);
    if result.len() != SIZE * SIZE || !result.iter().all(|v| v.is_finite()) {
        return Err("The background model returned an invalid mask.".into());
    }
    let bytes = result
        .iter()
        .map(|v| (v.clamp(0., 1.) * 255.).round() as u8)
        .collect();
    let predicted =
        GrayImage::from_raw(SIZE as u32, SIZE as u32, bytes).ok_or("Invalid mask dimensions.")?;
    let (w, h) = source.pixels.dimensions();
    let matte = imageops::resize(&predicted, w, h, FilterType::Triangle);
    job.check()?;
    job.progress(0.91);
    let mask = source.mask(matte);
    job.check_sources()?;
    job.progress(1.);
    Ok(mask)
}

fn export(path: &Path, mask: &Mask, target: &Path, job: &Job) -> Result<String> {
    job.check()?;
    let format = match ImageFormat::from_path(target) {
        Ok(f @ (ImageFormat::Png | ImageFormat::WebP)) => f,
        _ => return Err("Save as PNG or WebP.".into()),
    };
    let pixels = masked_pixels(path, mask, job)?;
    let mut file =
        NamedTempFile::new_in(target.parent().ok_or("Choose a destination.")?).map_err(error)?;
    pixels
        .write_to(file.as_file_mut(), format)
        .map_err(error)?;
    job.check()?;
    let saved = job.publish(file, target)?;
    job.progress(1.);
    Ok(saved)
}

pub(crate) fn automatic_cutout(path: &Path, job: &Job) -> Result<RgbaImage> {
    let mask = segment(path, &models::acquire("background")?, job)?;
    masked_pixels(path, &mask, job)
}

fn masked_pixels(path: &Path, mask: &Mask, job: &Job) -> Result<RgbaImage> {
    job.check_sources()?;
    let mut source = read(path)?;
    if source.pixels.dimensions() != (mask.width, mask.height)
        || mask.hash != STANDARD.encode(source.hash)
    {
        return Err("The photo changed. Open it again before exporting.".into());
    }
    job.progress(0.3);
    job.check()?;
    let count = source.pixels.len() / 4;
    if mask.alpha.len() != count.div_ceil(3) * 4 {
        return Err("Invalid mask length.".into());
    }
    let alpha = STANDARD.decode(&mask.alpha).map_err(error)?;
    if alpha.len() != count {
        return Err("Invalid mask length.".into());
    }
    for (p, a) in source.pixels.pixels_mut().zip(alpha) {
        p[3] = p[3].min(a);
    }
    job.check()?;
    job.progress(0.5);
    Ok(source.pixels)
}

#[tauri::command]
pub(crate) async fn preview_cutout(path: String) -> Result<tauri::ipc::Response> {
    spawn_blocking(move || read(Path::new(&path)).map(Source::preview))
        .await
        .map_err(error)?
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub(crate) async fn segment_image(app: AppHandle, path: String, job: String) -> Result<Mask> {
    let task = Job::start(&app, job)?;
    spawn_blocking(move || {
        task.check()?;
        segment(Path::new(&path), &models::acquire("background")?, &task)
    })
    .await
    .map_err(error)?
}

#[tauri::command]
pub(crate) async fn export_cutout(
    app: AppHandle,
    path: String,
    mask: Mask,
    target: String,
    job: String,
) -> Result<String> {
    let task = Job::start(&app, job)?;
    spawn_blocking(move || export(Path::new(&path), &mask, Path::new(&target), &task))
        .await
        .map_err(error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;
    use std::{fs, path::PathBuf};

    fn photo(path: &Path) -> Source {
        RgbaImage::from_fn(4, 1, |x, _| {
            Rgba([128, 25, 54, [0, 254, 255, 73][x as usize]])
        })
        .save(path)
        .unwrap();
        read(path).unwrap()
    }

    #[test]
    fn exact_feathered_alpha_and_safe_publication() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source.png");
        let source = photo(&path);
        let original = fs::read(&path).unwrap();
        let job = Job::test("cutout-alpha");
        let mask = source.mask(GrayImage::from_raw(4, 1, vec![255, 128, 1, 255]).unwrap());
        assert_eq!(STANDARD.decode(&mask.alpha).unwrap(), [0, 127, 1, 73]);
        for ext in ["png", "webp"] {
            let target = path.with_extension(ext);
            let actual = export(&path, &mask, &target, &job).unwrap();
            if ext == "png" {
                assert!(actual.ends_with("source (2).png"));
            }
            let result = image::open(actual).unwrap().into_rgba8();
            let cutout_alpha = result[(0, 0)][3];
            assert_eq!(cutout_alpha, 0);
            assert_eq!(
                result.pixels().map(|p| p[3]).collect::<Vec<_>>(),
                [0, 127, 1, 73]
            );
        }
        assert_eq!(original, fs::read(path).unwrap());
    }

    #[test]
    fn queue_cutout_checks_stamps_before_decoding_changed_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo.png");
        let mask = photo(&path).mask(GrayImage::new(4, 1));
        let id = "q-cutout-changed";
        let task = Job::test(id);
        tauri::async_runtime::block_on(async {
            let sources = crate::queue::queue_sources(vec![path.to_string_lossy().into_owned()])
                .await
                .unwrap()
                .into_iter()
                .collect::<Result<Vec<_>>>()
                .unwrap();
            crate::queue::queue_begin(id.into(), sources).await.unwrap();
        });
        fs::write(&path, b"damaged PNG").unwrap();
        let error = export(&path, &mask, &dir.path().join("out.png"), &task).unwrap_err();
        crate::queue::queue_end(id.into());
        assert!(error.contains("Start a fresh run."), "{error}");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn rejects_oversize_changed_sources_bad_masks_and_canceled_exports() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source.png");
        let job = Job::test("cutout-guard");
        let mut mask = photo(&path).mask(GrayImage::new(4, 1));
        let target = dir.path().join("saved.png");
        assert!(export(&path, &mask, &path.with_extension("jpg"), &job).is_err());
        mask.alpha = STANDARD.encode([255; 3]);
        assert!(export(&path, &mask, &target, &job).is_err());
        mask.alpha = STANDARD.encode([255; 4]);
        RgbaImage::new(4, 1).save(&path).unwrap();
        assert!(export(&path, &mask, &target, &job).is_err());
        photo(&path);
        crate::jobs::cancel_job("cutout-guard".into()).unwrap();
        assert!(export(&path, &mask, &target, &job).is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        RgbaImage::new(8193, 1).save(&path).unwrap();
        assert!(read(&path).is_err());
    }

    #[test]
    fn preview_needs_no_model_and_missing_weights_are_actionable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source.png");
        let source = photo(&path);
        let binary = source.preview();
        assert_eq!(binary.len(), 4 * 4 + 40);
        assert_eq!(&binary[16..24], &[4, 0, 0, 0, 1, 0, 0, 0]);
        let error = models::test_background(dir.path()).err().unwrap();
        assert!(error.contains("Optional models"));
    }

    #[test]
    #[ignore = "requires CIPHERLOOM_FIXTURES with local U2NetP and sample photo"]
    fn offline_cpu_cutout() {
        let base = PathBuf::from(std::env::var_os("CIPHERLOOM_FIXTURES").unwrap());
        let dir = tempfile::tempdir().unwrap();
        fs::copy(
            base.join("weights/u2netp.onnx"),
            dir.path().join("u2netp.onnx"),
        )
        .unwrap();
        let path = base.join("samples/art.png");
        let job = Job::test("cutout-cpu");
        let model = models::test_background(dir.path()).unwrap();
        let mask = segment(&path, &model, &job).unwrap();
        assert_eq!(
            (mask.width, mask.height),
            image::image_dimensions(&path).unwrap()
        );
        let alpha = STANDARD.decode(&mask.alpha).unwrap();
        assert!(alpha.contains(&0) && alpha.contains(&255));
        assert!(alpha.iter().any(|&a| (10..245).contains(&a)));
        let saved = export(&path, &mask, &dir.path().join("output.png"), &job).unwrap();
        let image = image::open(saved).unwrap().into_rgba8();
        assert!(image.pixels().map(|p| p[3]).eq(alpha));
    }
}
