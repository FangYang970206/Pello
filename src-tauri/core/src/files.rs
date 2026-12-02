//! Local project files. Boundary checks follow `src/main/git.ts` for the local host.

use crate::sys::{DirectoryChain, EntryKind};
use crate::i18n::translate;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const TREE_DEFAULT_IGNORE: &[&str] = &[".git", "node_modules", "dist", "out", ".next", "__pycache__", ".cache"];
const MAX_DIFF: usize = 250_000;
/// What a document may be, in bytes: the Electron build's
/// `MAX_DOCUMENT_BYTES`. A PDF or an image may be more, as its preview is
/// staged whole. A search reads less of a file than this, and that is its
/// own limit, not a document's.
pub const DOCUMENT_LIMIT: u64 = 10_000_000;
pub const MEDIA_LIMIT: u64 = 12_000_000;

/// Whether a file is one the workbench previews as it is, as the Electron
/// build's `mediaKind` knows one.
pub fn media_kind(rel: &str) -> Option<&'static str> {
    let lower = rel.to_ascii_lowercase();
    if lower.ends_with(".pdf") { return Some("pdf") }
    if [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".ico", ".avif"].iter().any(|extension| lower.ends_with(extension)) { return Some("image") }
    None
}

/// The most bytes of a file that are opened, by what the file is.
pub fn limit_for(rel: &str) -> u64 {
    if media_kind(rel).is_some() { MEDIA_LIMIT } else { DOCUMENT_LIMIT }
}

pub fn default_ignore() -> Vec<String> {
    TREE_DEFAULT_IGNORE.iter().map(|name| (*name).to_string()).collect()
}

pub fn clean_relative(rel: &str, language: &str) -> Result<String, String> {
    if rel.contains('\0') || rel.split(['\\', '/']).any(|part| part == "..") || looks_absolute(rel) {
        return Err(translate(language, "非法文件路径", &[] as &[String]));
    }
    Ok(rel.replace('\\', "/").split('/').filter(|part| !part.is_empty() && *part != ".").collect::<Vec<_>>().join("/"))
}

fn looks_absolute(rel: &str) -> bool {
    let bytes = rel.as_bytes();
    if bytes.first() == Some(&b'/') || bytes.first() == Some(&b'\\') { return true }
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

pub fn validate_entry_name(name: &str, windows: bool, language: &str) -> Result<(), String> {
    if name.is_empty() || name == "." || name == ".." || name.chars().any(|char| char == '\0' || char == '/' || char == '\\') {
        return Err(translate(language, "名称无效", &[] as &[String]));
    }
    if windows {
        let reserved = name.split('.').next().unwrap_or(name);
        let bad = name.chars().any(|char| "<>:\"|?*".contains(char) || (char as u32) < 32)
            || name.ends_with('.')
            || name.ends_with(' ')
            || matches!(reserved.to_ascii_lowercase().as_str(), "con" | "prn" | "aux" | "nul" | "com1" | "com2" | "com3" | "com4" | "com5" | "com6" | "com7" | "com8" | "com9" | "lpt1" | "lpt2" | "lpt3" | "lpt4" | "lpt5" | "lpt6" | "lpt7" | "lpt8" | "lpt9");
        if bad { return Err(translate(language, "Windows 名称无效", &[] as &[String])); }
    }
    Ok(())
}

fn canonical_dir(path: &Path) -> Result<PathBuf, String> {
    crate::real_path(path).map_err(|error| error.to_string())
}

fn inside(root: &Path, path: &Path) -> bool {
    path.starts_with(root)
}

/// Whether a path is a directory, as `fs.statSync` tells a directory from a
/// file, following links. `None` when there is nothing there.
pub fn is_directory(path: &Path) -> Option<bool> {
    std::fs::metadata(path).ok().map(|meta| meta.is_dir())
}

pub fn local_existing(root: &Path, rel: &str, language: &str) -> Result<(PathBuf, String), String> {
    let root = canonical_dir(root)?;
    let relative = clean_relative(rel, language)?;
    let full = if relative.is_empty() { root.clone() } else { canonical_dir(&root.join(&relative))? };
    if !inside(&root, &full) {
        return Err(translate(language, "路径超出项目目录", &[] as &[String]));
    }
    Ok((full, if relative.is_empty() { ".".into() } else { relative }))
}

fn version_of(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8000).any(|byte| *byte == 0)
}

