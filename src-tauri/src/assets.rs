use base64::{engine::general_purpose::STANDARD, Engine};
use image::{
    codecs::{
        gif::GifDecoder,
        ico::{IcoEncoder, IcoFrame},
        png::PngDecoder,
        webp::WebPDecoder,
    },
    imageops, AnimationDecoder, ImageDecoder, ImageFormat, ImageReader, Limits, Rgba, RgbaImage,
};
use serde::Serialize;
use std::{
    cmp::Reverse,
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Cursor, Read, Seek, Write},
    path::Path,
};
type Failure = Box<dyn std::error::Error>;

#[derive(Serialize)]
pub struct Art {
    width: u32,
    height: u32,
    preview: String,
    animated: bool,
}

fn first(mut frames: image::Frames<'_>) -> Result<RgbaImage, Failure> {
    Ok(frames.next().ok_or("No image frames.")??.into_buffer())
}

fn validate_frames(mut frames: image::Frames<'_>) -> Result<(RgbaImage, bool), Failure> {
    let art = frames.next().ok_or("No image frames.")??.into_buffer();
    let mut animated = false;
    for frame in frames {
        frame?;
        animated = true;
    }
    Ok((art, animated))
}

pub(crate) fn read_art(path: &Path) -> Result<(RgbaImage, bool), Failure> {
    let reader = ImageReader::new(BufReader::new(fs::File::open(path)?)).with_guessed_format()?;
    decode_art(reader, false)
}

const DIMENSION_ERROR: &str =
    "Choose an image up to 16,384 px per side and 32,000,000 pixels total.";

fn art_limits() -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    limits
}

// Some codecs ignore the allocation budget. Bound the canvas independently
// before requesting animation frames, native pixels or an RGBA conversion.
fn bounded<D: ImageDecoder>(mut decoder: D) -> Result<D, Failure> {
    let (width, height) = decoder.dimensions();
    let pixels = u64::from(width) * u64::from(height);
    let mut limits = art_limits();
    if limits.check_dimensions(width, height).is_err() || pixels > 32_000_000 {
        return Err(format!("Image is {width} × {height}. {DIMENSION_ERROR}").into());
    }
    // Match ImageReader's reservation of native output within its 512 MiB
    // budget, allowing for RGBA8 even when the source has fewer channels.
    limits.reserve(decoder.total_bytes().max(pixels * 4))?;
    decoder.set_limits(limits)?;
    Ok(decoder)
}

fn decode_art(
    reader: ImageReader<impl BufRead + Seek>,
    validate_animation: bool,
) -> Result<(RgbaImage, bool), Failure> {
    let animated_frame = |frames| {
        if validate_animation {
            validate_frames(frames)
        } else {
            Ok((first(frames)?, true))
        }
    };
    match reader.format() {
        Some(ImageFormat::Gif) => {
            let mut frames = bounded(GifDecoder::new(reader.into_inner())?)?.into_frames();
            if validate_animation {
                return validate_frames(frames);
            }
            let art = frames.next().ok_or("No GIF frames.")??.into_buffer();
            Ok((art, frames.next().is_some()))
        }
        Some(ImageFormat::WebP) => {
            let decoder = bounded(WebPDecoder::new(reader.into_inner())?)?;
            if decoder.has_animation() {
                return animated_frame(decoder.into_frames());
            }
            Ok((
                image::DynamicImage::from_decoder(decoder)?.into_rgba8(),
                false,
            ))
        }
        Some(ImageFormat::Png) => {
            // PNG checks dimensions while parsing the header, before set_limits.
            let decoder = match PngDecoder::with_limits(reader.into_inner(), art_limits()) {
                Err(image::ImageError::Limits(_)) => return Err(DIMENSION_ERROR.into()),
                result => bounded(result?)?,
            };
            if decoder.is_apng()? {
                return animated_frame(decoder.apng()?.into_frames());
            }
            Ok((
                image::DynamicImage::from_decoder(decoder)?.into_rgba8(),
                false,
            ))
        }
        Some(ImageFormat::Bmp | ImageFormat::Tiff | ImageFormat::Jpeg) => {
            let decoder = bounded(reader.into_decoder()?)?;
            Ok((
                image::DynamicImage::from_decoder(decoder)?.into_rgba8(),
                false,
            ))
        }
        _ => Err("Choose a PNG, JPEG, WebP, BMP, TIFF or GIF image.".into()),
    }
}

