use crate::exports::{publish, read_bytes, DOCUMENT_LIMIT};
use regex::{Captures, Regex};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashSet},
    io::{Cursor, Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const INVALID: &str = "Malformed or unsupported Word document. No copy was saved.";
/// For all XML parts together, so a small file cannot unpack into gigabytes.
const XML_LIMIT: u64 = 256 * 1024 * 1024;
type Result<T> = std::result::Result<T, String>;

#[derive(Serialize)]
pub struct CommentReport {
    count: usize,
    path: Option<String>,
}

/// Counts the comments, and saves a copy without them when given a target.
#[tauri::command]
pub async fn remove_comments(path: String, target: Option<String>) -> Result<CommentReport> {
    tauri::async_runtime::spawn_blocking(move || {
        let (count, bytes) = strip(&read_bytes(Path::new(&path), DOCUMENT_LIMIT)?, XML_LIMIT)?;
        let path = match target {
            Some(_) if count == 0 => return Err("This document has no comments.".into()),
            Some(target) => Some(save(Path::new(&target), &bytes)?),
            None => None,
        };
        Ok(CommentReport { count, path })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn save(target: &Path, bytes: &[u8]) -> Result<String> {
    let mut file = NamedTempFile::new_in(target.parent().ok_or("Choose a destination.")?)
        .map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    publish(file, target)
}

/// Matches whole elements, and the CDATA and XML comments that may quote them.
fn element(names: &str) -> Regex {
    let tag = format!(r"(?:[\w.-]+:)?(?:{names})");
    Regex::new(&format!(
        r"(?s)<!\[CDATA\[.*?\]\]>|<!--.*?-->|<{tag}(?:\s[^>]*)?(?:/>|>\s*</{tag}\s*>)"
    ))
    .unwrap()
}

fn remove(xml: &str, names: &str, unwanted: impl Fn(&str) -> bool) -> String {
    element(names)
        .replace_all(xml, |found: &Captures| {
            if found[0].starts_with("<!") || !unwanted(&found[0]) {
                found[0].to_owned()
            } else {
                String::new()
            }
        })
        .into_owned()
}

fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let found = Regex::new(&format!(r#"\s{name}\s*=\s*(?:"([^"]*)"|'([^']*)')"#))
        .unwrap()
        .captures(tag)?;
    found.get(1).or(found.get(2)).map(|value| value.as_str())
}

/// Resolves a relationship target. Part names are case-insensitive.
fn resolve(rels: &str, target: &str) -> String {
    let folder = rels.rsplit_once("_rels/").map_or("", |(folder, _)| folder);
    let full = if target.starts_with('/') {
        target.into()
    } else {
        format!("{folder}{target}")
    };
    let mut parts = Vec::new();
    for part in full.split('/') {
        match part {
            "" | "." => {}
            ".." => drop(parts.pop()),
            _ => parts.push(part),
        }
    }
    parts.join("/").to_lowercase()
}

fn rels_of(part: &str) -> String {
    let (folder, name) = part.rsplit_once('/').map_or(("", part), |(f, n)| (f, n));
    format!("{folder}/_rels/{name}.rels")
        .trim_start_matches('/')
        .to_lowercase()
}

fn target(rels: &str, tag: &str) -> Option<String> {
    if tag.starts_with("<!") || attribute(tag, "TargetMode") == Some("External") {
        return None;
    }
    Some(resolve(rels, attribute(tag, "Target")?))
}

/// The given parts and everything they lead to. The package root is "".
fn reachable(rels: &BTreeMap<String, String>, mut queue: Vec<String>) -> HashSet<String> {
    let link = element("Relationship");
    let mut seen: HashSet<String> = queue.iter().cloned().collect();
    while let Some(part) = queue.pop() {
        let key = rels_of(&part);
        let Some(xml) = rels.get(&key) else { continue };
        for part in link
            .find_iter(xml)
            .filter_map(|tag| target(&key, tag.as_str()))
        {
            if seen.insert(part.clone()) {
                queue.push(part);
            }
        }
    }
    seen
}

fn strip(source: &[u8], mut budget: u64) -> Result<(usize, Vec<u8>)> {
    if source.starts_with(&[0xd0, 0xcf, 0x11, 0xe0]) {
        return Err("Password-protected documents and older .doc files are unsupported. In Word, remove the password or save as .docx first.".into());
    }
    let mut archive = ZipArchive::new(Cursor::new(source)).map_err(|_| INVALID)?;
    let names: Vec<String> = archive
        .file_names()
        .map(|name| {
            name.map(|name| name.into_owned())
                .map_err(|_| INVALID.to_owned())
        })
        .collect::<Result<_>>()?;
    if names
        .iter()
        .any(|name| name.to_lowercase().starts_with("_xmlsignatures/"))
    {
        return Err(
            "This document is digitally signed. Removing comments would break the signature."
                .into(),
        );
    }

    // Custom XML holds the author's own data, which may use any element name.
    let mut parts = BTreeMap::new();
    for name in &names {
        let key = name.to_lowercase();
        if !(key.ends_with(".xml") || key.ends_with(".rels")) || key.starts_with("customxml/") {
            continue;
        }
        let mut text = String::new();
        let file = archive.by_name(name).map_err(|_| INVALID)?;
        let size = file
            .take(budget + 1)
            .read_to_string(&mut text)
            .map_err(|_| INVALID)? as u64;
        budget = budget
            .checked_sub(size)
            .ok_or("This document is too large to process.")?;
        parts.insert(key, text);
    }
    if !parts
        .get("[content_types].xml")
        .is_some_and(|xml| xml.contains("wordprocessingml"))
    {
        return Err(INVALID.into());
    }

    // Comments spread over several parts: text, replies, ids, dates and
    // reactions, commenter profiles, and tasks assigned from a comment. Go by
    // content, as earlier edits can leave parts behind that nothing links to.
    let root = Regex::new(
        r"(?s)^\x{feff}?(?:\s|<\?.*?\?>|<!--.*?-->)*<(?:[\w.-]+:)?(?:comments|commentsEx|commentsIds|commentsExtensible|people|Tasks)\s[^>]*(?:/wordprocessingml/|/office/word/|/documenttasks)",
    )
    .unwrap();
    let comment = Regex::new(r"<(?:[\w.-]+:)?comment[\s>]").unwrap();
    let about: BTreeMap<_, _> = parts.iter().filter(|(_, xml)| root.is_match(xml)).collect();
    let count = about
        .values()
        .map(|xml| comment.find_iter(xml).count())
        .sum();

    let mut rels: BTreeMap<_, _> = parts
        .iter()
        .filter(|(key, _)| key.ends_with(".rels"))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let package = String::new();
    let before = reachable(
        &rels,
        about.keys().copied().chain([&package]).cloned().collect(),
    );
    for (key, xml) in &mut rels {
        *xml = remove(xml, "Relationship", |tag| {
            target(key, tag).is_some_and(|part| about.contains_key(&part))
        });
    }
    // Pictures and links used only inside a comment go with it.
    let after = reachable(&rels, vec![package]);
    let gone: HashSet<String> = before
        .difference(&after)
        .flat_map(|part| [part.clone(), rels_of(part)])
        .collect();

    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    for name in &names {
        let key = name.to_lowercase();
        if gone.contains(&key) {
            continue;
        }
        let edited = match (rels.get(&key), parts.get(&key)) {
            (Some(xml), _) => xml.clone(),
            (_, Some(xml)) if key == "[content_types].xml" => remove(xml, "Override", |tag| {
                attribute(tag, "PartName").is_some_and(|part| gone.contains(&resolve("", part)))
            }),
            (_, Some(xml)) => remove(
                xml,
                "commentRangeStart|commentRangeEnd|commentReference",
                |_| true,
            ),
            _ => String::new(),
        };
        if parts.get(&key).is_some_and(|xml| *xml != edited) {
            out.start_file(name.as_str(), SimpleFileOptions::default())
                .map_err(|e| e.to_string())?;
            out.write_all(edited.as_bytes())
                .map_err(|e| e.to_string())?;
        } else {
            out.raw_copy_file(archive.by_name_raw(name.as_bytes()).map_err(|_| INVALID)?)
                .map_err(|e| e.to_string())?;
        }
    }
    Ok((count, out.finish().map_err(|e| e.to_string())?.into_inner()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORD: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const MS: &str = "http://schemas.microsoft.com/office/2011/relationships";

    fn package(parts: &[(&str, &str)]) -> Vec<u8> {
        let mut out = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, text) in parts {
            out.start_file(*name, SimpleFileOptions::default()).unwrap();
            out.write_all(text.as_bytes()).unwrap();
        }
        out.finish().unwrap().into_inner()
    }

    fn read(bytes: &[u8]) -> BTreeMap<String, String> {
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        (0..archive.len())
            .map(|i| {
                let mut file = archive.by_index(i).unwrap();
                let mut text = String::new();
                file.read_to_string(&mut text).unwrap();
                (file.name().unwrap().into_owned(), text)
            })
            .collect()
    }

    fn rel(id: u8, kind: &str, target: &str) -> String {
        format!(r#"<Relationship Id="rId{id}" Type="{kind}" Target="{target}"/>"#)
    }

    fn document() -> Vec<(&'static str, String)> {
        let types = |name: &str| {
            format!(
                r#"<Override PartName="/word/{name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.{name}+xml"/>"#
            )
        };
        vec![
            ("[Content_Types].xml", format!("<Types>{}{}{}</Types>", types("document"), types("comments"), types("people"))),
            ("_rels/.rels", format!("<Relationships>{}</Relationships>", rel(1, &format!("{WORD}/officeDocument"), "word/document.xml"))),
            ("word/document.xml", r#"<w:document><w:p><w:commentRangeStart w:id="0"/><w:ins w:author="Ana"><w:r><w:t xml:space="preserve">Kept &lt;w:commentReference/&gt; text </w:t></w:r></w:ins><w:commentRangeEnd w:id="0"></w:commentRangeEnd><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r></w:p></w:document>"#.into()),
            ("word/_rels/document.xml.rels", format!(
                "<Relationships>{}{}{}{}</Relationships>",
                rel(1, &format!("{WORD}/comments"), "comments.xml"),
                rel(2, &format!("{MS}/commentsExtended"), "/word/commentsExtended.xml"),
                rel(3, &format!("{MS}/people"), "people.xml"),
                rel(4, &format!("{WORD}/image"), "media/shared.txt"),
            )),
            ("word/comments.xml", r#"<?xml version="1.0"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="Bo"><w:p/></w:comment><w:comment w:id="1"><w:p/></w:comment></w:comments>"#.into()),
            ("word/_rels/comments.xml.rels", format!(
                "<Relationships>{}{}</Relationships>",
                rel(1, &format!("{WORD}/image"), "media/private.txt"),
                rel(2, &format!("{WORD}/image"), "media/shared.txt"),
            )),
            ("word/commentsExtended.xml", r#"<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"/>"#.into()),
            ("word/people.xml", r#"<w15:people xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"><w15:person w15:author="Bo"/></w15:people>"#.into()),
            ("word/media/private.txt", "private".into()),
            ("word/media/shared.txt", "shared".into()),
            ("customXml/item1.xml", "<commentReference/>".into()),
        ]
    }

    fn build(parts: &[(&str, String)]) -> Vec<u8> {
        package(
            &parts
                .iter()
                .map(|(n, t)| (*n, t.as_str()))
                .collect::<Vec<_>>(),
        )
    }

    #[test]
    fn removes_every_trace_of_comments_and_keeps_the_rest() {
        let (count, bytes) = strip(&build(&document()), XML_LIMIT).unwrap();
        assert_eq!(count, 2);
        let parts = read(&bytes);
        assert_eq!(
            parts.keys().map(String::as_str).collect::<Vec<_>>(),
            [
                "[Content_Types].xml",
                "_rels/.rels",
                "customXml/item1.xml",
                "word/_rels/document.xml.rels",
                "word/document.xml",
                "word/media/shared.txt"
            ]
        );
        assert_eq!(
            parts["word/document.xml"],
            r#"<w:document><w:p><w:ins w:author="Ana"><w:r><w:t xml:space="preserve">Kept &lt;w:commentReference/&gt; text </w:t></w:r></w:ins><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr></w:r></w:p></w:document>"#
        );
        assert_eq!(parts["customXml/item1.xml"], "<commentReference/>");
        assert_eq!(parts["[Content_Types].xml"].matches("<Override").count(), 1);
        assert_eq!(
            parts["word/_rels/document.xml.rels"]
                .matches("<Relationship ")
                .count(),
            1
        );
        assert_eq!(strip(&bytes, XML_LIMIT).unwrap().0, 0);
    }

    #[test]
    fn finds_comment_parts_that_nothing_links_to() {
        let mut parts = document();
        let link = rel(1, &format!("{WORD}/comments"), "comments.xml");
        parts[3].1 = parts[3].1.replace(&link, "");
        let (count, bytes) = strip(&build(&parts), XML_LIMIT).unwrap();
        assert_eq!(count, 2);
        let left = read(&bytes);
        for name in [
            "word/comments.xml",
            "word/_rels/comments.xml.rels",
            "word/media/private.txt",
        ] {
            assert!(!left.contains_key(name), "{name}");
        }
        assert!(left.contains_key("word/media/shared.txt"));
    }

    #[test]
    fn keeps_unrelated_people_data_and_quoted_markers() {
        let mut parts = document();
        let link = rel(9, "http://example.com/relationships/people", "staff.xml");
        parts[3].1 = parts[3]
            .1
            .replace("</Relationships>", &format!("{link}</Relationships>"));
        let staff = r#"<people xmlns="http://example.com/staff"/>"#;
        parts.push(("word/staff.xml", staff.into()));
        let quoted = "<w:t><![CDATA[Type <w:commentReference/> here]]></w:t>";
        parts[2].1 = parts[2].1.replace("</w:p>", &format!("{quoted}</w:p>"));
        let left = read(&strip(&build(&parts), XML_LIMIT).unwrap().1);
        assert_eq!(left["word/staff.xml"], staff);
        assert!(left["word/_rels/document.xml.rels"].contains(&link));
        assert!(left["word/document.xml"].contains(quoted));
        assert_eq!(left["word/document.xml"].matches("commentRe").count(), 2);
    }

    #[test]
    fn limits_the_unpacked_size_of_all_parts_together() {
        let bytes = build(&document());
        let total = read(&bytes)
            .iter()
            .filter(|(name, _)| !name.starts_with("customXml/") && !name.ends_with(".txt"))
            .map(|(_, text)| text.len() as u64)
            .sum();
        assert!(strip(&bytes, total).is_ok());
        assert!(strip(&bytes, total - 1).unwrap_err().contains("too large"));
    }

    #[test]
    fn refuses_signed_protected_and_unrelated_files() {
        let mut signed = document();
        signed.push(("_xmlsignatures/sig1.xml", "<Signature/>".into()));
        assert!(strip(&build(&signed), XML_LIMIT)
            .unwrap_err()
            .contains("signed"));
        assert!(strip(&[0xd0, 0xcf, 0x11, 0xe0, 0], XML_LIMIT)
            .unwrap_err()
            .contains("Password"));
        assert_eq!(
            strip(&package(&[("a.txt", "a")]), XML_LIMIT).unwrap_err(),
            INVALID
        );
        assert_eq!(strip(b"text", XML_LIMIT).unwrap_err(), INVALID);
    }

    /// Set DOCX to a real file to write DOCX.clean.docx beside it.
    #[test]
    #[ignore]
    fn cleans_a_real_document() {
        let path = std::env::var("DOCX").unwrap();
        let (count, bytes) = strip(&std::fs::read(&path).unwrap(), XML_LIMIT).unwrap();
        println!(
            "{count} -> {}",
            save(Path::new(&format!("{path}.clean.docx")), &bytes).unwrap()
        );
    }
}