/// A file over its limit: said so, and nothing of it is sent. Its version is
/// not one, so that it cannot be saved over.
pub(crate) fn oversized_file() -> Value {
    json!({ "text": "", "binary": false, "missing": false, "version": Value::Null, "tooBig": true })
}

/// Decode a file that was read whole. One over its limit is said to be, and
/// nothing of it is decoded.
pub(crate) fn decode_file_limited(rel: &str, bytes: &[u8]) -> Value {
    if bytes.len() as u64 > limit_for(rel) { return oversized_file() }
    decode_file(bytes)
}

pub(crate) fn decode_file(bytes: &[u8]) -> Value {
    let binary = looks_binary(bytes) || std::str::from_utf8(bytes).is_err();
    json!({
        "text": if binary { String::new() } else { String::from_utf8_lossy(bytes).into_owned() },
        "binary": binary,
        "missing": false,
        "version": version_of(bytes),
        "tooBig": false
    })
}

pub(crate) fn missing_file() -> Value {
    json!({ "text": "", "binary": false, "missing": true, "version": Value::Null })
}

pub fn read_local(root: &Path, rel: &str, language: &str) -> Result<Value, String> {
    Ok(read_local_stamped(root, rel, None, language)?.unwrap_or(missing_file()))
}

/// What a file was when it was read, so that a later ask can be answered
/// "the same" without sending it again: the file, how long it is, and when
/// it was last written and when its entry last changed, as the Electron
/// build's `stat` tells of it.
pub(crate) fn file_stamp_text(stamp: &crate::file_id::Stamp) -> String {
    format!("{}:{}:{}:{}:{}", stamp.id.0, stamp.id.1, stamp.size, stamp.modified, stamp.changed)
}

/// Read a file of a project, saying what it was when it was read. Asked
/// with the stamp it had when it was last read, `None` is returned when
/// it is still that file at that moment: nothing is sent again. Asked how
/// large it is before anything of it is read, as the Electron build asks;
/// a file found to have changed while it was read is refused, not shown
/// half old and half new.
pub fn read_local_stamped(root: &Path, rel: &str, known: Option<&str>, language: &str) -> Result<Option<Value>, String> {
    let Ok(relative) = clean_relative(rel, language) else { return Ok(Some(missing_file())) };
    if relative.is_empty() { return Ok(Some(missing_file())) }
    let Ok((full, _)) = local_existing(root, &relative, language) else { return Ok(Some(missing_file())) };
    let Some((_, Some(before))) = crate::file_id::inspect(&full) else { return Ok(Some(missing_file())) };
    let stamp = file_stamp_text(&before);
    if Some(stamp.as_str()) == known { return Ok(None) }
    if !fs::metadata(&full).map(|meta| meta.is_file()).unwrap_or(false) { return Err(translate(language, "不是安全的普通文件", &[] as &[String])) }
    if before.size > limit_for(&relative) {
        let mut file = oversized_file();
        file["fileStamp"] = json!(stamp);
        return Ok(Some(file))
    }
    let bytes = fs::read(&full).map_err(|error| error.to_string())?;
    match crate::file_id::inspect(&full) {
        Some((_, Some(after))) if after == before => {
            let mut file = decode_file_limited(&relative, &bytes);
            file["fileStamp"] = json!(stamp);
            if crate::asset_snapshots::media(&relative) {
                file["assetToken"] = json!(crate::asset_snapshots::stage(&crate::asset_snapshots::local(root), &relative, bytes));
            }
            Ok(Some(file))
        }
        _ => Err(translate(language, "读取版本期间文件已更改", &[] as &[String])),
    }
}

