use serde::Serialize;
use std::path::Path;

#[cfg(any(windows, test))]
use base64::{engine::general_purpose::STANDARD, Engine};

#[tauri::command]
pub async fn sample_pixel(path: String, x: u32, y: u32) -> Result<[u8; 3], String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Use the same bounded first-frame decoder as inspect_art, before thumbnailing.
        let (image, _) = crate::assets::read_art(Path::new(&path)).map_err(|e| e.to_string())?;
        let pixel = image
            .get_pixel_checked(x, y)
            .ok_or("Pixel outside the image.")?;
        Ok([pixel[0], pixel[1], pixel[2]])
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct Display {
    monitors: Vec<Screen>,
}

#[derive(Serialize)]
struct Screen {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
    png: String,
}

#[cfg(any(windows, test))]
fn while_hidden<T>(
    hide: impl FnOnce() -> Result<(), String>,
    show: impl Fn() -> Result<(), String>,
    acquire: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    struct Restore<F: Fn() -> Result<(), String>>(Option<F>);
    impl<F: Fn() -> Result<(), String>> Drop for Restore<F> {
        fn drop(&mut self) {
            if let Some(show) = &self.0 {
                let _ = show();
            }
        }
    }
    let mut restore = Restore(Some(&show));
    hide()?;
    let result = acquire();
    show()?;
    restore.0 = None;
    result
}

#[cfg(windows)]
mod desktop {
    use super::*;
    use image::{
        codecs::png::{CompressionType, FilterType, PngEncoder},
        ExtendedColorType, ImageEncoder,
    };
    use std::{mem::size_of, ptr::null_mut};
    use windows_sys::Win32::{
        Graphics::{Dwm::DwmFlush, Gdi::*},
        UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE},
    };

    fn grab(screen: &Screen) -> Result<Vec<u8>, String> {
        let (width, height) = (screen.width as i32, screen.height as i32);
        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height, // top-down, one four-byte BGRX value per physical pixel
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        };
        let mut bits = null_mut();
        // All GDI handles are thread-local to this call. Read the DIB only after
        // a successful copy and flush, and deselect it before releasing it.
        unsafe {
            let source = GetDC(null_mut());
            if source.is_null() {
                return Err("Desktop access denied.".into());
            }
            let target = CreateCompatibleDC(source);
            let bitmap = CreateDIBSection(source, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            let mut result = Err(
                "Windows could not capture this display. Check screen capture permissions.".into(),
            );
            if !target.is_null() && !bitmap.is_null() && !bits.is_null() {
                let previous = SelectObject(target, bitmap);
                if !previous.is_null() {
                    if BitBlt(
                        target,
                        0,
                        0,
                        width,
                        height,
                        source,
                        screen.x,
                        screen.y,
                        SRCCOPY | CAPTUREBLT,
                    ) != 0
                        && GdiFlush() != 0
                    {
                        let len = width as usize * height as usize * 4;
                        result = Ok(std::slice::from_raw_parts(bits.cast::<u8>(), len).to_vec());
                    }
                    SelectObject(target, previous);
                }
            }
            if !bitmap.is_null() {
                DeleteObject(bitmap);
            }
            if !target.is_null() {
                DeleteDC(target);
            }
            ReleaseDC(null_mut(), source);
            result
        }
    }

    pub fn capture(window: tauri::WebviewWindow) -> Result<Display, String> {
        let mut monitors = Vec::new();
        let mut remaining = 48_000_000u64;
        for monitor in window.available_monitors().map_err(|e| e.to_string())? {
            let (width, height) = (monitor.size().width, monitor.size().height);
            let area = u64::from(width) * u64::from(height);
            if area == 0 || area > remaining || width.max(height) > 16_384 {
                return Err("This desktop exceeds the capture size limit.".into());
            }
            remaining -= area;
            monitors.push(Screen {
                x: monitor.position().x,
                y: monitor.position().y,
                width,
                height,
                scale: monitor.scale_factor(),
                png: String::new(),
            });
        }
        if monitors.is_empty() {
            return Err("No connected displays.".into());
        }

        let frames = while_hidden(
            || window.hide().map_err(|e| e.to_string()),
            || {
                window
                    .show()
                    .and_then(|_| window.set_focus())
                    .map_err(|e| e.to_string())
            },
            || {
                // A synchronous visibility query waits for Tauri's queued hide.
                if window.is_visible().map_err(|e| e.to_string())? || unsafe { DwmFlush() } < 0 {
                    return Err("Could not hide CipherLoom for capture.".into());
                }
                let mut frames = Vec::new();
                for monitor in &monitors {
                    frames.push(grab(monitor)?);
                    if unsafe { GetAsyncKeyState(VK_ESCAPE.into()) } < 0 {
                        return Ok(None);
                    }
                }
                Ok(Some(frames))
            },
        )?;
        let Some(frames) = frames else {
            return Ok(Display { monitors: vec![] });
        };
        // The window is visible again during the more expensive encoding.
        for (monitor, mut pixels) in monitors.iter_mut().zip(frames) {
            for pixel in pixels.chunks_exact_mut(4) {
                pixel.swap(0, 2);
                pixel[3] = 255;
            }
            let mut png = Vec::new();
            PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Sub)
                .write_image(
                    &pixels,
                    monitor.width,
                    monitor.height,
                    ExtendedColorType::Rgba8,
                )
                .map_err(|e| e.to_string())?;
            monitor.png = format!("data:image/png;base64,{}", STANDARD.encode(png));
        }
        Ok(Display { monitors })
    }
}

#[tauri::command]
pub async fn capture_display(window: tauri::WebviewWindow) -> Result<Display, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || desktop::capture(window))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("Desktop capture is only available on Windows.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn samples_original_pixel_even_when_its_preview_is_downscaled() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.png");
        let mut image = image::RgbImage::new(2048, 32);
        image.put_pixel(1025, 16, image::Rgb([255, 0, 0]));
        image.save(&path).unwrap();
        let path = path.to_string_lossy().to_string();
        let preview =
            tauri::async_runtime::block_on(crate::assets::inspect_art(path.clone())).unwrap();
        let json = serde_json::to_value(preview).unwrap();
        let url = json["preview"].as_str().unwrap();
        let bytes = STANDARD.decode(url.split_once(',').unwrap().1).unwrap();
        let preview = image::load_from_memory(&bytes).unwrap().to_rgb8();
        assert_eq!(preview.width(), 512);
        assert_ne!(preview.get_pixel(256, 4).0, [255, 0, 0]);
        assert_eq!(
            tauri::async_runtime::block_on(sample_pixel(path.clone(), 1025, 16)).unwrap(),
            [255, 0, 0]
        );
        assert!(tauri::async_runtime::block_on(sample_pixel(path, 2048, 16)).is_err());
    }

    #[test]
    fn restores_visibility_on_escape_denial_and_success() {
        for result in [Err("Escape".to_string()), Err("denied".to_string()), Ok(())] {
            let shown = Cell::new(true);
            let actual = while_hidden(
                || {
                    shown.set(false);
                    Ok(())
                },
                || {
                    shown.set(true);
                    Ok(())
                },
                || {
                    assert!(!shown.get());
                    result.clone()
                },
            );
            assert!(shown.get());
            assert_eq!(actual, result);
        }
    }
}
