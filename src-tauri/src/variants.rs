use crate::{background, jobs::Job};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, Rgba, RgbaImage};
use std::path::Path;
use tauri::{async_runtime::spawn_blocking, AppHandle};
use tempfile::NamedTempFile;

type Result<T> = std::result::Result<T, String>;

pub(crate) struct Variant {
    pub width: u32,
    pub height: u32,
    pub focus: [f32; 2],
    pub fit: bool,
    pub padding: [u8; 4],
}

#[derive(serde::Serialize)]
pub(crate) struct Layout {
    // Source and destination rectangles, each x, y, width, height. Keep
    // fractional source coordinates to avoid stretching very small crops.
    crop: [f64; 4],
    dest: [u32; 4],
}

impl Variant {
    fn layout(&self, source: [u32; 2]) -> Result<Layout> {
        let [w, h] = [self.width, self.height];
        for [a, b] in [source, [w, h]] {
            if !(1..=8192).contains(&a) || !(1..=8192).contains(&b) || a * b > 16_777_216 {
                return Err(
                    "Use 1 to 8192 pixels per side and at most 16,777,216 pixels total.".into(),
                );
            }
        }
        if !self.focus.iter().all(|v| (0.0..=1.0).contains(v)) {
            return Err("Focus must be between zero and one.".into());
        }
        let [sw, sh] = source.map(f64::from);
        let sx = w as f64 / sw;
        let sy = h as f64 / sh;
        if self.fit {
            let scale = sx.min(sy);
            let dw = ((sw * scale).round() as u32).max(1);
            let dh = ((sh * scale).round() as u32).max(1);
            Ok(Layout {
                crop: [0., 0., sw, sh],
                dest: [(w - dw) / 2, (h - dh) / 2, dw, dh],
            })
        } else {
            let scale = sx.max(sy);
            let cw = w as f64 / scale;
            let ch = h as f64 / scale;
            let [fx, fy] = self.focus.map(f64::from);
            Ok(Layout {
                crop: [(sw - cw) * fx, (sh - ch) * fy, cw, ch],
                dest: [0, 0, w, h],
            })
        }
    }

    // Fit the whole image without a padded canvas. Anchor placement must use
    // the scaled bounds directly, without another fit after pixel rounding.
    pub(crate) fn fit_image(
        src: &RgbaImage,
        width: u32,
        height: u32,
        job: &Job,
    ) -> Result<RgbaImage> {
        let mut variant = Variant {
            width,
            height,
            focus: [0.5; 2],
            fit: true,
            padding: [0; 4],
        };
        let mut layout = variant.layout(src.dimensions().into())?;
        let [_, _, w, h] = layout.dest;
        variant.width = w;
        variant.height = h;
        layout.dest = [0, 0, w, h];
        variant.resample(src, layout, job)
    }

    pub(crate) fn render(&self, src: &RgbaImage, job: &Job) -> Result<RgbaImage> {
        self.resample(src, self.layout(src.dimensions().into())?, job)
    }

    fn resample(&self, src: &RgbaImage, layout: Layout, job: &Job) -> Result<RgbaImage> {
        let Layout {
            crop: [x, y, cw, ch],
            dest: [left, top, w, h],
        } = layout;
        let xs = samples(x, cw, w, src.width());
        let ys = samples(y, ch, h, src.height());
        let mut out = RgbaImage::from_pixel(self.width, self.height, Rgba(self.padding));
        for (row, rows) in ys.iter().enumerate() {
            if row % 32 == 0 {
                job.check()?;
                job.progress(0.2 + 0.6 * row as f64 / h as f64);
            }
            for (col, columns) in xs.iter().enumerate() {
                // Interpolate premultiplied samples so hidden RGB cannot bleed
                // into a translucent edge, then store straight alpha for PNG.
                let mut rgb = [0f64; 3];
                let mut alpha = 0.;
                for &(j, wy) in rows {
                    for &(i, wx) in columns {
                        let p = src[(i, j)];
                        let weight = wx * wy * p[3] as f64;
                        alpha += weight;
                        for k in 0..3 {
                            rgb[k] += p[k] as f64 * weight;
                        }
                    }
                }
                let [r, g, b] = rgb.map(|v| {
                    if alpha > 0. {
                        (v / alpha).round() as u8
                    } else {
                        0
                    }
                });
                out[(left + col as u32, top + row as u32)] = Rgba([r, g, b, alpha.round() as u8]);
            }
        }
        Ok(out)
    }