pub fn write_local(root: &Path, rel: &str, text: &str, version: Option<&str>, language: &str) -> Result<Value, String> {
    let relative = clean_relative(rel, language)?;
    if relative.is_empty() || version.is_some_and(|value| !is_version(value)) {
        return Err(translate(language, "请先读取文件再保存", &[] as &[String]));
    }
    let bytes = text.as_bytes();
    if bytes.len() as u64 > DOCUMENT_LIMIT {
        return Err(translate(language, "文件超过 10 MB，无法在内置编辑器中保存", &[] as &[String]));
    }
    if version.is_none() {
        return create_missing(root, &relative, bytes, language);
    }
    let version = version.unwrap();
    let (full, _) = local_existing(root, &relative, language)?;
    let current = fs::read(&full).map_err(|error| error.to_string())?;
    if version_of(&current) != version {
        return Err(translate(language, "文件已被其他程序修改，请重新读取后合并更改", &[] as &[String]));
    }
    if looks_binary(&current) || std::str::from_utf8(&current).is_err() {
        return Err(translate(language, "只能编辑 UTF-8 文本文件", &[] as &[String]));
    }
    let mode = fs::metadata(&full).map(|meta| meta.permissions()).ok();
    let temporary = full.with_file_name(format!(".{}.awb-{}.tmp", full.file_name().and_then(|name| name.to_str()).unwrap_or("file"), crate::random_id()));
    let write_result = (|| -> Result<(), String> {
        {
            let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(|error| error.to_string())?;
            if let Some(mode) = mode.as_ref() {
                let _ = file.set_permissions(mode.clone());
            }
            file.write_all(bytes).map_err(|error| error.to_string())?;
        }
        let again = fs::read(&full).map_err(|error| error.to_string())?;
        if version_of(&again) != version {
            return Err(translate(language, "文件已被其他程序修改，请重新读取后合并更改", &[] as &[String]));
        }
        fs::rename(&temporary, &full).map_err(|error| error.to_string())?;
        Ok(())
    })();
    if temporary.exists() { let _ = fs::remove_file(&temporary); }
    write_result?;
    read_local(root, &relative, language)
}

fn is_version(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn create_missing(root: &Path, rel: &str, bytes: &[u8], language: &str) -> Result<Value, String> {
    let mut parts: Vec<&str> = rel.split('/').filter(|part| !part.is_empty()).collect();
    let name = parts.pop().unwrap_or("");
    validate_entry_name(name, false, language)?;
    let parent_rel = parts.join("/");
    let (parent, _) = local_existing(root, &parent_rel, language)?;
    if !parent.is_dir() {
        return Err(translate(language, "目标不是目录", &[] as &[String]));
    }
    let destination = parent.join(name);
    let temporary = parent.join(format!(".awb-{}.tmp", crate::random_id()));
    let publish = (|| -> Result<(), String> {
        fs::write(&temporary, bytes).map_err(|error| error.to_string())?;
        fs::hard_link(&temporary, &destination).map_err(|error| error.to_string())?;
        Ok(())
    })();
    if temporary.exists() { let _ = fs::remove_file(&temporary); }
    publish?;
    read_local(root, rel, language)
}

pub fn list_tree(root: &Path, rel: &str, ignored: &[String], language: &str) -> Result<Value, String> {
    let (full, relative) = local_existing(root, rel, language)?;
    let mut nodes = Vec::new();
    for entry in fs::read_dir(&full).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let file_type = entry.file_type().map_err(|error| error.to_string())?;
        if file_type.is_symlink() { continue }
        let dir = file_type.is_dir();
        if !dir && !file_type.is_file() { continue }
        let name = entry.file_name().to_string_lossy().into_owned();
        if dir && ignored.iter().any(|rule| rule == &name) { continue }
        let path = if relative == "." { name.clone() } else { format!("{relative}/{name}") };
        nodes.push(json!({ "name": name, "path": path, "dir": dir }));
    }
    nodes.sort_by(|left, right| {
        let left_dir = left["dir"].as_bool().unwrap_or(false);
        let right_dir = right["dir"].as_bool().unwrap_or(false);
        right_dir.cmp(&left_dir).then_with(|| left["name"].as_str().unwrap_or("").cmp(right["name"].as_str().unwrap_or("")))
    });
    Ok(Value::Array(nodes))
}

