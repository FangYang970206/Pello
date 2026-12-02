//! Bounded, short-lived handoff from file read to its first media preview.
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    path::Path,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
struct Asset {
    token: String,
    identity: String,
    path: String,
    bytes: Vec<u8>,
    expires: Instant,
}
fn cache() -> &'static Mutex<VecDeque<Asset>> {
    static CACHE: OnceLock<Mutex<VecDeque<Asset>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(VecDeque::new()))
}
pub fn local(root: &Path) -> String {
    format!(
        "local:{}",
        crate::real_path(root)
            .unwrap_or_else(|_| root.into())
            .display()
    )
}
pub fn remote(host: &Value, root: &str) -> String {
    json!([
        host["id"],
        host["addr"],
        host["port"],
        host["user"],
        host["platform"],
        host["terminalRoute"],
        root
    ])
    .to_string()
}
pub fn media(path: &str) -> bool {
    matches!(
        path.rsplit('.')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "pdf" | "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "ico" | "avif"
    )
}
pub fn stage(identity: &str, path: &str, bytes: Vec<u8>) -> String {
    let mut all = cache().lock().expect("assets");
    all.retain(|a| a.expires > Instant::now());
    while !all.is_empty()
        && (all.len() >= 32
            || all.iter().map(|a| a.bytes.len()).sum::<usize>() + bytes.len() > 48_000_000)
    {
        all.pop_front();
    }
    let token = crate::random_id();
    all.push_back(Asset {
        token: token.clone(),
        identity: identity.into(),
        path: path.into(),
        bytes,
        expires: Instant::now() + Duration::from_secs(30),
    });
    token
}
pub fn take(identity: &str, path: &str, token: Option<&str>, consume: bool) -> Option<Vec<u8>> {
    let mut all = cache().lock().expect("assets");
    all.retain(|a| a.expires > Instant::now());
    let at = all.iter().position(|a| {
        Some(a.token.as_str()) == token && a.identity == identity && a.path == path
    })?;
    if consume {
        all.remove(at).map(|a| a.bytes)
    } else {
        Some(all[at].bytes.clone())
    }
}
