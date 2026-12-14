#[cfg(any(windows, test))]
fn clipboard_formats(bytes: Vec<u8>) -> Result<(Vec<u8>, Vec<u8>), String> {
    use image::{
        codecs::png::{CompressionType, FilterType, PngDecoder, PngEncoder},
        ImageDecoder, ImageEncoder,
    };
    let decoder = PngDecoder::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
    let (w, h) = decoder.dimensions();
    if w.max(h) > 16_384 || u64::from(w) * u64::from(h) > 32_000_000 {
        return Err("Screenshot exceeds clipboard size limits.".into());
    }
    let mut image = image::DynamicImage::from_decoder(decoder)
        .map_err(|e| e.to_string())?
        .into_rgba8();
    for p in image.pixels_mut() {
        if p[3] == 0 {
            p.0 = [0; 4];
        }
    }
    // Re-encode just the flattened pixels, never forwarding ancillary chunks.
    let mut png = Vec::new();
    PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Sub)
        .write_image(&image, w, h, image::ExtendedColorType::Rgba8)
        .map_err(|e| e.to_string())?;

    // BITMAPV5HEADER for apps that don't accept registered PNG. Negative
    // height gives a top-down DIB, with explicit BGRA masks and sRGB.
    let mut dib = Vec::with_capacity(124 + image.len());
    for field in [
        124,
        w,
        (-(h as i32)) as u32,
        (32 << 16) | 1,
        3,
        w * h * 4,
        0,
        0,
        0,
        0,
        0x00ff0000,
        0x0000ff00,
        0x000000ff,
        0xff000000,
        0x73524742,
    ] {
        dib.extend(field.to_le_bytes());
    }
    dib.resize(124, 0);
    dib[108] = 4; // LCS_GM_IMAGES
    for p in image.pixels() {
        dib.extend([p[2], p[1], p[0], p[3]]);
    }
    Ok((png, dib))
}

#[cfg(windows)]
mod desktop {
    use windows_sys::Win32::{
        Foundation::{GlobalFree, HGLOBAL, HWND},
        System::{DataExchange::*, Memory::*, Ole::CF_DIBV5},
    };

    struct Block(HGLOBAL);
    impl Drop for Block {
        fn drop(&mut self) {
            unsafe {
                GlobalFree(self.0);
            }
        }
    }

    impl Block {
        fn new(data: &[u8]) -> Result<Self, String> {
            // Initialize even the allocation padding. The OS owns memory only
            // after a successful SetClipboardData call.
            unsafe {
                let handle = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, data.len());
                if handle.is_null() {
                    return Err("Could not allocate clipboard memory.".into());
                }
                let block = Self(handle);
                let dest = GlobalLock(handle);
                if dest.is_null() {
                    return Err("Could not lock clipboard memory.".into());
                }
                std::ptr::copy_nonoverlapping(data.as_ptr(), dest.cast(), data.len());
                GlobalUnlock(handle);
                Ok(block)
            }
        }
        fn put(self, format: u32) -> Result<(), String> {
            if unsafe { SetClipboardData(format, self.0) }.is_null() {
                return Err("Could not copy the image. Try Save PNG.".into());
            }
            std::mem::forget(self);
            Ok(())
        }
    }

    pub(super) fn write(owner: HWND, bytes: Vec<u8>) -> Result<(), String> {
        let (png, dib) = super::clipboard_formats(bytes)?;
        let png_block = Block::new(&png)?;
        let dib_block = Block::new(&dib)?;
        // Never hold the clipboard open during decoding or allocation.
        unsafe {
            let format = RegisterClipboardFormatW(windows_sys::w!("PNG"));
            if format == 0 || OpenClipboard(owner) == 0 {
                return Err("Clipboard unavailable. Try again or save a PNG.".into());
            }
            let result = if EmptyClipboard() == 0 {
                Err("Could not update the clipboard.".into())
            } else {
                png_block
                    .put(format)
                    .and_then(|()| dib_block.put(CF_DIBV5.into()))
            };
            CloseClipboard();
            result
        }
    }
}

// Use binary IPC as in publish_document. Serializing a full-screen PNG as
// an array of JSON numbers would multiply peak memory use.
#[tauri::command]
pub async fn copy_png(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
            return Err("Expected a PNG image.".into());
        };
        if bytes.len() as u64 > crate::exports::DOCUMENT_LIMIT {
            return Err("Choose a PNG up to 64 MiB.".into());
        }
        let bytes = bytes.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let hwnd = window.hwnd().map_err(|e| e.to_string())?;
            desktop::write(hwnd.0, bytes)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, request);
        Err("Image copy is available on Windows. Use Save PNG instead.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn both_clipboard_formats_only_contain_flattened_pixels() {
        let image =
            image::RgbaImage::from_raw(3, 1, vec![0, 0, 0, 255, 31, 59, 127, 0, 1, 2, 3, 255])
                .unwrap();
        let mut input = Cursor::new(Vec::new());
        image.write_to(&mut input, image::ImageFormat::Png).unwrap();
        let mut bytes = input.into_inner();
        bytes.extend(b"private original");
        let (png, dib) = clipboard_formats(bytes).unwrap();
        assert!(png.ends_with(b"IEND\xaeB`\x82"));
        let pixels = image::load_from_memory(&png).unwrap().into_rgba8();
        assert_eq!(pixels.into_raw(), [0, 0, 0, 255, 0, 0, 0, 0, 1, 2, 3, 255]);
        assert_eq!(&dib[124..], &[0, 0, 0, 255, 0, 0, 0, 0, 3, 2, 1, 255]);
    }

    #[test]
    fn refuses_other_formats_or_broken_png_before_touching_clipboard() {
        assert!(clipboard_formats(b"GIF89a".to_vec()).is_err());
        assert!(clipboard_formats(b"\x89PNG\r\n\x1a\n".to_vec()).is_err());
    }
}