pub fn create_entry(root: &Path, parent: &str, name: &str, directory: bool, language: &str) -> Result<String, String> {
    let parent = clean_relative(parent, language)?;
    validate_entry_name(name, false, language)?;
    let relative = if parent.is_empty() { name.to_string() } else { format!("{parent}/{name}") };
    let (base, _) = local_existing(root, &parent, language)?;
    if !base.is_dir() {
        return Err(translate(language, "目标不是目录", &[] as &[String]));
    }
    let destination = base.join(name);
    if directory {
        fs::create_dir(&destination).map_err(|error| error.to_string())?;
    } else {
        fs::OpenOptions::new().write(true).create_new(true).open(&destination).map_err(|error| error.to_string())?;
    }
    Ok(relative)
}

pub fn rename_entry(root: &Path, rel: &str, name: &str, directory: bool, language: &str) -> Result<String, String> {
    let clean = clean_relative(rel, language)?;
    let parent = clean.rsplit_once('/').map(|(parent, _)| parent.to_string()).unwrap_or_default();
    relocate(root, &clean, &parent, name, directory, language)
}

pub fn move_entry(root: &Path, rel: &str, parent: &str, directory: bool, language: &str) -> Result<String, String> {
    let clean = clean_relative(rel, language)?;
    let name = clean.rsplit_once('/').map(|(_, name)| name).unwrap_or(clean.as_str());
    relocate(root, &clean, parent, name, directory, language)
}

fn relocate(root: &Path, rel: &str, parent: &str, name: &str, directory: bool, language: &str) -> Result<String, String> {
    let rel = clean_relative(rel, language)?;
    if rel.is_empty() { return Err(translate(language, "不能重命名项目根目录", &[] as &[String])); }
    let parent = clean_relative(parent, language)?;
    validate_entry_name(name, false, language)?;
    let next = if parent.is_empty() { name.to_string() } else { format!("{parent}/{name}") };
    if directory && (parent == rel || parent.starts_with(&format!("{rel}/"))) {
        return Err(translate(language, "不能移入自身或子目录", &[] as &[String]));
    }
    if rel == next { return Ok(rel) }
    rename_nofollow(root, &rel, &parent, name, directory, language)?;
    Ok(next)
}

fn rename_nofollow(root: &Path, rel: &str, parent: &str, name: &str, directory: bool, language: &str) -> Result<(), String> {
    let root = canonical_dir(root)?;
    let source_parts: Vec<&str> = rel.split('/').filter(|part| !part.is_empty()).collect();
    let source_name = source_parts.last().copied().unwrap_or("");
    let source_parent_parts = &source_parts[..source_parts.len() - 1];
    let source_parent = DirectoryChain::open(&root, source_parent_parts).map_err(|_| translate(language, "文件类型已更改或路径包含符号链接", &[] as &[String]))?;
    let kind = source_parent.kind(source_name).map_err(|error| error.to_string())?;
    let changed = || translate(language, "文件类型已更改或路径包含符号链接", &[] as &[String]);
    if kind == EntryKind::Link || (directory && kind != EntryKind::Directory) || (!directory && kind != EntryKind::File) {
        return Err(changed());
    }
    let dest_parts: Vec<&str> = parent.split('/').filter(|part| !part.is_empty()).collect();
    let dest_parent = DirectoryChain::open(&root, &dest_parts).map_err(|_| changed())?;
    source_parent.rename(source_name, &dest_parent, name).map_err(|error| error.to_string())
}