    pub(crate) fn export(
        &self,
        path: &Path,
        source_hash: Option<&str>,
        target: &Path,
        job: &Job,
    ) -> Result<String> {
        job.check()?;
        if ImageFormat::from_path(target).ok() != Some(ImageFormat::Png) {
            return Err("Choose a PNG destination.".into());
        }
        job.check_sources()?;
        let source = background::read(path)?;
        if source_hash.is_some_and(|expected| expected != STANDARD.encode(source.hash)) {
            return Err("The photo changed. Open it again before exporting.".into());
        }
        job.check()?;
        let output = self.render(&source.pixels, job)?;
        job.check()?;
        job.progress(0.8);
        let mut file = NamedTempFile::new_in(target.parent().ok_or("Choose a destination.")?)
            .map_err(|e| e.to_string())?;
        output
            .write_to(file.as_file_mut(), ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        job.check()?;
        let saved = job.publish(file, target)?;
        job.progress(1.);
        Ok(saved)
    }
}

// Normalized triangle filter, widened for minification. Precompute each
// axis independently, without allocating an upscaled intermediate image.
fn samples(start: f64, length: f64, count: u32, limit: u32) -> Vec<Vec<(u32, f64)>> {
    let step = length / count as f64;
    let radius = step.max(1.);
    // Clip filter support to the pixels intersecting the requested crop.
    // Ignore roundoff where an exact pixel boundary went through division.
    let low = (start + 1e-9).floor() as u32;
    let high = ((start + length - 1e-9).ceil() as u32).min(limit) - 1;
    (0..count)
        .map(|i| {
            let center = start + (i as f64 + 0.5) * step - 0.5;
            let first = ((center - radius).ceil() as u32).max(low);
            let last = ((center + radius).floor() as u32).min(high);
            let mut weights = Vec::new();
            let mut total = 0.;
            for j in first..=last {
                let weight = 1. - (center - j as f64).abs() / radius;
                if weight > 0. {
                    total += weight;
                    weights.push((j, weight));
                }
            }
            for (_, weight) in &mut weights {
                *weight /= total;
            }
            weights
        })
        .collect()
}

#[tauri::command]
pub(crate) fn variant_layout(
    source: [u32; 2],
    width: u32,
    height: u32,
    focus: [f32; 2],
    fit: bool,
) -> Result<Layout> {
    Variant {
        width,
        height,
        focus,
        fit,
        padding: [0; 4],
    }
    .layout(source)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn render_variant(
    app: AppHandle,
    path: String,
    width: u32,
    height: u32,
    focus: [f32; 2],
    fit: bool,
    padding: [u8; 4],
    target: String,
    job: String,
    source_hash: Option<String>,
) -> Result<String> {
    let task = Job::start(&app, job)?;
    let variant = Variant {
        width,
        height,
        focus,
        fit,
        padding,
    };
    spawn_blocking(move || {
        variant.export(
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
    use image::imageops;
    use image::{codecs::png::PngEncoder, ImageEncoder};

    fn settings(width: u32, height: u32) -> Variant {
        Variant {
            width,
            height,
            focus: [0.5, 0.5],
            fit: false,
            padding: [1, 2, 3, 255],
        }
    }

    #[test]
    fn tiny_source_covers_portrait_and_follows_extreme_focus() {
        let src = RgbaImage::from_fn(8, 1, |x, _| Rgba([x as u8 * 30, 0, 0, 255]));
        let task = Job::test("variants-focus");
        let portrait = settings(1080, 1350).render(&src, &task).unwrap();
        assert_eq!(portrait.dimensions(), (1080, 1350));
        for (focus, expected) in [(0., 0), (1., 210)] {
            let variant = Variant {
                focus: [focus, focus],
                ..settings(1, 1)
            };
            let result = variant.render(&src, &task).unwrap();
            assert_eq!(result[(0, 0)][0], expected);
            let rotated = imageops::rotate90(&src);
            assert_eq!(
                variant.render(&rotated, &task).unwrap()[(0, 0)][0],
                expected
            );
        }
    }

    #[test]
    fn fit_applies_orientation_and_padding_before_safe_publication() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source.png");
        let mut input = Vec::new();
        let mut encoder = PngEncoder::new(&mut input);
        encoder
            .set_exif_metadata(
                b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0".to_vec(),
            )
            .unwrap();
        encoder
            .write_image(
                &[255, 0, 0, 0, 255, 0],
                2,
                1,
                image::ExtendedColorType::Rgb8,
            )
            .unwrap();
        std::fs::write(&path, &input).unwrap();
        let variant = Variant {
            fit: true,
            ..settings(4, 4)
        };
        let task = Job::test("variants-export");
        let result = variant.export(&path, None, &path, &task).unwrap();
        assert!(result.ends_with("source (2).png"));
        let output = image::open(result).unwrap().into_rgba8();
        assert_eq!(output.dimensions(), (4, 4));
        assert_eq!(output[(0, 1)].0, variant.padding);
        assert_eq!(output[(1, 0)].0, [255, 0, 0, 255]);
        assert_eq!(output[(2, 3)].0, [0, 255, 0, 255]);
        assert_eq!(output[(3, 2)].0, variant.padding);
        assert_eq!(std::fs::read(&path).unwrap(), input);
        assert!(variant
            .export(&path, Some("old-hash"), &path, &task)
            .is_err());
        crate::jobs::cancel_job("variants-export".into()).unwrap();
        assert!(variant.export(&path, None, &path, &task).is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn minification_keeps_cropped_pixels_out_and_preserves_alpha() {
        let task = Job::test("variants-shrink");
        let variant = Variant {
            focus: [0., 0.],
            ..settings(1, 1)
        };
        let source = RgbaImage::from_fn(8, 4, |x, _| {
            if x < 4 {
                Rgba([255, 0, 0, 255])
            } else {
                Rgba([0, 0, 255, 255])
            }
        });
        assert_eq!(
            variant.render(&source, &task).unwrap()[(0, 0)].0,
            [255, 0, 0, 255]
        );
        let alpha = RgbaImage::from_fn(2, 2, |x, _| {
            if x == 0 {
                Rgba([255, 0, 0, 0])
            } else {
                Rgba([0, 0, 255, 255])
            }
        });
        assert_eq!(
            variant.render(&alpha, &task).unwrap()[(0, 0)].0,
            [0, 0, 255, 128]
        );
        let solid = Rgba([33, 61, 195, 255]);
        let large = RgbaImage::from_pixel(1024, 1024, solid);
        assert_eq!(variant.render(&large, &task).unwrap()[(0, 0)], solid);
    }

    #[test]
    fn rejects_unsafe_dimensions_and_invalid_focus() {
        for (w, h) in [
            (0, 1),
            (1, 0),
            (8193, 1),
            (8192, 8192),
            (u32::MAX, u32::MAX),
        ] {
            assert!(settings(w, h).layout([2, 3]).is_err());
        }
        for value in [-0.1, 1.1, f32::NAN] {
            assert!(Variant {
                focus: [value, 0.],
                ..settings(3, 4)
            }
            .layout([2, 3])
            .is_err());
        }
    }
}
