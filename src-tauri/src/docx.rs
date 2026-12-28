use crate::exports::{publish, read_bytes, DOCUMENT_LIMIT};
use roxmltree::{Document, Error, Node, ParsingOptions};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashSet},
    io::{Cursor, Read, Write},
    ops::Range,
    path::Path,
};
use tempfile::NamedTempFile;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const INVALID: &str = "Malformed or unsupported Word document. No copy was saved.";
/// For all XML parts together, so a small file cannot unpack into gigabytes.
const XML_LIMIT: u64 = 256 * 1024 * 1024;
const TOO_LARGE: &str = "This document is too large to process.";
const WORD: [&str; 2] = [
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "http://purl.oclc.org/ooxml/wordprocessingml/main",
];
/// Roots of the other parts comments use: replies, ids, dates and reactions,
/// commenter profiles, and tasks assigned from a comment.
const COMMENT_PARTS: [(&str, &str); 5] = [
    (
        "http://schemas.microsoft.com/office/word/2012/wordml",
        "commentsEx",
    ),
    (
        "http://schemas.microsoft.com/office/word/2016/wordml/cid",
        "commentsIds",
    ),
    (
        "http://schemas.microsoft.com/office/word/2018/wordml/cex",
        "commentsExtensible",
    ),
    (
        "http://schemas.microsoft.com/office/word/2012/wordml",
        "people",
    ),
    (
        "http://schemas.microsoft.com/office/tasks/2019/documenttasks",
        "Tasks",
    ),
];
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

fn parse(xml: &str) -> Result<Document<'_>> {
    // Tiny elements cost far more memory parsed than as text.
    let options = ParsingOptions {
        nodes_limit: 10_000_000,
        ..Default::default()
    };
    Document::parse_with_options(xml, options).map_err(|e| match e {
        Error::NodesLimitReached => TOO_LARGE.into(),
        _ => INVALID.into(),
    })
}

fn is_word(node: &Node, names: &[&str]) -> bool {
    names
        .iter()
        .any(|name| WORD.iter().any(|space| node.has_tag_name((*space, *name))))
}