pub fn trash_entry(root: &Path, rel: &str, directory: bool, language: &str) -> Result<(), String> {
    let (full, relative) = local_existing(root, rel, language)?;
    if relative == "." { return Err(translate(language, "不能删除项目根目录", &[] as &[String])); }
    let root = canonical_dir(root)?;
    let lexical = root.join(&relative);
    let meta = fs::symlink_metadata(&lexical).map_err(|error| error.to_string())?;
    // Windows paths are case-insensitive; a case difference is not an escape.
    let same = if cfg!(windows) { lexical.to_string_lossy().to_lowercase() == full.to_string_lossy().to_lowercase() } else { lexical == full };
    if !same || meta.file_type().is_symlink() {
        return Err(translate(language, "不能通过符号链接删除项目文件", &[] as &[String]));
    }
    if meta.is_dir() != directory || (!meta.is_dir() && !meta.is_file()) {
        return Err(translate(language, "文件类型已更改，请刷新目录", &[] as &[String]));
    }
    crate::sys::trash(&lexical).map_err(|error| error.to_string())
}

/// What Node calls a failure of the file system, as `error.code` of the
/// Electron build: `EACCES`, `ENOENT`, and so on. It is what is said of a
/// folder that cannot be listed, so it covers what listing a folder meets;
/// a failure it does not know has no name, and the caller says instead that
/// the folder cannot be read. On POSIX an error is its errno already. On
/// Windows the names are libuv's translation of the system's codes, as Node
/// reports them: a folder it may not list is `EPERM` there, and not `EACCES`.
pub fn errno_name(error: &std::io::Error) -> Option<&'static str> {
    let code = error.raw_os_error()?;
    #[cfg(unix)]
    {
        use libc::*;
        Some(match code {
            EACCES => "EACCES", EPERM => "EPERM", ENOENT => "ENOENT", ENOTDIR => "ENOTDIR", ELOOP => "ELOOP", ENAMETOOLONG => "ENAMETOOLONG",
            EBUSY => "EBUSY", EIO => "EIO", EMFILE => "EMFILE", ENFILE => "ENFILE", ENOMEM => "ENOMEM", EROFS => "EROFS", EINTR => "EINTR",
            ETIMEDOUT => "ETIMEDOUT", ENOSPC => "ENOSPC", EDQUOT => "EDQUOT", ESTALE => "ESTALE", EOVERFLOW => "EOVERFLOW", ENOTEMPTY => "ENOTEMPTY",
            _ => return None,
        })
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::*;
        Some(match code as u32 {
            ERROR_ELEVATION_REQUIRED | ERROR_CANT_ACCESS_FILE => "EACCES",
            ERROR_OPERATION_ABORTED => "ECANCELED",
            ERROR_ALREADY_EXISTS | ERROR_FILE_EXISTS => "EEXIST",
            ERROR_LOCK_VIOLATION | ERROR_SHARING_VIOLATION => "EBUSY",
            ERROR_CANT_RESOLVE_FILENAME => "ELOOP",
            ERROR_TOO_MANY_OPEN_FILES => "EMFILE",
            ERROR_BUFFER_OVERFLOW | ERROR_FILENAME_EXCED_RANGE => "ENAMETOOLONG",
            ERROR_BAD_PATHNAME | ERROR_DIRECTORY | ERROR_ENVVAR_NOT_FOUND | ERROR_FILE_NOT_FOUND | ERROR_INVALID_NAME | ERROR_INVALID_DRIVE | ERROR_INVALID_REPARSE_DATA | ERROR_MOD_NOT_FOUND | ERROR_PATH_NOT_FOUND => "ENOENT",
            ERROR_NOT_ENOUGH_MEMORY | ERROR_OUTOFMEMORY => "ENOMEM",
            ERROR_CANNOT_MAKE | ERROR_DISK_FULL | ERROR_EA_TABLE_FULL | ERROR_END_OF_MEDIA | ERROR_HANDLE_DISK_FULL => "ENOSPC",
            ERROR_DIR_NOT_EMPTY => "ENOTEMPTY",
            ERROR_NOT_CONNECTED => "ENOTCONN",
            ERROR_DISK_CORRUPT | ERROR_IO_DEVICE => "EIO",
            ERROR_NOT_SUPPORTED => "ENOTSUP",
            ERROR_ACCESS_DENIED | ERROR_PRIVILEGE_NOT_HELD => "EPERM",
            ERROR_WRITE_PROTECT => "EROFS",
            ERROR_SEM_TIMEOUT => "ETIMEDOUT",
            ERROR_META_EXPANSION_TOO_LONG => "E2BIG",
            _ => return None,
        })
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = code;
        None
    }
}

