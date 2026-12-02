//! Stable GitHub releases, explicit download and installation, installation-local cache.
use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha512};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
const STARTUP_MS: u64 = 15_000;
const INTERVAL_MS: u64 = 6 * 60 * 60 * 1000;
const RELEASE_API: &str = "https://api.github.com/repos/FangYang970206/Pello/releases/latest";

#[derive(Clone)]
struct Release {
    tauri: bool,
    version: String,
    name: String,
    size: Option<u64>,
    hash: Option<String>,
    source: Source,
}
#[derive(Clone)]
enum Source {
    Local(PathBuf),
    Remote(String),
}
pub struct Service {
    state: Value,
    enabled: bool,
    now: u64,
    next_check: Option<u64>,
    automatic_checks: u64,
    release: Option<Release>,
    downloaded: Option<PathBuf>,
}
impl Service {
    pub fn new(enabled: bool) -> Self {
        let supported = supported();
        Self {
            state: json!({"phase": if supported {"idle"} else {"unsupported"}}),
            enabled,
            now: 0,
            next_check: (enabled && supported).then_some(STARTUP_MS),
            automatic_checks: 0,
            release: None,
            downloaded: None,
        }
    }
    pub fn state(&self) -> Value {
        self.state.clone()
    }
    pub fn automatic_checks(&self) -> u64 {
        self.automatic_checks
    }
    pub fn installs_on_quit(&self) -> bool {
        false
    }
    pub fn set_enabled(&mut self, enabled: bool) {
        if self.enabled == enabled {
            return;
        }
        self.enabled = enabled;
        self.next_check = (enabled && supported()).then(|| self.now.saturating_add(STARTUP_MS));
    }
    pub fn poll(&mut self, now: u64) -> bool {
        self.now = now;
        let Some(due) = self.next_check else {
            return false;
        };
        if !self.enabled || now < due {
            return false;
        }
        self.automatic_checks += 1;
        self.next_check = Some(now.saturating_add(INTERVAL_MS));
        self.check();
        true
    }
    pub fn check(&mut self) -> Value {
        if !supported() {
            self.state = json!({"phase":"unsupported"});
            return self.state();
        }
        if matches!(
            self.state["phase"].as_str(),
            Some("downloaded" | "downloading" | "installing")
        ) {
            return self.state();
        }
        self.state = json!({"phase":"checking"});
        match read_release() {
            Ok(Some(release)) => {
                self.state = json!({"phase":"available","version":release.version});
                self.release = Some(release);
            }
            Ok(None) => {
                self.state = json!({"phase":"current"});
                self.release = None;
            }
            Err(_) => self.state = json!({"phase":"error","failed":"check"}),
        }
        self.state()
    }
    pub fn begin_download(&mut self) -> Value {
        if self.state["phase"] != "available"
            && !(self.state["phase"] == "error" && self.state["failed"] == "download")
        {
            return self.state();
        }
        self.state = json!({"phase":"downloading","version":self.state["version"],"percent":0});
        self.state()
    }
    pub fn finish_download(&mut self, data: &Path) -> Value {
        self.finish_download_with(data, |_| {})
    }
    pub fn finish_download_with(&mut self, data: &Path, progress: impl Fn(u64)) -> Value {
        if self.state["phase"] != "downloading" {
            return self.state();
        }
        let version = self.state["version"].clone();
        let result = self
            .release
            .as_ref()
            .ok_or_else(|| "Missing release metadata".to_string())
            .and_then(|release| download(release, data, progress));
        match result {
            Ok(path) => {
                self.downloaded = Some(path);
                self.state = json!({"phase":"downloaded","version":version});
            }
            Err(error) => {
                self.state =
                    json!({"phase":"error","failed":"download","version":version,"error":error})
            }
        }
        self.state()
    }
    pub fn install(&mut self, data: &Path, dirty: bool) -> bool {
        if self.state["phase"] != "downloaded"
            && !(self.state["phase"] == "error" && self.state["failed"] == "install")
        {
            return false;
        }
        if dirty {
            self.state = json!({"phase":"downloaded","version":self.state["version"]});
            return false;
        }
        let Some(path) = &self.downloaded else {
            return false;
        };
        self.state = json!({"phase":"installing","version":self.state["version"]});
        let _ = fs::create_dir_all(data.join("updates"));
        let _ = fs::write(
            data.join("updates/install-requested"),
            path.to_string_lossy().as_bytes(),
        );
        true
    }
    pub fn installer_arguments(&self, installation:&Path)->Vec<String> {
        let mut args=if self.release.as_ref().is_some_and(|release|release.tauri) {vec!["/UPDATE".into(),"/P".into(),"/R".into()]} else {vec!["--updated".into(),"--force-run".into()]};
        args.push(format!("/D={}",installation.display()));args
    }
    pub fn installer(&self) -> Option<PathBuf> {
        self.downloaded.clone()
    }
    pub fn fail_install(&mut self) {
        self.state = json!({"phase":"error","failed":"install","version":self.state["version"]});
    }
}
fn supported() -> bool {
    std::env::var_os("AWB_UPDATE_FEED").is_some() || (cfg!(windows) && !cfg!(debug_assertions))
}
fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .user_agent(concat!("Pello/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| e.to_string())
}
fn safe_name(name: &str) -> bool {
    !name.is_empty() && !name.contains(['/', '\\', '\0']) && !name.contains("..")
}
fn current_version() -> String {
    std::env::var("AWB_APP_VERSION").unwrap_or_else(|_| env!("CARGO_PKG_VERSION").into())
}
fn newer(found: &str, current: &str) -> bool {
    match (
        semver::Version::parse(found),
        semver::Version::parse(current),
    ) {
        (Ok(a), Ok(b)) => a.pre.is_empty() && a > b,
        _ => false,
    }
}
fn metadata(
    text: &str,
    source: impl Fn(&str) -> Result<Source, String>,
    strict: bool,
) -> Result<Option<Release>, String> {
    let value: serde_yaml::Value = serde_yaml::from_str(text).map_err(|e| e.to_string())?;
    let version = value["version"]
        .as_str()
        .ok_or("Missing release version")?
        .to_string();
    if !newer(&version, &current_version()) {
        return Ok(None);
    }
    let file = value["files"]
        .as_sequence()
        .and_then(|files| files.first())
        .unwrap_or(&value);
    let name = value["path"]
        .as_str()
        .or_else(|| file["url"].as_str())
        .ok_or("Missing installer path")?
        .to_string();
    if !safe_name(&name) || (strict && !name.to_ascii_lowercase().ends_with(".exe")) {
        return Err("Invalid installer path".into());
    }
    let size = file["size"].as_u64().or_else(|| value["size"].as_u64());
    let hash = file["sha512"]
        .as_str()
        .or_else(|| value["sha512"].as_str())
        .map(str::to_string);
    if strict
        && (size.is_none_or(|size| size == 0)
            || hash.as_ref().is_none_or(|hash| {
                base64::engine::general_purpose::STANDARD
                    .decode(hash)
                    .map_or(true, |b| b.len() != 64)
            }))
    {
        return Err("Missing installer integrity metadata".into());
    }
    Ok(Some(Release {
        tauri: value["pelloRuntime"].as_str() == Some("tauri"),
        version,
        name: name.clone(),
        size,
        hash,
        source: source(&name)?,
    }))
}
fn read_release() -> Result<Option<Release>, String> {
    if let Some(feed) = std::env::var_os("AWB_UPDATE_FEED") {
        let folder = PathBuf::from(feed);
        let text = fs::read_to_string(folder.join("latest.yml")).map_err(|e| e.to_string())?;
        return metadata(&text, |name| Ok(Source::Local(folder.join(name))), false);
    }
    let client = client()?;
    let response: Value = client
        .get(RELEASE_API)
        .timeout(Duration::from_secs(20))
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.json())
        .map_err(|e| e.to_string())?;
    if response["draft"] == true || response["prerelease"] == true {
        return Ok(None);
    }
    let assets = response["assets"]
        .as_array()
        .ok_or("Missing release assets")?;
    let url = |name: &str| {
        assets
            .iter()
            .find(|asset| asset["name"] == name)
            .and_then(|asset| asset["browser_download_url"].as_str())
            .filter(|url| {
                url.starts_with("https://github.com/FangYang970206/Pello/releases/download/")
            })
            .map(str::to_string)
            .ok_or_else(|| "Missing release asset".to_string())
    };
    let text = client
        .get(url("latest.yml")?)
        .timeout(Duration::from_secs(20))
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.text())
        .map_err(|e| e.to_string())?;
    if text.len() > 1_000_000 {
        return Err("Release manifest is too large".into());
    }
    let release = metadata(&text, |name| url(name).map(Source::Remote), true)?;
    if let Some(release) = &release {
        if response["tag_name"]
            .as_str()
            .map(|s| s.trim_start_matches('v'))
            != Some(release.version.as_str())
        {
            return Err("Release version mismatch".into());
        }
    }
    Ok(release)
}
fn download(release: &Release, data: &Path, progress: impl Fn(u64)) -> Result<PathBuf, String> {
    let directory = data.join("updates");
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let path = directory.join(&release.name);
    let staged = directory.join(format!("{}.{}.part", release.name, crate::random_id()));
    let result = (|| -> Result<(), String> {
        let mut input: Box<dyn Read> = match &release.source {
            Source::Local(source) => Box::new(fs::File::open(source).map_err(|e| e.to_string())?),
            Source::Remote(url) => Box::new(
                client()?
                    .get(url)
                    .send()
                    .and_then(|r| r.error_for_status())
                    .map_err(|e| e.to_string())?,
            ),
        };
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staged)
            .map_err(|e| e.to_string())?;
        let mut hash = Sha512::new();
        let mut count = 0u64;
        let mut buffer = [0u8; 128 * 1024];
        let mut last = 0;
        loop {
            let read = input.read(&mut buffer).map_err(|e| e.to_string())?;
            if read == 0 {
                break;
            }
            count = count.checked_add(read as u64).ok_or("size mismatch")?;
            if count > release.size.unwrap_or(2_000_000_000) {
                return Err("size mismatch".into());
            }
            hash.update(&buffer[..read]);
            file.write_all(&buffer[..read]).map_err(|e| e.to_string())?;
            let percent = release
                .size
                .map(|size| count.saturating_mul(100) / size.max(1))
                .unwrap_or(0)
                .min(99);
            if percent != last {
                last = percent;
                progress(percent);
            }
        }
        if release.size.is_some_and(|size| size != count) {
            return Err("size mismatch".into());
        }
        if release.hash.as_ref().is_some_and(|expected| {
            *expected != base64::engine::general_purpose::STANDARD.encode(hash.finalize())
        }) {
            return Err("sha512 checksum mismatch".into());
        }
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        fs::rename(&staged, &path).map_err(|e| e.to_string())?;
        progress(100);
        Ok(())
    })();
    let _ = fs::remove_file(&staged);
    result?;
    if let Source::Local(source) = &release.source {
        let blockmap = source.with_file_name(format!("{}.blockmap", release.name));
        if blockmap.is_file() {
            fs::copy(
                blockmap,
                directory.join(format!("{}.blockmap", release.name)),
            )
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(path)
}