// imageops filters channels independently. Associate RGB with opacity before
// resampling to prevent hidden colors from bleeding into visible edges.
fn premultiply(art: &mut RgbaImage) {
    for Rgba([r, g, b, a]) in art.pixels_mut() {
        if *a != 255 {
            for c in [r, g, b] {
                *c = ((*c as u16 * *a as u16 + 127) / 255) as u8;
            }
        }
    }
}

fn unpremultiply(art: &mut RgbaImage) {
    for Rgba([r, g, b, a]) in art.pixels_mut() {
        let alpha = *a as u16;
        if alpha != 255 && alpha != 0 {
            for c in [r, g, b] {
                *c = ((*c as u16 * 255 + alpha / 2) / alpha).min(255) as u8;
            }
        }
    }
}

fn inspect(path: &Path) -> Result<Art, Failure> {
    let (art, animated) = read_art(path)?;
    preview_art(art, animated)
}

fn preview_art(mut art: RgbaImage, animated: bool) -> Result<Art, Failure> {
    let (width, height) = art.dimensions();
    let mut png = Cursor::new(Vec::new());
    if width.max(height) > 512 {
        premultiply(&mut art);
        art = image::DynamicImage::ImageRgba8(art)
            .thumbnail(512, 512)
            .into_rgba8();
        unpremultiply(&mut art);
    }
    art.write_to(&mut png, ImageFormat::Png)?;
    let data = STANDARD.encode(png.into_inner());
    Ok(Art {
        width,
        height,
        preview: format!("data:image/png;base64,{data}"),
        animated,
    })
}

const RASTER_LIMIT: u64 = 10 * 1024 * 1024;
const RASTER_SIZE_ERROR: &str = "Images must be 10 MiB or smaller.";

#[derive(Serialize)]
pub struct Raster {
    mime: &'static str,
    extension: &'static str,
    encoded: String,
    preview: String,
}

fn raster_type(format: Option<ImageFormat>) -> Result<(&'static str, &'static str), Failure> {
    match format {
        Some(ImageFormat::Png) => Ok(("image/png", "png")),
        Some(ImageFormat::Jpeg) => Ok(("image/jpeg", "jpg")),
        Some(ImageFormat::WebP) => Ok(("image/webp", "webp")),
        Some(ImageFormat::Bmp) => Ok(("image/bmp", "bmp")),
        Some(ImageFormat::Tiff) => Ok(("image/tiff", "tiff")),
        Some(ImageFormat::Gif) => Ok(("image/gif", "gif")),
        _ => Err("Choose a PNG, JPEG, WebP, BMP, TIFF or GIF image.".into()),
    }
}

fn read_raster_bytes(path: &Path) -> Result<Vec<u8>, Failure> {
    let file = fs::File::open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err("Choose a single image file.".into());
    }
    if metadata.len() > RASTER_LIMIT {
        return Err(RASTER_SIZE_ERROR.into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(RASTER_LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > RASTER_LIMIT {
        return Err(RASTER_SIZE_ERROR.into());
    }
    Ok(bytes)
}

fn raster_bytes(data: &str) -> Result<(Vec<u8>, Option<&str>), Failure> {
    let data = data.trim();
    let (payload, expected) = if let Some(url) = data.strip_prefix("data:") {
        let (mime, payload) = url
            .split_once(',')
            .and_then(|(header, payload)| Some((header.strip_suffix(";base64")?, payload)))
            .ok_or("Expected a Base64 image data URL.")?;
        (payload, Some(mime))
    } else {
        (data, None)
    };
    // Bound the compacted payload before allocating a decode buffer.
    let max_len = (RASTER_LIMIT as usize).div_ceil(3) * 4;
    let mut compact = Vec::new();
    for byte in payload.bytes().filter(|byte| !byte.is_ascii_whitespace()) {
        if compact.len() == max_len {
            return Err(RASTER_SIZE_ERROR.into());
        }
        compact.push(byte);
    }
    let padding = compact
        .iter()
        .rev()
        .take(2)
        .take_while(|&&b| b == b'=')
        .count();
    if (compact.len() / 4 * 3).saturating_sub(padding) > RASTER_LIMIT as usize {
        return Err(RASTER_SIZE_ERROR.into());
    }
    let bytes = STANDARD.decode(compact).map_err(|_| "Invalid Base64.")?;
    Ok((bytes, expected))
}

fn validate_raster<'a>(
    bytes: &'a [u8],
    expected: Option<&str>,
) -> Result<(ImageReader<Cursor<&'a [u8]>>, &'static str, &'static str), Failure> {
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let (mime, extension) = raster_type(reader.format())?;
    if expected.is_some_and(|expected| !expected.eq_ignore_ascii_case(mime)) {
        return Err("The data URL MIME type does not match the image bytes.".into());
    }
    Ok((reader, mime, extension))
}

// Validate the exact snapshot before WebView decodes it. An empty response
// keeps the original bytes and color profile for browser-supported formats.
fn comparison_preview(bytes: &[u8]) -> Result<Vec<u8>, Failure> {
    let (reader, mime, _) = validate_raster(bytes, None)?;
    let mut decoder = bounded(reader.into_decoder()?)?;
    if mime != "image/tiff" {
        return Ok(Vec::new());
    }
    let orientation = decoder.orientation()?;
    let mut image = image::DynamicImage::from_decoder(decoder)?;
    image.apply_orientation(orientation);
    let mut png = Cursor::new(Vec::new());
    image.into_rgba8().write_to(&mut png, ImageFormat::Png)?;
    Ok(png.into_inner())
}

#[tauri::command]
pub async fn prepare_comparison(
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected image bytes.".into());
    };
    if bytes.len() as u64 > super::exports::DOCUMENT_LIMIT {
        return Err("Images must be 64 MiB or smaller.".into());
    }
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        comparison_preview(&bytes).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
    .map(tauri::ipc::Response::new)
}

