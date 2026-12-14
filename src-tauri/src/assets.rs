use base64::Engine;
use image::{
    codecs::{
        gif::GifDecoder,
        ico::{IcoEncoder, IcoFrame},
        png::PngDecoder,
        webp::WebPDecoder,
    },
    imageops, AnimationDecoder, ImageFormat, ImageReader, Rgba, RgbaImage,
};
use serde::Serialize;
use std::{
    fs,
    io::{BufReader, Cursor, Write},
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

fn read_art(path: &Path) -> Result<(RgbaImage, bool), Failure> {
    let reader = ImageReader::new(BufReader::new(fs::File::open(path)?)).with_guessed_format()?;
    match reader.format() {
        Some(ImageFormat::Gif) => {
            let mut frames = GifDecoder::new(reader.into_inner())?.into_frames();
            let art = frames.next().ok_or("No GIF frames.")??.into_buffer();
            Ok((art, frames.next().is_some()))
        }
        Some(ImageFormat::WebP) => {
            let decoder = WebPDecoder::new(reader.into_inner())?;
            if decoder.has_animation() {
                return Ok((first(decoder.into_frames())?, true));
            }
            Ok((
                image::DynamicImage::from_decoder(decoder)?.into_rgba8(),
                false,
            ))
        }
        Some(ImageFormat::Png) => {
            let decoder = PngDecoder::new(reader.into_inner())?;
            if decoder.is_apng()? {
                return Ok((first(decoder.apng()?.into_frames())?, true));
            }
            Ok((
                image::DynamicImage::from_decoder(decoder)?.into_rgba8(),
                false,
            ))
        }
        Some(ImageFormat::Bmp | ImageFormat::Tiff | ImageFormat::Jpeg) => {
            Ok((reader.decode()?.into_rgba8(), false))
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
    let (mut art, animated) = read_art(path)?;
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
    let data = base64::engine::general_purpose::STANDARD.encode(png.into_inner());
    Ok(Art {
        width,
        height,
        preview: format!("data:image/png;base64,{data}"),
        animated,
    })
}

#[tauri::command]
pub async fn inspect_art(path: String) -> Result<Art, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inspect(Path::new(&path)).map_err(|e| e.to_string())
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
