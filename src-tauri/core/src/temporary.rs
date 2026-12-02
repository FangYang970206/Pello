//! Temporary session root in `pello.config.json`, then a UUID directory with AGENTS.md.

use crate::i18n::translate;
use crate::random_id;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub fn read_directory(config: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(config).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let path = value["temporarySessionsDirectory"].as_str()?;
    Path::new(path).is_absolute().then(|| PathBuf::from(path))
}

pub fn resolve_directory(configured: Option<&Path>, language: &str) -> Result<PathBuf, String> {
    let Some(configured) = configured else {
        return Err(translate(language, "请选择临时会话的绝对目录", &[] as &[String]));
    };
    let text = configured.to_string_lossy();
    if !configured.is_absolute() || text.contains('\0') {
        return Err(translate(language, "请选择临时会话的绝对目录", &[] as &[String]));
    }
    fs::create_dir_all(configured).map_err(|error| error.to_string())?;
    let base = crate::real_path(configured).map_err(|error| error.to_string())?;
    if !base.is_dir() {
        return Err(translate(language, "临时会话路径必须是文件夹", &[] as &[String]));
    }
    Ok(base)
}

pub fn write_directory(config: &Path, root: &Path, language: &str) -> Result<PathBuf, String> {
    let base = resolve_directory(Some(root), language)?;
    let mut current = json!({});
    if config.exists() {
        let text = fs::read_to_string(config).map_err(|_| translate(language, "配置文件无法读取：{{0}}", &[config.display().to_string()]))?;
        current = serde_json::from_str(&text).map_err(|_| translate(language, "配置文件无法读取：{{0}}", &[config.display().to_string()]))?;
        if !current.is_object() {
            return Err(translate(language, "配置文件格式无效：{{0}}", &[config.display().to_string()]));
        }
    }
    current["temporarySessionsDirectory"] = json!(base.display().to_string());
    if let Some(parent) = config.parent() {
        fs::create_dir_all(parent).map_err(|_| save_error(language, config))?;
    }
    let staged = config.with_extension(format!("{}.tmp", random_id()));
    let write = (|| -> Result<(), String> {
        fs::OpenOptions::new().write(true).create_new(true).open(&staged).map_err(|error| error.to_string())?;
        fs::write(&staged, serde_json::to_string_pretty(&current).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
        fs::rename(&staged, config).map_err(|error| error.to_string())?;
        Ok(())
    })();
    if staged.exists() { let _ = fs::remove_file(&staged); }
    write.map_err(|_| save_error(language, config))?;
    Ok(base)
}

fn save_error(language: &str, config: &Path) -> String {
    let directory = config.parent().unwrap_or(config).display().to_string();
    translate(language, "无法保存临时会话目录。请确认 Pello 安装目录可写：{{0}}", &[directory])
}

pub fn agents_markdown(directory: &Path) -> String {
    format!("# 临时会话工作范围\n\n本次临时会话的工作目录为\n\n`{}`\n\n所有临时文件、下载内容、中间产物、脚本、日志和生成的输出必须保存在此 UUID 目录内部，按用途分门别类存放，例如 tmp/、scripts/、logs/、outputs/。不得将文件或输出写到此目录之外，也不得使用其他项目或系统临时目录存放本会话产物。引用外部资料时保持只读；需要修改时先复制到此目录。清理操作也仅限本目录内部。\n", directory.display())
}

static CONFIG_WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn read_host_directory(config: &Path, host: &Value) -> Option<String> {
    let value: Value = serde_json::from_slice(&fs::read(config).ok()?).ok()?;
    let id = host["id"].as_str()?;
    let path = if id == "local" { &value["temporarySessionsDirectory"] } else { &value["remoteTemporarySessionsDirectories"][id] }.as_str()?;
    absolute(path, host).then(|| path.to_string())
}

fn absolute(path: &str, host: &Value) -> bool {
    !path.contains('\0') && if host["id"] == "local" { Path::new(path).is_absolute() }
    else if host["platform"] == "windows" { crate::templates::resource_path(path, true, "zh-CN").is_ok() }
    else { path.starts_with('/') }
}

pub fn prepare_host_directory(data: &Path, host: &Value, root: &str, id: Option<&str>, language: &str) -> Result<String, String> {
    if !absolute(root, host) { return Err(translate(language, "请选择临时会话的绝对目录", &[] as &[String])) }
    if host["id"] == "local" {
        let base = resolve_directory(Some(Path::new(root)), language)?;
        let Some(id) = id else { return Ok(base.display().to_string()) };
        let directory = base.join(id);
        fs::create_dir(&directory).map_err(|error| error.to_string())?;
        let write = (|| -> Result<(), std::io::Error> {
            use std::io::Write;
            fs::OpenOptions::new().write(true).create_new(true).open(directory.join("AGENTS.md"))?.write_all(agents_markdown(&directory).as_bytes())?;
            fs::OpenOptions::new().write(true).create_new(true).open(directory.join("CLAUDE.md"))?.write_all(b"@AGENTS.md\n")?;
            Ok(())
        })();
        if let Err(error) = write { let _ = fs::remove_dir_all(&directory); return Err(error.to_string()) }
        return Ok(directory.display().to_string());
    }
    let windows = host["platform"] == "windows";
    let script = if windows { include_str!("../programs/temporary.ps1") } else { include_str!("../programs/temporary.py") };
    let command = if windows {
        format!("powershell.exe -NoProfile -EncodedCommand {}", crate::ssh::encode_utf16_le_base64(script))
    } else { crate::ssh::remote_command("linux", &["python3".to_string(), "-c".to_string(), script.to_string()]) };
    let input = json!({"root": root, "id": id, "instructions": agents_markdown(Path::new("{{DIRECTORY}}")), "folderError": translate(language, "临时会话路径必须是文件夹", &[] as &[String])}).to_string();
    let output = crate::ssh::exec_command(data, host, &command, Some(input.as_bytes()), language)?;
    let result: Value = serde_json::from_str(output.trim()).map_err(|error| error.to_string())?;
    result.as_str().filter(|value| !value.is_empty() && absolute(value, host)).map(str::to_string)
        .ok_or_else(|| translate(language, "临时会话路径必须是文件夹", &[] as &[String]))
}

pub fn write_host_directory(config: &Path, data: &Path, host: &Value, root: &str, language: &str) -> Result<String, String> {
    let base = prepare_host_directory(data, host, root.trim(), None, language)?;
    let _lock = CONFIG_WRITE.lock().expect("temporary config");
    let mut current = if config.exists() {
        serde_json::from_slice::<Value>(&fs::read(config).map_err(|_| translate(language, "配置文件无法读取：{{0}}", &[config.display().to_string()]))?)
            .map_err(|_| translate(language, "配置文件无法读取：{{0}}", &[config.display().to_string()]))?
    } else { json!({}) };
    if !current.is_object() { return Err(translate(language, "配置文件格式无效：{{0}}", &[config.display().to_string()])) }
    if host["id"] == "local" { current["temporarySessionsDirectory"] = json!(base); }
    else {
        if !current["remoteTemporarySessionsDirectories"].is_object() { current["remoteTemporarySessionsDirectories"] = json!({}); }
        current["remoteTemporarySessionsDirectories"][host["id"].as_str().unwrap_or("")] = json!(base);
    }
    if let Some(parent) = config.parent() { fs::create_dir_all(parent).map_err(|_| save_error(language, config))?; }
    let staged = config.with_extension(format!("{}.tmp", random_id()));
    let write = (|| -> Result<(), std::io::Error> {
        use std::io::Write;
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&staged)?;
        file.write_all(serde_json::to_string_pretty(&current).unwrap().as_bytes())?;
        file.sync_all()?;
        fs::rename(&staged, config)
    })();
    let _ = fs::remove_file(&staged);
    write.map_err(|_| save_error(language, config))?;
    Ok(base)
}