fn raster_preview(bytes: &[u8], expected: Option<&str>) -> Result<Raster, Failure> {
    let (reader, mime, extension) = validate_raster(bytes, expected)?;
    let (art, animated) = decode_art(reader, true)?;
    Ok(Raster {
        mime,
        extension,
        encoded: STANDARD.encode(bytes),
        preview: preview_art(art, animated)?.preview,
    })
}

fn encode_raster_file(path: &Path) -> Result<Raster, Failure> {
    raster_preview(&read_raster_bytes(path)?, None)
}

fn check_raster_file(path: &Path) -> Result<(), Failure> {
    let bytes = read_raster_bytes(path)?;
    let (reader, _, _) = validate_raster(&bytes, None)?;
    decode_art(reader, true)?;
    Ok(())
}

fn decode_raster_data(data: &str) -> Result<Raster, Failure> {
    let (bytes, expected) = raster_bytes(data)?;
    raster_preview(&bytes, expected)
}

fn write_raster(data: &str, path: &Path) -> Result<String, Failure> {
    let (bytes, expected) = raster_bytes(data)?;
    let (reader, _, canonical_extension) = validate_raster(&bytes, expected)?;
    let extension = path.extension().and_then(|extension| extension.to_str());
    if extension.and_then(ImageFormat::from_extension) != reader.format() {
        return Err(format!("Use a .{canonical_extension} filename for this image.").into());
    }
    decode_art(reader, true)?;
    let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("Choose a destination.")?)?;
    file.write_all(&bytes)?;
    Ok(crate::exports::publish(file, path)?)
}

