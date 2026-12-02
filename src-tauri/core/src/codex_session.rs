//! Allocate and name a native Codex thread without sending a model request.
use crate::{i18n::translate, redactor::Redactor, ssh};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    path::Path,
    process::{Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};
struct Transport {
    input: Box<dyn Write + Send>,
    output: Option<Box<dyn Read + Send>>,
    stop: Option<Box<dyn FnOnce() + Send>>,
}
impl Drop for Transport {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            stop();
        }
    }
}
fn process(mut command: Command) -> Result<Transport, String> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = crate::sys::hidden(&mut command)
        .spawn()
        .map_err(|e| e.to_string())?;
    let input = child.stdin.take().ok_or("Codex input unavailable")?;
    let output = child.stdout.take().ok_or("Codex output unavailable")?;
    Ok(Transport {
        input: Box::new(input),
        output: Some(Box::new(output)),
        stop: Some(Box::new(move || {
            let _ = child.kill();
            let _ = child.wait();
        })),
    })
}
pub fn create_thread(
    data: &Path,
    cwd: &str,
    host: Option<&Value>,
    env: &[(String, String)],
    secrets: Vec<String>,
    language: &str,
) -> Result<String, String> {
    let t = |s| translate(language, s, &[] as &[String]);
    let mut waiting = false;
    let mut transport = if let Some(host) = host {
        waiting = !env.is_empty();
        let windows = host["platform"] == "windows";
        let receive = if !waiting {
            String::new()
        } else if windows {
            include_str!("../programs/receive-env.ps1").replace("$secure = Read-Host -AsSecureString\n  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)\n  try { $line = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }\n  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }","$line = [Console]::ReadLine()").replace("[Console]::Write(([char]27).ToString()+\"]777;awb;environment\"+([char]7))","")
        } else {
            include_str!("../programs/receive-env.sh")
                .replace("stty -echo; printf '\\033]777;awb;environment\\007'", "")
                .replace("stty echo", "")
        };
        let script = if windows {
            format!(
                "{receive}\nSet-Location -LiteralPath {}; codex --no-daemon app-server",
                ssh::ps_quote(cwd)
            )
        } else {
            format!("[ ! -f ~/.bashrc ] || source ~/.bashrc\n{receive}\ncd -- {} && exec codex --no-daemon app-server",ssh::bash_quote(cwd))
        };
        let args = if windows {
            vec![
                "powershell.exe".into(),
                "-NoProfile".into(),
                "-Command".into(),
                script,
            ]
        } else {
            vec!["bash".into(), "-lc".into(), script]
        };
        let command = ssh::remote_command(if windows { "windows" } else { "linux" }, &args);
        if host["auth"] == "password" {
            let remote = ssh::open_rpc_command(data, host, &command, language)?;
            Transport {
                input: remote.input,
                output: Some(remote.output),
                stop: Some(remote.stop),
            }
        } else {
            let mut child = Command::new(ssh::ssh_program());
            child
                .args(ssh::ssh_batch_args(host))
                .arg(ssh::routed_command(host, &command));
            process(child)?
        }
    } else {
        let program = std::env::var_os("AWB_CODEX_BIN").unwrap_or_else(|| {
            if cfg!(windows) {
                "codex.exe".into()
            } else {
                "codex".into()
            }
        });
        let mut child = Command::new(program);
        child
            .args(["--no-daemon", "app-server"])
            .current_dir(cwd)
            .envs(env.iter().map(|(k, v)| (k, v)))
            .env("CODEX_INTERNAL_ORIGINATOR_OVERRIDE", "pello");
        process(child)?
    };
    let (sender, receiver) = mpsc::sync_channel::<Vec<u8>>(16);
    let mut output = transport.output.take().unwrap();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match output.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if sender.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });
    let send = |transport: &mut Transport, message: Value| -> Result<(), String> {
        transport
            .input
            .write_all(format!("{message}\n").as_bytes())
            .map_err(|e| e.to_string())
    };
    let initialize = || json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"pello","version":"0.1"}}});
    if waiting {
        use base64::Engine;
        let mut bytes = Vec::new();
        for (k, v) in env {
            bytes.extend_from_slice(k.as_bytes());
            bytes.push(b'=');
            bytes.extend_from_slice(v.as_bytes());
            bytes.push(0);
        }
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        let chunks = encoded
            .as_bytes()
            .chunks(512)
            .map(|s| std::str::from_utf8(s).unwrap())
            .collect::<Vec<_>>()
            .join("\n");
        transport
            .input
            .write_all(format!("{chunks}\n.\n").as_bytes())
            .map_err(|e| e.to_string())?;
    } else {
        send(&mut transport, initialize())?;
    }
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut pending = Vec::new();
    let mut total = 0;
    let mut thread = String::new();
    let redactor = Redactor::new(secrets);
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let chunk = receiver
            .recv_timeout(remaining)
            .map_err(|error| match error {
                mpsc::RecvTimeoutError::Timeout => {
                    t("无法创建 Codex 原生会话，请检查 CLI 版本与连接")
                }
                _ => t("Codex 在创建会话前退出"),
            })?;
        total += chunk.len();
        if total > 2_000_000 {
            return Err(t("Codex 会话响应过大"));
        }
        pending.extend_from_slice(&chunk);
        if waiting {
            let marker = b"\x1b]777;awb;environment-applied\x07";
            let Some(at) = pending.windows(marker.len()).position(|s| s == marker) else {
                continue;
            };
            pending.drain(..at + marker.len());
            waiting = false;
            send(&mut transport, initialize())?;
        }
        while let Some(end) = pending.iter().position(|b| *b == b'\n') {
            let line = pending.drain(..=end).collect::<Vec<_>>();
            let Ok(value) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            let id = value["id"].as_i64().unwrap_or(0);
            if ![1, 2, 3].contains(&id) {
                continue;
            }
            if value.get("error").is_some_and(|v| !v.is_null()) {
                return Err(redactor.complete(
                    value["error"]["message"]
                        .as_str()
                        .unwrap_or(&t("Codex 会话初始化失败")),
                ));
            }
            match id {
                1 => {
                    send(&mut transport, json!({"method":"initialized"}))?;
                    send(
                        &mut transport,
                        json!({"id":2,"method":"thread/start","params":{"cwd":cwd,"persistExtendedHistory":true}}),
                    )?;
                }
                2 => {
                    let id = value["result"]["thread"]["id"]
                        .as_str()
                        .filter(|s| {
                            !s.is_empty()
                                && s.len() <= 160
                                && s.chars()
                                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                        })
                        .ok_or_else(|| t("Codex 未返回有效会话 ID"))?;
                    thread = id.into();
                    send(
                        &mut transport,
                        json!({"id":3,"method":"thread/name/set","params":{"threadId":id,"name":"Pello"}}),
                    )?;
                }
                3 => {
                    return if thread.is_empty() {
                        Err(t("Codex 未返回有效会话 ID"))
                    } else {
                        Ok(thread)
                    }
                }
                _ => {}
            }
        }
    }
}