pub fn check_path(input: &str, language: &str) -> Value {
    let value = input.trim();
    if value.is_empty() { return json!({ "kind": "empty" }) }
    if !is_absolute(value) || value.contains('\0') { return json!({ "kind": "invalid" }) }
    let path = Path::new(value);
    match fs::metadata(path) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => return json!({ "kind": "missing" }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return json!({ "kind": "missing" }),
        Err(error) => return json!({ "kind": "error", "detail": error.to_string() }),
    }
    let inside = std::process::Command::new("git").arg("-C").arg(path).args(["--no-optional-locks", "rev-parse", "--is-inside-work-tree"]).output();
    let Ok(inside) = inside else { return json!({ "kind": "plain" }) };
    if String::from_utf8_lossy(&inside.stdout).trim() != "true" { return json!({ "kind": "plain" }) }
    let branch = std::process::Command::new("git").arg("-C").arg(path).args(["--no-optional-locks", "rev-parse", "--abbrev-ref", "HEAD"]).output().ok()
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string()).unwrap_or_default();
    let _ = language;
    json!({ "kind": "git", "branch": branch })
}

fn is_absolute(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.first() == Some(&b'/') || bytes.first() == Some(&b'\\')
        || (bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'/' | b'\\'))
}

pub fn list_dir(input: &str) -> Value {
    let mut current = input.trim().to_string();
    if current.is_empty() {
        current = crate::sys::home().display().to_string();
    }
    let path = PathBuf::from(&current);
    let mut dirs = Vec::new();
    let read = fs::read_dir(&path);
    let Ok(read) = read else {
        return json!({ "path": current, "parent": parent_of(&current), "dirs": [], "error": "无法读取目录" });
    };
    for entry in read.flatten() {
        let Ok(file_type) = entry.file_type() else { continue };
        if !file_type.is_dir() || file_type.is_symlink() { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if TREE_DEFAULT_IGNORE.contains(&name.as_str()) { continue }
        dirs.push(json!({ "name": name, "path": entry.path().display().to_string() }));
    }
    dirs.sort_by(|left, right| left["name"].as_str().unwrap_or("").cmp(right["name"].as_str().unwrap_or("")));
    json!({ "path": crate::real_path(&path).unwrap_or(path).display().to_string(), "parent": parent_of(&current), "dirs": dirs })
}

fn parent_of(value: &str) -> Value {
    let path = Path::new(value);
    if path.parent().is_none() || path.parent() == Some(path) { return Value::Null }
    path.parent().map(|parent| json!(parent.display().to_string())).unwrap_or(Value::Null)
}

pub fn count_lines(bytes: &[u8]) -> i64 {
    if bytes.is_empty() || bytes.contains(&0) { return 0 }
    let mut count = bytes.iter().filter(|byte| **byte == b'\n').count() as i64;
    if bytes.last() != Some(&b'\n') { count += 1 }
    count
}

pub fn diff_too_big(before: &str, after: &str) -> bool {
    before.len() + after.len() > MAX_DIFF
}