/// Copies the text without the given ranges, which are in document order.
fn without(xml: &str, cuts: &[Range<usize>]) -> String {
    let mut out = String::with_capacity(xml.len());
    let mut from = 0;
    for cut in cuts.iter() {
        // A cut inside the previous one is already gone.
        if cut.start >= from {
            out.push_str(&xml[from..cut.start]);
            from = cut.end;
        }
    }
    out.push_str(&xml[from..]);
    out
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

/// Where each relationship sits in its file, and the part it leads to.
type Links = BTreeMap<String, Vec<(Range<usize>, String)>>;

/// The given parts and everything they lead to, except through `skip`. The
/// package root is "".
fn reachable(links: &Links, mut queue: Vec<String>, skip: &HashSet<String>) -> HashSet<String> {
    let mut seen: HashSet<String> = queue.iter().cloned().collect();
    while let Some(part) = queue.pop() {
        for (_, part) in links.get(&rels_of(&part)).into_iter().flatten() {
            if !skip.contains(part) && seen.insert(part.clone()) {
                queue.push(part.clone());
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

    // Go by content, as earlier edits can leave comment parts behind that
    // nothing links to. Custom XML is the author's own data.
    let mut parts = BTreeMap::new();
    let mut cuts: BTreeMap<String, Vec<Range<usize>>> = BTreeMap::new();
    let mut links = Links::new();
    let mut overrides = Vec::new();
    let mut about = HashSet::new();
    let mut count = 0;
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
        budget = budget.checked_sub(size).ok_or(TOO_LARGE)?;
        let xml = parse(&text)?;
        let root = xml.root_element();
        if key == "[content_types].xml" {
            for node in root.children().filter(|node| node.has_tag_name("Override")) {
                if let Some(part) = node.attribute("PartName") {
                    overrides.push((node.range(), resolve("", part)));
                }
            }
        } else if key.ends_with(".rels") {
            let internal = root.children().filter(|node| {
                node.has_tag_name("Relationship")
                    && node.attribute("TargetMode") != Some("External")
            });
            let found = internal
                .filter_map(|node| Some((node.range(), resolve(&key, node.attribute("Target")?))))
                .collect();
            links.insert(key.clone(), found);
        } else if is_word(&root, &["comments"]) {
            count += root
                .children()
                .filter(|node| is_word(node, &["comment"]))
                .count();
            about.insert(key.clone());
        } else if COMMENT_PARTS.iter().any(|part| root.has_tag_name(*part)) {
            about.insert(key.clone());
        } else {
            let names = ["commentRangeStart", "commentRangeEnd", "commentReference"];
            let markers = root.descendants().filter(|node| is_word(node, &names));
            cuts.insert(key.clone(), markers.map(|node| node.range()).collect());
        }
        drop(xml);
        parts.insert(key, text);
    }
    if !parts
        .get("[content_types].xml")
        .is_some_and(|xml| xml.contains("wordprocessingml"))
    {
        return Err(INVALID.into());
    }

    // Pictures and links used only inside a comment go with it.
    let roots = about.iter().cloned().chain([String::new()]).collect();
    let before = reachable(&links, roots, &HashSet::new());
    let after = reachable(&links, vec![String::new()], &about);
    let gone: HashSet<String> = before
        .difference(&after)
        .flat_map(|part| [part.clone(), rels_of(part)])
        .collect();
    let to = |found: Vec<(Range<usize>, String)>, parts: &HashSet<String>| -> Vec<_> {
        found
            .into_iter()
            .filter(|(_, part)| parts.contains(part))
            .map(|(range, _)| range)
            .collect()
    };
    cuts.insert("[content_types].xml".into(), to(overrides, &gone));
    for (key, found) in links {
        cuts.insert(key, to(found, &about));
    }

    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    for name in &names {
        let key = name.to_lowercase();
        if gone.contains(&key) {
            continue;
        }
        if let Some(cuts) = cuts.get(&key).filter(|cuts| !cuts.is_empty()) {
            out.start_file(name.as_str(), SimpleFileOptions::default())
                .map_err(|e| e.to_string())?;
            out.write_all(without(&parts[&key], cuts).as_bytes())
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

    const RELS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const W: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;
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
            ("_rels/.rels", format!("<Relationships>{}</Relationships>", rel(1, &format!("{RELS}/officeDocument"), "word/document.xml"))),
            ("word/document.xml", r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:commentRangeStart w:id="0"/><w:ins w:author="Ana"><w:r><w:t xml:space="preserve">Kept &lt;w:commentReference/&gt; text </w:t></w:r></w:ins><w:commentRangeEnd w:id="0"></w:commentRangeEnd><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r></w:p></w:document>"#.into()),
            ("word/_rels/document.xml.rels", format!(
                "<Relationships>{}{}{}{}</Relationships>",
                rel(1, &format!("{RELS}/comments"), "comments.xml"),
                rel(2, &format!("{MS}/commentsExtended"), "/word/commentsExtended.xml"),
                rel(3, &format!("{MS}/people"), "people.xml"),
                rel(4, &format!("{RELS}/image"), "media/shared.txt"),
            )),
            ("word/comments.xml", r#"<?xml version="1.0"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="Bo"><w:p/></w:comment><w:comment w:id="1"><w:p/></w:comment></w:comments>"#.into()),
            ("word/_rels/comments.xml.rels", format!(
                "<Relationships>{}{}</Relationships>",
                rel(1, &format!("{RELS}/image"), "media/private.txt"),
                rel(2, &format!("{RELS}/image"), "media/shared.txt"),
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
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:ins w:author="Ana"><w:r><w:t xml:space="preserve">Kept &lt;w:commentReference/&gt; text </w:t></w:r></w:ins><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr></w:r></w:p></w:document>"#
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
        let link = rel(1, &format!("{RELS}/comments"), "comments.xml");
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
    fn reads_names_the_way_an_xml_reader_does() {
        let mut parts = document();
        // The document spells the shared picture's name with a character code.
        parts[3].1 = parts[3].1.replace("shared.txt", "&#115;hared.txt");
        // Other programs' elements, in parts that also mention Word's namespace.
        let staff = format!(r#"<s:people xmlns:s="http://example.com/staff" {W}/>"#);
        parts.push(("word/staff.xml", staff.clone()));
        let marker = r#"<s:commentReference xmlns:s="http://example.com/staff"/>"#;
        parts[2].1 = parts[2].1.replace("</w:p>", &format!("{marker}</w:p>"));
        // Word's namespace under another prefix, and a quoted comment.
        parts[4].1 = parts[4].1.replace("w:", "x:").replace("xmlns:w", "xmlns:x");
        parts[4].1 = parts[4]
            .1
            .replacen("<x:p/>", "<x:p><![CDATA[<x:comment >]]></x:p>", 1);
        let (count, bytes) = strip(&build(&parts), XML_LIMIT).unwrap();
        assert_eq!(count, 2);
        let left = read(&bytes);
        assert_eq!(left["word/media/shared.txt"], "shared");
        assert_eq!(left["word/staff.xml"], staff);
        assert!(left["word/document.xml"].contains(marker));
        assert!(!left.contains_key("word/comments.xml"));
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
