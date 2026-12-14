use crate::exports::{publish, read_bytes, DOCUMENT_LIMIT};
use image::{metadata::Orientation, DynamicImage, ImageFormat, ImageReader};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    io::{Cursor, Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;

const INVALID: &str = "Malformed or unsupported image metadata. No copy was saved.";
const VERIFY: &str = "Could not verify metadata and visual orientation. No copy was saved.";
type Result<T> = std::result::Result<T, String>;

#[derive(Default, Serialize)]
pub struct MetadataReport {
    groups: BTreeMap<&'static str, Vec<String>>,
    orientation: u8,
    extension: Option<&'static str>,
}

#[derive(Serialize)]
pub struct CleanReport {
    path: String,
    retained: Vec<String>,
    removed: Vec<String>,
}

#[tauri::command]
pub async fn inspect_metadata(app: tauri::AppHandle, path: String) -> Result<MetadataReport> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(&path);
        match ImageFormat::from_path(p) {
            Ok(_) => inspect_image(&read_bytes(p, DOCUMENT_LIMIT)?),
            _ => inspect_media(&crate::find_ffmpeg(&app)?, p),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn clean_photo(
    path: String,
    target: String,
    allow_reencode: bool,
) -> Result<CleanReport> {
    tauri::async_runtime::spawn_blocking(move || {
        clean(Path::new(&path), Path::new(&target), allow_reencode)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn inspect_media(exe: &Path, path: &Path) -> Result<MetadataReport> {
    if !path.is_file() {
        return Err("Choose a local audio or video file.".into());
    }
    // Avoid playlist demuxers which could fetch additional files.
    let output = crate::media::ffmpeg_command(exe)
        .args([
            "-format_whitelist",
            "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,flv,asf,mp3,wav,aac,flac,ogg",
            "-i",
        ])
        .arg(path)
        .output()
        .map_err(|e| e.to_string())?;
    // With no output destination FFmpeg exits nonzero even on a successful probe.
    let mut report = MetadataReport::default();
    let mut group = "Container";
    for line in String::from_utf8_lossy(&output.stderr)
        .lines()
        .map(str::trim)
        .skip_while(|s| !s.starts_with("Input #0,"))
        .take_while(|s| !s.starts_with("At least one output"))
    {
        if line.starts_with("Stream #0:") {
            group = "Streams";
        }
        if !line.is_empty() {
            report.push(group, line.to_string())?;
        }
    }
    if !report.groups.contains_key("Streams") {
        return Err("No readable local media streams.".into());
    }
    Ok(report)
}

impl MetadataReport {
    fn push(&mut self, group: &'static str, mut value: String) -> Result<()> {
        let fields = self.groups.entry(group).or_default();
        if fields.len() >= 1024 {
            return Err("Too many metadata fields.".into());
        }
        if let Some((i, _)) = value.char_indices().nth(512) {
            value.truncate(i);
            value.push('…');
        }
        fields.push(value);
        Ok(())
    }
}

#[derive(Default)]
struct Scan {
    report: MetadataReport,
    removed: Vec<String>,
    retained: Vec<String>,
    bytes: Vec<u8>,
    seen_exif: bool,
}

impl Scan {
    fn remove(&mut self, group: &'static str, name: &str, value: &str) -> Result<()> {
        self.report.push(group, format!("{name} {value}"))?;
        self.removed.push(name.to_owned());
        Ok(())
    }

    // Never copy source EXIF bytes. A non-default orientation gets a new,
    // single-entry TIFF directory with no pointers, slack or thumbnail.
    fn exif(&mut self, data: &[u8], standalone_tiff: bool) -> Result<Vec<u8>> {
        if self.seen_exif || (!standalone_tiff && data.len() > 1024 * 1024) {
            return Err(INVALID.into());
        }
        self.seen_exif = true;
        let tags = exif::Reader::new()
            .read_raw(data.to_vec())
            .map_err(|_| INVALID)?;
        let mut orientation = None;
        for field in tags.fields() {
            use exif::{In, Tag, Value};
            if !standalone_tiff
                && (field.tag.description().is_none() || matches!(field.value, Value::Unknown(..)))
            {
                return Err(INVALID.into());
            }
            if field.tag == Tag::Orientation && field.ifd_num == In::PRIMARY {
                let Value::Short(values) = &field.value else {
                    return Err(INVALID.into());
                };
                if orientation.is_some() || values.len() != 1 || !(1..=8).contains(&values[0]) {
                    return Err(INVALID.into());
                }
                orientation = Some(values[0] as u8);
                self.report.orientation = values[0] as u8;
                self.report
                    .push("EXIF", format!("Orientation {}", values[0]))?;
                continue;
            }
            let group = if field.tag.context() == exif::Context::Gps {
                "GPS"
            } else {
                "EXIF"
            };
            let prefix = if field.ifd_num != In::PRIMARY {
                "Embedded thumbnail · "
            } else {
                ""
            };
            let value = match &field.value {
                Value::Undefined(b, _) | Value::Byte(b) if b.len() > 128 => {
                    format!("{} bytes", b.len())
                }
                _ => field.display_value().with_unit(&tags).to_string(),
            };
            self.remove(group, &format!("{prefix}{}", field.tag), &value)?;
        }
        let mut out = Vec::new();
        if self.report.orientation > 1 {
            out.extend(b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0");
            out.extend([self.report.orientation, 0, 0, 0, 0, 0, 0, 0]);
            self.retained
                .push(format!("Orientation {}", self.report.orientation));
        } else if orientation.is_some() {
            self.removed.push("Orientation 1".into());
        }
        if out != data {
            self.removed.push("Original EXIF block".into());
        }
        Ok(out)
    }

    fn jpeg(&mut self, mut rest: &[u8]) -> Result<()> {
        self.bytes.extend(take(&mut rest, 2)?);
        while !rest.is_empty() {
            if take(&mut rest, 1)? != [255] {
                return Err(INVALID.into());
            }
            while rest.starts_with(&[255]) {
                rest = &rest[1..];
            }
            let tag = take(&mut rest, 1)?[0];
            if tag == 217 && rest.is_empty() {
                self.bytes.extend([255, 217]);
                return Ok(());
            }
            let size = u16::from_be_bytes(array(&mut rest)?) as usize;
            let data = take(&mut rest, size.checked_sub(2).ok_or(INVALID)?)?;
            match tag {
                0xe0 if data.starts_with(b"JFIF\0") && data.len() >= 14 => {
                    if data[7] > 2
                        || (data[12] == 0) != (data[13] == 0)
                        || data.len() != 14 + 3 * data[12] as usize * data[13] as usize
                    {
                        return Err(INVALID.into());
                    }
                    if data.len() > 14 {
                        self.remove("Image", "JFIF thumbnail", "")?;
                    }
                    // Rebuild a neutral JFIF header, discarding density and any thumbnail.
                    let header = b"JFIF\0\x01\x02\0\0\x01\0\x01\0\0";
                    if data != header {
                        self.remove("Image", "JFIF density and version", "")?;
                    }
                    self.bytes.extend([255, tag, 0, 16]);
                    self.bytes.extend(header);
                }
                0xe0 if data.starts_with(b"JFXX\0") => {
                    match &data[5..] {
                        [0x10, jpeg @ ..]
                            if jpeg.starts_with(&[255, 216]) && jpeg.ends_with(&[255, 217]) =>
                        {
                            decode(jpeg)?;
                        }
                        [code @ (0x11 | 0x13), w, h, pixels @ ..] if *w > 0 && *h > 0 => {
                            let count = usize::from(*w) * usize::from(*h);
                            let expected = if *code == 0x11 {
                                768 + count
                            } else {
                                3 * count
                            };
                            if pixels.len() != expected {
                                return Err(INVALID.into());
                            }
                        }
                        _ => return Err(INVALID.into()),
                    }
                    self.remove("Image", "JFXX thumbnail", "")?
                }
                0xe1 if data.starts_with(b"Exif\0\0") => {
                    let tiff = self.exif(&data[6..], false)?;
                    if !tiff.is_empty() {
                        self.bytes.extend([255, tag, 0, 34]);
                        self.bytes.extend(b"Exif\0\0");
                        self.bytes.extend(tiff);
                    }
                }
                0xe1 if data.starts_with(b"http://ns.adobe.com/xap/1.0/\0")
                    || data.starts_with(b"http://ns.adobe.com/xmp/extension/\0") =>
                {
                    let mut packet = data;
                    let namespace = nul(&mut packet)?;
                    if namespace.ends_with(b"extension/") {
                        let id = take(&mut packet, 32)?;
                        let total = u32::from_be_bytes(array(&mut packet)?);
                        let offset = u32::from_be_bytes(array(&mut packet)?);
                        if !id.iter().all(u8::is_ascii_hexdigit)
                            || total.saturating_sub(offset) < packet.len() as u32
                        {
                            return Err(INVALID.into());
                        }
                    }
                    if packet.is_empty() {
                        return Err(INVALID.into());
                    }
                    self.remove("Image", "XMP", &String::from_utf8_lossy(data))?
                }
                0xe2 if data.starts_with(b"ICC_PROFILE\0") => {
                    if data.len() <= 14 || data[12] == 0 || data[12] > data[13] {
                        return Err(INVALID.into());
                    }
                    self.remove("Image", "ICC profile", "")?
                }
                0xed if data.starts_with(b"Photoshop 3.0\0") => {
                    let mut resources = &data[14..];
                    if resources.is_empty() {
                        return Err(INVALID.into());
                    }
                    while !resources.is_empty() {
                        if take(&mut resources, 4)? != b"8BIM" {
                            return Err(INVALID.into());
                        }
                        take(&mut resources, 2)?;
                        let name = usize::from(take(&mut resources, 1)?[0]);
                        take(&mut resources, name | 1)?;
                        let n = u32::from_be_bytes(array(&mut resources)?) as usize;
                        take(&mut resources, n)?;
                        if n % 2 == 1 {
                            take(&mut resources, 1)?;
                        }
                    }
                    self.remove("Image", "IPTC / Photoshop resources", "")?
                }
                0xfe => self.remove("Image", "Comment", &String::from_utf8_lossy(data))?,
                0xc0..=0xc2 | 0xc4 | 0xda | 0xdb | 0xdd => {
                    self.bytes.extend([255, tag]);
                    self.bytes.extend((size as u16).to_be_bytes());
                    self.bytes.extend(data);
                    // Scan entropy-coded bytes only until the next real marker.
                    // Comments and APP segments may occur between progressive scans.
                    if tag == 0xda {
                        let end = rest
                            .windows(2)
                            .position(|p| p[0] == 255 && !matches!(p[1], 0 | 255 | 0xd0..=0xd7))
                            .ok_or(INVALID)?;
                        self.bytes.extend(take(&mut rest, end)?);
                    }
                }
                _ => {
                    return Err(format!(
                        "Unrecognized JPEG marker {tag:02X}. No copy was saved."
                    ))
                }
            }
        }
        Err(INVALID.into())
    }

    fn png(&mut self, mut rest: &[u8]) -> Result<()> {
        self.bytes.extend(take(&mut rest, 8)?);
        let mut singleton = std::collections::HashSet::new();
        let mut color = None;
        let mut palette = 0;
        while !rest.is_empty() {
            let start = rest;
            let size = u32::from_be_bytes(array(&mut rest)?) as usize;
            let tag = array::<4>(&mut rest)?;
            let data = take(&mut rest, size)?;
            if u32::from_be_bytes(array(&mut rest)?) != crc32fast::hash(&start[4..8 + size]) {
                return Err(INVALID.into());
            }
            let name = std::str::from_utf8(&tag).map_err(|_| INVALID)?;
            if !matches!(&tag, b"IDAT" | b"tEXt" | b"iTXt" | b"zTXt" | b"sPLT")
                && !singleton.insert(tag)
            {
                return Err(INVALID.into());
            }
            match &tag {
                b"IHDR" if size == 13 && self.bytes.len() == 8 => color = Some(data[9]),
                b"IDAT" => (),
                b"PLTE" if (3..=768).contains(&size) && size % 3 == 0 => palette = size / 3,
                b"tRNS"
                    if matches!((color, size), (Some(0), 2) | (Some(2), 6))
                        || (color == Some(3) && (1..=palette).contains(&size)) =>
                {
                    ()
                }
                b"sRGB" if size == 1 && data[0] <= 3 => self.retained.push(name.into()),
                b"gAMA" if size == 4 => self.retained.push(name.into()),
                b"cHRM" if size == 32 => self.retained.push(name.into()),
                b"IEND" if rest.is_empty() && size == 0 => {
                    self.bytes.extend(start);
                    return Ok(());
                }
                b"eXIf" => {
                    let tiff = self.exif(data, false)?;
                    if !tiff.is_empty() {
                        self.bytes.extend((tiff.len() as u32).to_be_bytes());
                        let pos = self.bytes.len();
                        self.bytes.extend(tag);
                        self.bytes.extend(tiff);
                        self.bytes
                            .extend(crc32fast::hash(&self.bytes[pos..]).to_be_bytes());
                    }
                    continue;
                }
                b"tEXt" | b"iTXt" | b"zTXt" => {
                    let (key, text) = png_text(name, data)?;
                    self.remove("Text", &format!("{name} · {key}"), &text)?;
                    continue;
                }
                b"iCCP" | b"tIME" | b"pHYs" | b"bKGD" | b"sBIT" | b"hIST" | b"sPLT" | b"oFFs" => {
                    let valid = match &tag {
                        b"tIME" => matches!(data, [_, _, 1..=12, 1..=31, 0..=23, 0..=59, 0..=60]),
                        b"pHYs" | b"oFFs" => size == 9 && data[8] <= 1,
                        b"bKGD" => {
                            matches!((color, size), (Some(0 | 4), 2) | (Some(2 | 6), 6))
                                || (color == Some(3) && size == 1 && usize::from(data[0]) < palette)
                        }
                        b"sBIT" => matches!(
                            (color, size),
                            (Some(0), 1) | (Some(2 | 3), 3) | (Some(4), 2) | (Some(6), 4)
                        ),
                        b"hIST" => palette > 0 && size == palette * 2,
                        b"iCCP" | b"sPLT" => {
                            let mut body = data;
                            let key = nul(&mut body)?;
                            let kind = take(&mut body, 1)?[0];
                            (1..=79).contains(&key.len())
                                && !body.is_empty()
                                && match (&tag, kind) {
                                    (b"iCCP", 0) => body.len() >= 6,
                                    (b"sPLT", 8) => body.len() % 6 == 0,
                                    (b"sPLT", 16) => body.len() % 10 == 0,
                                    _ => false,
                                }
                        }
                        _ => false,
                    };
                    if !valid {
                        return Err(INVALID.into());
                    }
                    self.remove("Image", name, "")?;
                    continue;
                }
                _ => return Err(format!("Unsupported PNG chunk {name}. No copy was saved.")),
            }
            self.bytes.extend(&start[..12 + size]);
        }
        Err(INVALID.into())
    }

    fn webp(&mut self, mut rest: &[u8]) -> Result<()> {
        if rest.len() < 12
            || u32::from_le_bytes(rest[4..8].try_into().unwrap()) as usize != rest.len() - 8
        {
            return Err(INVALID.into());
        }
        self.bytes.extend(take(&mut rest, 12)?);
        let mut alpha_size = None;
        let mut alpha = false;
        let mut pending_metadata = 0;
        let mut pixels = false;
        while !rest.is_empty() {
            let tag = array::<4>(&mut rest)?;
            let size = u32::from_le_bytes(array(&mut rest)?) as usize;
            let data = take(&mut rest, size)?;
            if size % 2 == 1 && take(&mut rest, 1)? != [0] {
                return Err(INVALID.into());
            }
            match &tag {
                b"VP8X"
                    if size == 10
                        && self.bytes.len() == 12
                        && data[0] & 0xc3 == 0
                        && data[1..4] == [0; 3] =>
                {
                    if data[0] & 16 != 0 {
                        let dimension =
                            |v: &[u8]| u64::from(u32::from_le_bytes([v[0], v[1], v[2], 0])) + 1;
                        alpha_size = Some(dimension(&data[4..7]) * dimension(&data[7..10]));
                    }
                    pending_metadata = data[0] & 0x2c;
                    let mut flags = data.to_vec();
                    flags[0] &= 0x10; // Alpha only until verified orientation is added.
                    self.riff_chunk(tag, &flags);
                }
                b"EXIF" if pending_metadata & 8 != 0 => {
                    pending_metadata &= !8;
                    let tiff = self.exif(data.strip_prefix(b"Exif\0\0").unwrap_or(data), false)?;
                    if !tiff.is_empty() {
                        self.bytes[20] |= 8;
                        self.riff_chunk(tag, &tiff);
                    }
                }
                b"ICCP" if pending_metadata & 32 != 0 => {
                    pending_metadata &= !32;
                    self.remove("Image", "ICC profile", "")?
                }
                b"XMP " if pending_metadata & 4 != 0 => {
                    pending_metadata &= !4;
                    self.remove("Image", "XMP", &String::from_utf8_lossy(data))?
                }
                // Separate alpha belongs to exactly one immediately following
                // lossy frame. Lossless VP8L carries its own inline alpha.
                b"ALPH" if !alpha && !pixels && rest.starts_with(b"VP8 ") => {
                    let count = alpha_size.ok_or(INVALID)?;
                    if size < 2
                        || data[0] & 0xe2 != 0
                        || (data[0] & 1 == 0 && size as u64 != count + 1)
                    {
                        return Err(INVALID.into());
                    }
                    alpha = true;
                    self.riff_chunk(tag, data);
                }
                b"VP8 " | b"VP8L" if !pixels => {
                    if &tag == b"VP8 " && alpha != alpha_size.is_some() {
                        return Err(INVALID.into());
                    }
                    pixels = true;
                    self.riff_chunk(tag, data);
                }
                _ => return Err("Unsupported or animated WebP chunk. No copy was saved.".into()),
            }
        }
        if pending_metadata != 0 || !pixels {
            return Err(INVALID.into());
        }
        let size = (self.bytes.len() as u32 - 8).to_le_bytes();
        self.bytes[4..8].copy_from_slice(&size);
        Ok(())
    }

    fn riff_chunk(&mut self, tag: [u8; 4], data: &[u8]) {
        self.bytes.extend(tag);
        self.bytes.extend((data.len() as u32).to_le_bytes());
        self.bytes.extend(data);
        if data.len() % 2 == 1 {
            self.bytes.push(0);
        }
    }
}

fn take<'a>(rest: &mut &'a [u8], size: usize) -> Result<&'a [u8]> {
    let data = rest.get(..size).ok_or(INVALID)?;
    *rest = &rest[size..];
    Ok(data)
}
fn array<const N: usize>(rest: &mut &[u8]) -> Result<[u8; N]> {
    Ok(take(rest, N)?.try_into().unwrap())
}
fn nul<'a>(rest: &mut &'a [u8]) -> Result<&'a [u8]> {
    let end = rest.iter().position(|b| *b == 0).ok_or(INVALID)?;
    Ok(&take(rest, end + 1)?[..end])
}
fn png_text(name: &str, mut data: &[u8]) -> Result<(String, String)> {
    let key = nul(&mut data)?;
    if !(1..=79).contains(&key.len()) {
        return Err(INVALID.into());
    }
    let compressed = match name {
        "iTXt" => {
            let [flag, 0] = array(&mut data)? else {
                return Err(INVALID.into());
            };
            if flag > 1 {
                return Err(INVALID.into());
            }
            nul(&mut data)?;
            nul(&mut data)?;
            flag == 1
        }
        "zTXt" => {
            if take(&mut data, 1)? != [0] {
                return Err(INVALID.into());
            }
            true
        }
        _ => false,
    };
    let mut decoded = Vec::new();
    let bytes = if compressed {
        flate2::read::ZlibDecoder::new(data)
            .take(4096)
            .read_to_end(&mut decoded)
            .map_err(|_| INVALID)?;
        &decoded[..]
    } else {
        &data[..data.len().min(4096)]
    };
    let latin = |b: &[u8]| b.iter().copied().map(char::from).collect::<String>();
    Ok((
        latin(key),
        if name == "iTXt" {
            String::from_utf8_lossy(bytes).into_owned()
        } else {
            latin(bytes)
        },
    ))
}

fn inspect_image(data: &[u8]) -> Result<MetadataReport> {
    Ok(scan(data)?.report)
}

fn scan(data: &[u8]) -> Result<Scan> {
    let format = image::guess_format(data).map_err(|_| INVALID)?;
    let mut scan = Scan::default();
    scan.report.orientation = 1;
    scan.report.extension = match format {
        ImageFormat::Jpeg => {
            scan.jpeg(data)?;
            Some("jpg")
        }
        ImageFormat::Png => {
            scan.png(data)?;
            Some("png")
        }
        ImageFormat::WebP => {
            scan.webp(data)?;
            Some("webp")
        }
        ImageFormat::Tiff => {
            scan.exif(data, true)?;
            None
        }
        ImageFormat::Gif | ImageFormat::Bmp => None,
        _ => return Err(INVALID.into()),
    };
    let (w, h) = ImageReader::with_format(Cursor::new(data), format)
        .into_dimensions()
        .map_err(|e| e.to_string())?;
    let info = format!("{format:?} · {w} × {h}");
    scan.report.push("Image", info.clone())?;
    scan.retained.push(info);
    Ok(scan)
}

fn decode(data: &[u8]) -> Result<DynamicImage> {
    let mut reader = ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().map_err(|e| e.to_string())
}

fn clean(path: &Path, target: &Path, allow_reencode: bool) -> Result<CleanReport> {
    match clean_stage(path, target, allow_reencode)? {
        CleanStage::Verified(stage, retained, removed) => Ok(CleanReport {
            path: publish(stage, target)?,
            retained,
            removed,
        }),
        CleanStage::Skipped(reason) => Err(reason),
    }
}

pub(crate) enum CleanStage {
    Verified(NamedTempFile, Vec<String>, Vec<String>),
    Skipped(String),
}

pub(crate) fn clean_stage(path: &Path, target: &Path, allow_reencode: bool) -> Result<CleanStage> {
    let data = read_bytes(path, DOCUMENT_LIMIT)?;
    // An unsupported source is a per-file skip. I/O errors and failed
    // reinspection of a staged copy remain errors and never publish.
    let mut before = match scan(&data) {
        Ok(scan) => scan,
        Err(reason) => return Ok(CleanStage::Skipped(reason)),
    };
    if before.report.extension.is_none() {
        return Ok(CleanStage::Skipped(
            "Only JPEG, PNG and WebP copies can be cleaned.".into(),
        ));
    }
    let format = image::guess_format(&data).map_err(|_| INVALID)?;
    if ImageFormat::from_path(target).ok() != Some(format) {
        return Ok(CleanStage::Skipped(
            "Keep the original image format.".into(),
        ));
    }
    let mut displayed = decode(&data)?;
    let orientation = before.report.orientation;
    displayed.apply_orientation(Orientation::from_exif(orientation).ok_or(INVALID)?);
    let normalize = allow_reencode && orientation != 1;
    if normalize {
        let mut encoded = Cursor::new(Vec::new());
        displayed
            .write_to(&mut encoded, format)
            .map_err(|e| e.to_string())?;
        // JPEG is lossy. Compare the staged pixels with the freshly encoded
        // rotated image, before any marker rewriting, even for mirror flips.
        if format == ImageFormat::Jpeg {
            displayed = decode(encoded.get_ref())?;
        }
        before.bytes = scan(encoded.get_ref())?.bytes;
        before
            .removed
            .push(format!("Orientation {orientation} applied to pixels"));
    }
    let mut stage = NamedTempFile::new_in(target.parent().ok_or("Choose a destination.")?)
        .map_err(|e| e.to_string())?;
    stage.write_all(&before.bytes).map_err(|e| e.to_string())?;
    // Verify the actual file. The allowlisted representation must be a fixed
    // point of the parser and contain no remaining fields marked for removal.
    let staged = read_bytes(stage.path(), DOCUMENT_LIMIT)?;
    let after = scan(&staged)?;
    for tag in ["sRGB", "gAMA", "cHRM"] {
        if before.retained.iter().any(|s| s == tag) && !after.retained.iter().any(|s| s == tag) {
            before.removed.push(tag.into());
        }
    }
    if !allow_reencode && orientation != 1 && after.report.orientation != orientation {
        return Ok(CleanStage::Skipped(
            "Cannot preserve orientation without re-encoding. No copy was saved.".into(),
        ));
    }
    if staged != before.bytes
        || staged != after.bytes
        || !after.removed.is_empty()
        || after.report.orientation != if normalize { 1 } else { orientation }
    {
        return Err(VERIFY.into());
    }
    let mut checked = decode(&staged)?;
    checked.apply_orientation(Orientation::from_exif(after.report.orientation).ok_or(VERIFY)?);
    if checked != displayed {
        return Err(VERIFY.into());
    }
    Ok(CleanStage::Verified(stage, after.retained, before.removed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_is_inspected_read_only() {
        let dir = tempfile::tempdir().unwrap();
        let sample = dir.path().join("test.mp4");
        let bundled = Path::new("../resources/ffmpeg.exe");
        let exe = if cfg!(windows) && bundled.is_file() {
            bundled
        } else {
            Path::new("ffmpeg")
        };
        let generated = std::process::Command::new(exe)
            .args([
                "-f",
                "lavfi",
                "-i",
                "color=red:s=64x48:d=0.2",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=0.2",
                "-metadata",
                "title=Test file",
            ])
            .arg(&sample)
            .output();
        if generated.is_err() && std::env::var_os("CI").is_none() {
            return;
        }
        assert!(generated.unwrap().status.success());
        let before = std::fs::read(&sample).unwrap();
        let report = inspect_media(exe, &sample).unwrap();
        assert!(report.groups["Container"].join(" ").contains("Test file"));
        assert!(report.groups["Streams"].join(" ").contains("Audio:"));
        assert!(report.groups["Streams"].join(" ").contains("Video:"));
        assert!(report.extension.is_none());
        assert_eq!(std::fs::read(&sample).unwrap(), before);
    }

    #[test]
    fn normalization_applies_orientation_only_with_consent() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("test.jpg");
        let bytes = jpeg_with(&[(225, &[b"Exif\0\0".as_slice(), &private_exif()].concat())]);
        std::fs::write(&source, &bytes).unwrap();
        let normalized = std::fs::read(clean(&source, &source, true).unwrap().path).unwrap();
        assert_eq!(inspect_image(&normalized).unwrap().orientation, 1);
        let output = decode(&normalized).unwrap().to_rgb8();
        assert_eq!(output.dimensions(), (4, 9));
        assert!(output[(0, 0)][1] > output[(3, 0)][1]);
        assert!(output[(0, 8)][0] > output[(0, 0)][0]);
    }
    use image::{DynamicImage, ImageFormat, RgbImage};
    use std::io::Cursor;

    fn picture(format: ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        let image = DynamicImage::ImageRgb8(RgbImage::from_fn(9, 4, |x, y| {
            image::Rgb([x as u8 * 20, y as u8 * 50, 20])
        }));
        image.write_to(&mut out, format).unwrap();
        out.into_inner()
    }

    fn private_exif() -> Vec<u8> {
        // Little-endian primary IFD with a GPS pointer and a thumbnail IFD.
        [
            b"II*\0\x08\0\0\0\x02\0".as_slice(),
            b"\x12\x01\x03\0\x01\0\0\0\x06\0\0\0",
            b"\x25\x88\x04\0\x01\0\0\0\x26\0\0\0\x38\0\0\0",
            b"\x01\0\x01\0\x02\0\x02\0\0\0N\0\0\0\0\0\0\0",
            b"\x02\0\x01\x02\x04\0\x01\0\0\0\x56\0\0\0",
            b"\x02\x02\x04\0\x01\0\0\0\x06\0\0\0\0\0\0\0secret",
        ]
        .concat()
    }

    fn jpeg_with(parts: &[(u8, &[u8])]) -> Vec<u8> {
        let mut bytes = vec![255, 216];
        for (tag, data) in parts {
            bytes.extend([255, *tag]);
            bytes.extend((data.len() as u16 + 2).to_be_bytes());
            bytes.extend(*data);
        }
        bytes.extend(&picture(ImageFormat::Jpeg)[2..]);
        bytes
    }

    #[test]
    fn cleaned_jpeg_preserves_orientation_and_pixels_without_private_data() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.jpg");
        let bytes = jpeg_with(&[
            (224, b"JFXX\0\x13\x02\x01secret"),
            (225, &[b"Exif\0\0".as_slice(), &private_exif()].concat()),
            (225, b"http://ns.adobe.com/xap/1.0/\0secret"),
            (
                237,
                b"Photoshop 3.0\08BIM\x04\x04\0\0\0\0\0\x0b\x1c\x02\x05\0\x06secret\0",
            ),
            (254, b"secret"),
        ]);
        std::fs::write(&source, &bytes).unwrap();
        let before = inspect_image(&bytes).unwrap();
        assert_eq!(before.orientation, 6);
        assert!(before.groups["GPS"].join(" ").contains("GPSLatitudeRef"));
        let barrier = std::sync::Barrier::new(2);
        let run = || {
            barrier.wait();
            let report = clean(&source, &source, false).unwrap();
            let output = std::fs::read(report.path).unwrap();
            let after = inspect_image(&output).unwrap();
            assert_eq!(after.orientation, before.orientation);
            assert_eq!(
                image::load_from_memory(&bytes).unwrap(),
                image::load_from_memory(&output).unwrap()
            );
            assert!(!output.windows(6).any(|w| w == b"secret"));
            assert!(!after.groups.contains_key("GPS"));
            for name in ["GPS", "thumbnail", "XMP", "IPTC", "Comment"] {
                assert!(report.removed.join(" ").contains(name), "{name}");
            }
            assert!(report.retained.join(" ").contains("Orientation"));
        };
        std::thread::scope(|scope| {
            scope.spawn(run);
            scope.spawn(run);
        });
        assert_eq!(std::fs::read(&source).unwrap(), bytes);
        assert_eq!(dir.path().read_dir().unwrap().count(), 3);
    }

    #[test]
    fn png_text_and_webp_exif_removed() {
        let mut png = picture(ImageFormat::Png);
        let text = b"tEXtAuthor\0secret";
        let chunk = [
            &13u32.to_be_bytes()[..],
            text,
            &crc32fast::hash(text).to_be_bytes(),
        ]
        .concat();
        png.splice(33..33, chunk);
        let mut webp = picture(ImageFormat::WebP);
        webp.splice(12..12, *b"VP8X\x0a\0\0\0\x08\0\0\0\x08\0\0\x03\0\0");
        let mut tiff = private_exif();
        tiff[18] = 1;
        webp.extend(b"EXIF");
        webp.extend((tiff.len() as u32).to_le_bytes());
        webp.extend(tiff);
        let size = (webp.len() as u32 - 8).to_le_bytes();
        webp[4..8].copy_from_slice(&size);
        for (ext, bytes, tag) in [("png", png, b"tEXt"), ("webp", webp, b"EXIF")] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join(format!("photo.{ext}"));
            std::fs::write(&path, &bytes).unwrap();
            let before = inspect_image(&bytes).unwrap();
            assert!(before
                .groups
                .values()
                .flatten()
                .any(|s| s.contains(if ext == "png" { "secret" } else { "GPS" })));
            let out = std::fs::read(clean(&path, &path, false).unwrap().path).unwrap();
            assert!(!out.windows(4).any(|w| w == tag));
            assert_eq!(
                image::load_from_memory(&bytes).unwrap(),
                image::load_from_memory(&out).unwrap()
            );
        }
    }

    #[test]
    fn rejects_invalid_jfxx_thumbnails() {
        for thumbnail in [
            b"JFXX\0".as_slice(),
            b"JFXX\0\x13\x02\x02a",
            b"JFXX\0\x10bad",
        ] {
            rejects_without_copy("jpg", jpeg_with(&[(224, thumbnail)]));
        }
    }

    fn rejects_without_copy(ext: &str, bytes: Vec<u8>) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(format!("private.{ext}"));
        std::fs::write(&path, &bytes).unwrap();
        assert!(clean(&path, &path, false).is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 1);
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }

    #[test]
    fn rejects_invalid_png_times_even_with_valid_crc() {
        for field in [b"tIMEsecret".as_slice(), b"tIME\x07\xea\x0d\x01\0\0\0"] {
            let mut png = picture(ImageFormat::Png);
            let size = ((field.len() - 4) as u32).to_be_bytes();
            png.splice(
                33..33,
                [
                    size.as_slice(),
                    field,
                    &crc32fast::hash(field).to_be_bytes(),
                ]
                .concat(),
            );
            rejects_without_copy("png", png);
        }
    }

    fn with_alpha(lossless: bool, declared: bool, count: u8) -> Vec<u8> {
        let frame = if lossless {
            picture(ImageFormat::WebP)
        } else {
            webp::Encoder::from_rgb(&[65; 9 * 4 * 3], 9, 4)
                .encode(80.0)
                .to_vec()
        };
        let mut out = frame[..12].to_vec();
        out.extend(b"VP8X\x0a\0\0\0\0\0\0\0\x08\0\0\x03\0\0");
        out[20] = if declared { 16 } else { 0 };
        for _ in 0..count {
            out.extend(b"ALPH\x25\0\0\0\0");
            out.extend([128; 36]);
            out.push(0);
        }
        out.extend(&frame[12..]);
        let size = (out.len() as u32 - 8).to_le_bytes();
        out[4..8].copy_from_slice(&size);
        out
    }

    #[test]
    fn rejects_undeclared_duplicate_misplaced_or_missing_alpha() {
        let mut reserved = with_alpha(false, true, 1);
        reserved[38] = 0x80;
        let mut wrong_size = with_alpha(false, true, 1);
        wrong_size[34] += 1; // Count the pad byte as an extra sample.
        for invalid in [
            with_alpha(true, true, 1),
            with_alpha(false, false, 1),
            with_alpha(false, true, 2),
            with_alpha(false, true, 0),
            reserved,
            wrong_size,
        ] {
            rejects_without_copy("webp", invalid);
        }
    }

    #[test]
    fn preserves_required_lossy_alpha() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo.webp");
        let bytes = with_alpha(false, true, 1);
        std::fs::write(&path, &bytes).unwrap();
        let saved = clean(&path, &path, false).unwrap().path;
        assert_eq!(std::fs::read(saved).unwrap(), bytes);
        assert_eq!(decode(&bytes).unwrap().to_rgba8()[(0, 0)][3], 128);
    }

    #[test]
    fn refuses_unrecognized_fields_truncation_and_trailing_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo.jpg");
        let mut truncated = picture(ImageFormat::Jpeg);
        truncated.pop();
        let mut unknown = private_exif();
        unknown[10..12].copy_from_slice(&[0xff; 2]);
        for data in [
            jpeg_with(&[(225, b"Exif\0\0bad")]),
            jpeg_with(&[(225, &[b"Exif\0\0".as_slice(), &unknown].concat())]),
            jpeg_with(&[(231, b"unknown")]),
            jpeg_with(&[(237, b"Photoshop 3.0\0")]),
            jpeg_with(&[(226, b"ICC_PROFILE\0")]),
            jpeg_with(&[(225, b"http://ns.adobe.com/xap/1.0/\0")]),
            truncated,
            [picture(ImageFormat::Jpeg), b"secret".to_vec()].concat(),
        ] {
            std::fs::write(&path, data).unwrap();
            assert!(clean(&path, &path, true).is_err());
            assert_eq!(dir.path().read_dir().unwrap().count(), 1);
        }
    }
}