#[tauri::command]
pub async fn validate_raster_file(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        check_raster_file(Path::new(&path)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn encode_raster(path: String) -> Result<Raster, String> {
    tauri::async_runtime::spawn_blocking(move || {
        encode_raster_file(Path::new(&path)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn decode_raster(data: String) -> Result<Raster, String> {
    tauri::async_runtime::spawn_blocking(move || {
        decode_raster_data(&data).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_raster(data: String, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_raster(&data, Path::new(&path)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn inspect_art(path: String) -> Result<Art, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inspect(Path::new(&path)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

type Rgb = [u8; 3];

fn color_distance(a: Rgb, b: Rgb) -> u32 {
    a.into_iter()
        .zip(b)
        .map(|(x, y)| (i32::from(x) - i32::from(y)).pow(2) as u32)
        .sum()
}

fn palette(path: &Path, count: usize) -> Result<Vec<String>, Failure> {
    let (art, _) = read_art(path)?;
    let pixels = art.as_raw();
    let total = (pixels.len() / 4) as u64;
    let samples = total.min(16_384);
    let mut histogram = BTreeMap::<Rgb, u64>::new();
    // Take one original pixel from each stratum. Jitter avoids repeatedly
    // selecting the same phase of a regular pattern in large images.
    let mut random = 0x9e37_79b9_u32;
    for i in 0..samples {
        let start = i * total / samples;
        let end = (i + 1) * total / samples;
        random = random.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let index = ((start + (u64::from(random) * (end - start) >> 32)) * 4) as usize;
        let [r, g, b, alpha] = pixels[index..index + 4].try_into().unwrap();
        if alpha > 0 {
            *histogram.entry([r, g, b]).or_default() += u64::from(alpha);
        }
    }
    // A sparse image can have visible pixels between the sampled locations.
    if histogram.is_empty() && samples < total {
        if let Some(Rgba([r, g, b, alpha])) = art.pixels().find(|pixel| pixel[3] > 0) {
            histogram.insert([*r, *g, *b], u64::from(*alpha));
        }
    }
    let colors: Vec<_> = histogram.into_iter().collect();
    let mut ranked = if colors.len() <= count {
        colors
    } else {
        cluster_colors(&colors, count)
    };
    ranked.sort_unstable_by_key(|&(rgb, weight)| (Reverse(weight), rgb));
    Ok(ranked
        .into_iter()
        .map(|([r, g, b], _)| format!("#{:02X}{:02X}{:02X}", r, g, b))
        .collect())
}

fn cluster_colors(colors: &[(Rgb, u64)], count: usize) -> Vec<(Rgb, u64)> {
    let mut centers = Vec::new();
    let mut distances = vec![u32::MAX; colors.len()];
    for _ in 0..count {
        let (seed, _) = colors
            .iter()
            .zip(&distances)
            .max_by_key(|&(&(_, weight), &distance)| weight * u64::from(distance))
            .unwrap();
        centers.push(seed.0);
        for (&(rgb, _), distance) in colors.iter().zip(&mut distances) {
            *distance = (*distance).min(color_distance(rgb, seed.0));
        }
    }

    let mut assignments = vec![0; colors.len()];
    let mut weights = vec![0; count];
    // Count one final assignment after the twelfth update, so ranking
    // always uses the returned centers even when they haven't converged.
    for iteration in 0..=12 {
        weights.fill(0);
        let mut sums = vec![[0; 3]; count];
        for (&(rgb, weight), assignment) in colors.iter().zip(&mut assignments) {
            let index = (0..count)
                .min_by_key(|&i| color_distance(rgb, centers[i]))
                .unwrap();
            *assignment = index;
            weights[index] += weight;
            for (sum, value) in sums[index].iter_mut().zip(rgb) {
                *sum += u64::from(value) * weight;
            }
        }

        if iteration == 12 {
            break;
        }
        let mut next = centers.clone();
        let mut nearest = vec![u32::MAX; count];
        let means: Vec<Rgb> = sums
            .into_iter()
            .zip(&weights)
            .map(|(sum, &weight)| sum.map(|value| ((value + weight / 2) / weight.max(1)) as u8))
            .collect();
        // Use the nearest real color in each cluster as its swatch. This
        // preserves source colors even when a cluster spans distinct hues.
        for (&(rgb, _), &index) in colors.iter().zip(&assignments) {
            let distance = color_distance(rgb, means[index]);
            if distance < nearest[index] {
                nearest[index] = distance;
                next[index] = rgb;
            }
        }
        if next == centers {
            break;
        }
        centers = next;
    }
    centers
        .into_iter()
        .zip(weights)
        .filter(|&(_, weight)| weight > 0)
        .collect()
}

#[tauri::command]
pub async fn extract_palette(path: String, count: usize) -> Result<Vec<String>, String> {
    if !(2..=10).contains(&count) {
        return Err("Choose between 2 and 10 colors.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        palette(Path::new(&path), count).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn square(art: &RgbaImage, size: u32, crop: bool, background: Option<Rgba<u8>>) -> RgbaImage {
    let (w, h) = art.dimensions();
    let side = w.min(h);
    let filter = imageops::FilterType::Lanczos3;
    let mut scaled = if crop {
        let center = imageops::crop_imm(art, (w - side) / 2, (h - side) / 2, side, side);
        imageops::resize(&*center, size, size, filter)
    } else {
        let scale = |n: u32| ((n as f64 * size as f64 / w.max(h) as f64).round() as u32).max(1);
        imageops::resize(art, scale(w), scale(h), filter)
    };
    unpremultiply(&mut scaled);
    let mut out = RgbaImage::from_pixel(size, size, background.unwrap_or(Rgba([0; 4])));
    imageops::overlay(
        &mut out,
        &scaled,
        ((size - scaled.width()) / 2).into(),
        ((size - scaled.height()) / 2).into(),
    );
    out
}

#[derive(Serialize)]
pub struct Icons {
    paths: Vec<String>,
    html: String,
}

const HTML: &str = r#"<link rel="icon" href="favicon.ico" sizes="16x16 32x32 48x48">
<link rel="icon" type="image/png" sizes="16x16" href="favicon-16.png">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
<link rel="apple-touch-icon" sizes="180x180" href="apple-touch-icon.png">
<link rel="manifest" href="site.webmanifest">"#;

const MANIFEST: &str = r#"{
  "icons": [
    { "src": "icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "icon-512.png", "sizes": "512x512", "type": "image/png" }
  ]
}"#;

fn make_icons(
    path: &Path,
    folder: &Path,
    crop: bool,
    background: Option<Rgba<u8>>,
) -> Result<Icons, Failure> {
    let (mut art, _) = read_art(path)?;
    premultiply(&mut art);
    let mut root = folder.join("icons");
    let mut number = 2u64;
    loop {
        match fs::create_dir(&root) {
            Ok(()) => break,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                root = folder.join(format!("icons ({number})"));
                number += 1;
            }
            Err(e) => return Err(e.into()),
        }
    }
    // Never delete an unexpected file if something else writes into our folder.
    let mut created = Vec::new();
    let mut create = |name: &str| {
        let path = root.join(name);
        let file = fs::File::create_new(&path)?;
        created.push(path);
        Ok::<_, std::io::Error>(file)
    };
    let result = (|| -> Result<(), Failure> {
        let mut frames = Vec::new();
        for (size, name) in [
            (16, "favicon-16.png"),
            (32, "favicon-32.png"),
            (48, ""),
            (180, "apple-touch-icon.png"),
            (192, "icon-192.png"),
            (512, "icon-512.png"),
        ] {
            let icon = square(&art, size, crop, background);
            if size <= 48 {
                frames.push(IcoFrame::as_png(
                    &icon,
                    size,
                    size,
                    image::ExtendedColorType::Rgba8,
                )?);
            }
            if !name.is_empty() {
                icon.write_to(&mut create(name)?, ImageFormat::Png)?;
            }
        }
        IcoEncoder::new(create("favicon.ico")?).encode_images(&frames)?;
        create("site.webmanifest")?.write_all(MANIFEST.as_bytes())?;
        create("icons.html")?.write_all(HTML.as_bytes())?;
        Ok(())
    })();
    if let Err(e) = result {
        for file in created {
            let _ = fs::remove_file(file);
        }
        let _ = fs::remove_dir(root);
        return Err(e);
    }
    let paths = created
        .iter()
        .filter(|file| {
            matches!(
                file.extension().and_then(|v| v.to_str()),
                Some("png" | "ico")
            )
        })
        .map(|file| file.to_string_lossy().into_owned())
        .collect();
    Ok(Icons {
        paths,
        html: HTML.into(),
    })
}

#[tauri::command]
pub async fn export_icons(
    path: String,
    folder: String,
    crop: bool,
    background: Option<String>,
) -> Result<Icons, String> {
    let color = background
        .map(|hex| {
            let rgb = hex
                .strip_prefix('#')
                .filter(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or("Choose a six-digit HEX background.")?;
            let [_, r, g, b] = u32::from_str_radix(rgb, 16)
                .map_err(|e| e.to_string())?
                .to_be_bytes();
            Ok::<_, String>(Rgba([r, g, b, 255]))
        })
        .transpose()?;
    tauri::async_runtime::spawn_blocking(move || {
        make_icons(Path::new(&path), Path::new(&folder), crop, color).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{codecs::gif::GifEncoder, Frame};

    #[test]
    fn comparison_preserves_tiff_pixels_and_checks_raster_headers() {
        let art = RgbaImage::from_pixel(640, 20, Rgba([1, 2, 3, 128]));
        let mut tiff = Cursor::new(Vec::new());
        art.write_to(&mut tiff, ImageFormat::Tiff).unwrap();
        let png = comparison_preview(tiff.get_ref()).unwrap();
        assert_eq!(image::load_from_memory(&png).unwrap().into_rgba8(), art);
        assert!(comparison_preview(&png).unwrap().is_empty());
        assert!(comparison_preview(b"<svg/>").is_err());
        let mut large = Cursor::new(Vec::new());
        RgbaImage::new(16385, 1)
            .write_to(&mut large, ImageFormat::Tiff)
            .unwrap();
        assert!(comparison_preview(large.get_ref())
            .unwrap_err()
            .to_string()
            .contains("16,384"));
    }

    #[test]
    fn oversized_headers_fail_before_decoding_for_every_consumer() {
        let tmp = tempfile::tempdir().unwrap();
        // A narrow GIF over the side limit, then two 8001 x 4000 images
        // over the pixel limit. The payloads only encode tiny images.
        let mut gif = Vec::new();
        GifEncoder::new(&mut gif)
            .encode_frame(Frame::new(RgbaImage::new(1, 1)))
            .unwrap();
        gif[6..8].copy_from_slice(&16385u16.to_le_bytes());
        let png = STANDARD
            .decode(concat!(
                "iVBORw0KGgoAAAANSUhEUgAAH0EAAA+gCAYAAACYqUGG",
                "AAAAFUlEQVR4nGP8z8DwnwEPYGIgAABeGQIGjAfFtQAAAABJRU5ErkJggg=="
            ))
            .unwrap();
        let mut webp = Cursor::new(Vec::new());
        RgbaImage::new(1, 1)
            .write_to(&mut webp, ImageFormat::WebP)
            .unwrap();
        let mut webp = webp.into_inner();
        assert_eq!(&webp[12..16], b"VP8L");
        webp[21..25].copy_from_slice(&(8000u32 | (3999 << 14)).to_le_bytes());
        for (ext, bytes) in [("gif", gif), ("png", png), ("webp", webp)] {
            let path = tmp.path().join(format!("large.{ext}"));
            fs::write(&path, &bytes).unwrap();
            for error in [
                inspect(&path).err(),
                make_icons(&path, tmp.path(), false, None).err(),
                palette(&path, 5).err(),
                encode_raster_file(&path).err(),
                decode_raster_data(&STANDARD.encode(&bytes)).err(),
            ] {
                let message = error.expect("oversized image accepted").to_string();
                assert!(message.contains("32,000,000 pixels"), "{ext}: {message}");
            }
        }
        assert!(!tmp.path().join("icons").exists());
    }

    #[test]
    fn palette_weights_follow_the_last_center_update() {
        // This ramp still moves a cluster boundary on iteration twelve.
        let colors: Vec<_> = (0..126).map(|v| ([v; 3], 1)).collect();
        let clusters = cluster_colors(&colors, 6);
        let weights: Vec<_> = clusters.iter().map(|&(_, weight)| weight).collect();
        assert_eq!(weights, [23, 19, 23, 21, 21, 19]);
    }

    #[test]
    fn raster_round_trip_checks_mime_and_saves_exact_source_bytes() {
        let tmp = tempfile::tempdir().unwrap();
        let source = tmp.path().join("source.png");
        RgbaImage::new(800, 40).save(&source).unwrap();
        let bytes = fs::read(&source).unwrap();
        let encoded = encode_raster_file(&source).unwrap();
        assert_eq!(encoded.mime, "image/png");
        let data = format!("data:image/png;base64,{}", encoded.encoded);
        assert!(decode_raster_data(&data.replace("image/png", "image/jpeg")).is_err());
        assert!(decode_raster_data("data:image/svg+xml;base64,PHN2Zz4=").is_err());
        assert!(decode_raster_data("not+an!image").is_err());
        let decoded = decode_raster_data(&data).unwrap();
        let preview = STANDARD
            .decode(decoded.preview.split_once(',').unwrap().1)
            .unwrap();
        let preview = image::load_from_memory(&preview).unwrap();
        assert_eq!((preview.width(), preview.height()), (512, 26));
        assert_eq!(decoded.encoded, encoded.encoded);
        let target = tmp.path().join("decoded.png");
        fs::write(&target, b"keep").unwrap();
        let actual = write_raster(&data, &target).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"keep");
        assert_eq!(fs::read(actual).unwrap(), bytes);
        assert!(write_raster(&data, &target.with_extension("jpg")).is_err());
    }

    #[test]
    fn raster_rejects_ten_mib_plus_one_before_decoding() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("large.png");
        fs::File::create(&path)
            .unwrap()
            .set_len(RASTER_LIMIT + 1)
            .unwrap();
        assert_eq!(
            encode_raster_file(&path).err().unwrap().to_string(),
            RASTER_SIZE_ERROR
        );
        let data = STANDARD.encode(vec![0; (RASTER_LIMIT + 1) as usize]);
        assert_eq!(
            decode_raster_data(&data).err().unwrap().to_string(),
            RASTER_SIZE_ERROR
        );
    }

    #[test]
    fn raster_rejects_a_corrupt_later_gif_frame() {
        let mut bytes = Vec::new();
        {
            let mut encoder = GifEncoder::new(&mut bytes);
            for color in [Rgba([255, 0, 0, 255]), Rgba([0, 0, 255, 255])] {
                encoder
                    .encode_frame(Frame::new(RgbaImage::from_pixel(8, 4, color)))
                    .unwrap();
            }
        }
        let descriptor = [0x2c, 0, 0, 0, 0, 8, 0, 4, 0];
        let second = bytes
            .windows(descriptor.len())
            .rposition(|part| part == descriptor)
            .unwrap();
        bytes.truncate(second + descriptor.len() + 2);
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("decoded.gif");
        fs::write(&target, &bytes).unwrap();
        assert!(read_art(&target).is_ok());
        assert!(check_raster_file(&target).is_err());
        let data = STANDARD.encode(&bytes);
        assert!(decode_raster_data(&data).is_err());
        assert!(encode_raster_file(&target).is_err());
        assert!(write_raster(&data, &target).is_err());
        assert_eq!(fs::read(&target).unwrap(), bytes);
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 1);
    }

    #[test]
    fn raster_validates_all_webp_and_apng_frames() {
        // Two-frame, 8x4 red/blue animations encoded with FFmpeg.
        let webp = concat!(
            "UklGRoQAAABXRUJQVlA4WAoAAAACAAAABwAAAwAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAAcAAAMAAGQAAAJW",
            "UDhMDwAAAC8HwAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAcAAAMAAGQAAABWUDhMDwAAAC8HwAAABxDR//4HIqL/AQA="
        );
        let apng = concat!(
            "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAYAAACzzX7wAAAACXBIWXMAAAAAAAAAAQCEeRdzAAAACGFjVEwAAAACAAAAA",
            "PONk3AAAAAaZmNUTAAAAAAAAAAIAAAABAAAAAAAAAAAAAEACgAAt7sThgAAABVJREFUeJxj/M/AAES4AQs+SeooAAAGLA",
            "IMWLjgZwAAABpmY1RMAAAAAQAAAAgAAAAEAAAAAAAAAAAAAQAKAAAsyPlSAAAAGWZkQVQAAAACeJxjZGD4/58BD2DBJ0k",
            "dBQAELgIM9OB3fAAAAABJRU5ErkJggg=="
        );
        let tmp = tempfile::tempdir().unwrap();
        for (data, extension, marker, header_size) in
            [(webp, "webp", b"VP8L", 8), (apng, "png", b"fdAT", 8)]
        {
            let mut bytes = STANDARD.decode(data).unwrap();
            let valid = decode_raster_data(data).unwrap();
            let preview = STANDARD
                .decode(valid.preview.split_once(',').unwrap().1)
                .unwrap();
            let preview = image::load_from_memory(&preview).unwrap().into_rgba8();
            assert_eq!(preview.get_pixel(0, 0), &Rgba([255, 0, 0, 255]));
            let second_chunk = bytes
                .windows(marker.len())
                .rposition(|part| part == marker)
                .unwrap();
            bytes[second_chunk + header_size] ^= 0xff;
            let path = tmp.path().join(format!("corrupt.{extension}"));
            fs::write(&path, &bytes).unwrap();
            assert!(read_art(&path).is_ok(), "{extension} first frame");
            assert!(check_raster_file(&path).is_err(), "{extension} handoff");
            let invalid = STANDARD.encode(bytes);
            assert!(decode_raster_data(&invalid).is_err(), "{extension} decode");
            assert!(write_raster(&invalid, &path).is_err(), "{extension} save");
        }
    }

    #[test]
    fn palette_weights_opacity_and_orders_colors_stably() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("palette.png");
        let mut input = RgbaImage::from_pixel(1024, 4, Rgba([0, 255, 0, 0]));
        input.save(&path).unwrap();
        let transparent = palette(&path, 5).unwrap();
        assert!(transparent.is_empty());

        for (x, _, pixel) in input.enumerate_pixels_mut() {
            if x % 2 == 0 {
                *pixel = Rgba([255, 0, 0, 255]);
            }
        }
        input.save(&path).unwrap();
        assert_eq!(palette(&path, 5).unwrap(), ["#FF0000"]);

        let input = RgbaImage::from_fn(1024, 128, |x, _| match x % 4 {
            0 => Rgba([0, 255, 0, 0]),
            1 => Rgba([255, 0, 0, 255]),
            _ => Rgba([0, 0, 255, 64]),
        });
        input.save(&path).unwrap();
        for _ in 0..3 {
            assert_eq!(palette(&path, 5).unwrap(), ["#FF0000", "#0000FF"]);
        }
    }

    #[test]
    fn palette_finds_visible_pixels_between_samples() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("sparse.png");
        let mut input = RgbaImage::new(256, 128);
        // The first stratum samples pixel 0, so the only visible pixel is missed.
        input.put_pixel(1, 0, Rgba([21, 90, 214, 255]));
        input.save(&path).unwrap();
        assert_eq!(palette(&path, 5).unwrap(), ["#155AD6"]);
    }

    #[test]
    fn palette_clusters_shades_into_existing_colors() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("shades.png");
        let input = RgbaImage::from_fn(36, 4, |x, _| match x / 12 {
            0 => Rgba([230 + 10 * (x % 3) as u8, 0, 0, 255]),
            1 => Rgba([0, 0, 230 + 10 * (x % 3) as u8, 255]),
            _ => Rgba([0, 230 + 10 * (x % 3) as u8, 0, 64]),
        });
        input.save(&path).unwrap();
        let expected = ["#0000F0", "#F00000", "#00F000"];
        for _ in 0..3 {
            assert_eq!(palette(&path, 3).unwrap(), expected);
        }
    }

    #[test]
    fn transparent_pixels_do_not_tint_icons_or_preview() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("alpha.png");
        let input = RgbaImage::from_fn(1024, 2, |x, _| {
            if x % 2 == 0 {
                Rgba([0, 255, 0, 0])
            } else {
                Rgba([255, 0, 0, 255])
            }
        });
        input.save(&path).unwrap();
        let info = inspect(&path).unwrap();
        let png = base64::engine::general_purpose::STANDARD
            .decode(info.preview.split_once(',').unwrap().1)
            .unwrap();
        let preview = image::load_from_memory(&png).unwrap().into_rgba8();
        assert_eq!(preview.dimensions(), (512, 1));
        assert_eq!(preview.get_pixel(200, 0)[1], 0);
        let icons = make_icons(&path, tmp.path(), false, None).unwrap();
        let icon = image::open(&icons.paths[0]).unwrap().into_rgba8();
        assert_eq!(icon.get_pixel(8, 7)[1], 0);
        assert!(icon.get_pixel(8, 7)[0] > 250);
    }

    #[test]
    fn first_gif_frame_and_fit_crop() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("test.gif");
        let mut encoder = GifEncoder::new(std::fs::File::create(&path).unwrap());
        let red = Rgba([255, 0, 0, 255]);
        let blue = Rgba([0, 0, 255, 255]);
        for color in [red, blue] {
            encoder
                .encode_frame(Frame::new(RgbaImage::from_pixel(8, 4, color)))
                .unwrap();
        }
        drop(encoder);
        let (art, animated) = read_art(&path).unwrap();
        assert!(animated);
        let fit = square(&art, 16, false, None);
        assert_eq!(fit.get_pixel(8, 8), &red);
        assert_eq!(fit.get_pixel(8, 0)[3], 0);
        assert_eq!(square(&art, 16, false, Some(blue)).get_pixel(8, 0), &blue);
        assert_eq!(square(&art, 16, true, None).get_pixel(8, 0), &red);
    }

    #[test]
    fn export_complete_icon_set() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("logo.png");
        RgbaImage::new(1024, 32).save(&path).unwrap();
        let result = make_icons(&path, tmp.path(), false, None).unwrap();
        let root = Path::new(&result.paths[0]).parent().unwrap();
        let mut sizes = Vec::new();
        for file in &result.paths {
            if file.ends_with(".png") {
                let (w, h) = image::image_dimensions(file).unwrap();
                assert_eq!(w, h);
                sizes.push(w);
            }
        }
        sizes.sort();
        assert_eq!(sizes, [16, 32, 180, 192, 512]);
        let ico = fs::read(root.join("favicon.ico")).unwrap();
        assert_eq!(&ico[..6], &[0, 0, 1, 0, 3, 0]);
        let mut ico_sizes = vec![];
        for entry in ico[6..54].chunks_exact(16) {
            let offset = u32::from_le_bytes(entry[12..].try_into().unwrap()) as usize;
            let frame = image::load_from_memory(&ico[offset..]).unwrap();
            assert_eq!(frame.width(), frame.height());
            ico_sizes.push(frame.width());
        }
        assert_eq!(ico_sizes, [16, 32, 48]);
        assert_eq!(
            result.html,
            fs::read_to_string(root.join("icons.html")).unwrap()
        );
        let manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join("site.webmanifest")).unwrap()).unwrap();
        let mut links: Vec<_> = result
            .html
            .split("href=\"")
            .skip(1)
            .map(|s| s.split('"').next().unwrap())
            .collect();
        links.extend(
            manifest["icons"]
                .as_array()
                .unwrap()
                .iter()
                .map(|icon| icon["src"].as_str().unwrap()),
        );
        assert_eq!(links.len(), 7);
        for name in links {
            assert_eq!(Path::new(name).file_name().unwrap(), name);
            assert!(root.join(name).is_file());
        }
    }
}
