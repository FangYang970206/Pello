//! Repository-aware mutations shared by local and SSH workspaces.
use crate::{files, git, i18n::translate, ssh};
use serde_json::{json, Value};
use std::path::Path;

#[derive(Clone)]
pub struct Target<'a> {
    pub data: &'a Path,
    pub host: Option<&'a Value>,
    pub root: String,
    pub language: &'a str,
}
impl<'a> Target<'a> {
    pub fn run(&self, args: &[&str]) -> Result<String, String> {
        match self.host {
            Some(host) => git::git_remote(self.data, host, &self.root, args, self.language),
            None => git::git(Path::new(&self.root), args),
        }
    }
    fn error(&self, text: &str) -> String {
        translate(self.language, text, &[] as &[String])
    }
    fn windows(&self) -> bool {
        self.host
            .map(|host| host["platform"] == "windows")
            .unwrap_or(cfg!(windows))
    }
    fn join(&self, relative: &str) -> String {
        format!("{}/{}", self.root.trim_end_matches(['/', '\\']), relative)
    }
    fn read(&self, relative: &str) -> Result<Value, String> {
        match self.host {
            Some(host) => git::read_remote(self.data, host, &self.root, relative, self.language),
            None => files::read_local(Path::new(&self.root), relative, self.language),
        }
    }
    fn write(&self, relative: &str, text: &str, version: Option<&str>) -> Result<Value, String> {
        match self.host {
            Some(host) => git::write_remote(
                self.data,
                host,
                &self.root,
                relative,
                text,
                version,
                self.language,
            ),
            None => files::write_local(
                Path::new(&self.root),
                relative,
                text,
                version,
                self.language,
            ),
        }
    }
    fn owner(&self, relative: &str) -> Result<(Self, String), String> {
        let relative = files::clean_relative(relative, self.language)?;
        if relative.is_empty() {
            return Err(self.error("路径超出 Git 仓库"));
        }
        let (root, mut parent) = if let Some(host) = self.host {
            let windows = self.windows();
            let script = if windows {
                include_str!("../programs/git-parent.ps1")
            } else {
                include_str!("../programs/git-parent.py")
            };
            let command = if windows {
                format!(
                    "powershell.exe -NoProfile -EncodedCommand {}",
                    ssh::encode_utf16_le_base64(script)
                )
            } else {
                ssh::remote_command("linux", &["python3".into(), "-c".into(), script.into()])
            };
            let request = json!({"root": self.root, "relative": relative, "error": self.error("路径超出项目目录")}).to_string();
            let output = ssh::exec_command(
                self.data,
                host,
                &command,
                Some(request.as_bytes()),
                self.language,
            )?;
            let result: Value =
                serde_json::from_str(output.trim()).map_err(|error| error.to_string())?;
            (
                result["root"]
                    .as_str()
                    .ok_or_else(|| self.error("路径超出项目目录"))?
                    .to_string(),
                result["parent"]
                    .as_str()
                    .ok_or_else(|| self.error("路径超出项目目录"))?
                    .to_string(),
            )
        } else {
            let root =
                crate::real_path(Path::new(&self.root)).map_err(|error| error.to_string())?;
            let mut parent = root.join(&relative).parent().unwrap_or(&root).to_path_buf();
            while !parent.exists() && parent != root {
                parent.pop();
            }
            let real_parent = crate::real_path(&parent).map_err(|error| error.to_string())?;
            if !real_parent.starts_with(&root) {
                return Err(self.error("路径超出项目目录"));
            }
            (
                root.to_string_lossy().to_string(),
                real_parent.to_string_lossy().to_string(),
            )
        };
        let absolute = format!("{}/{}", root.trim_end_matches(['/', '\\']), relative);
        loop {
            let at = Self {
                root: parent.clone(),
                ..self.clone()
            };
            if let Ok(repo) = at.run(&["rev-parse", "--show-toplevel"]) {
                let repo = repo.trim().to_string();
                let relative = within(&repo, &absolute, self.windows())
                    .ok_or_else(|| self.error("路径超出 Git 仓库"))?;
                if relative.is_empty() {
                    return Err(self.error("路径超出 Git 仓库"));
                }
                return Ok((
                    Self {
                        root: repo,
                        ..self.clone()
                    },
                    relative,
                ));
            }
            if equal_path(&parent, &root, self.windows()) {
                return Err(self.error("路径超出 Git 仓库"));
            }
            parent = parent_path(&parent);
            if within(&root, &parent, self.windows()).is_none() {
                return Err(self.error("路径超出 Git 仓库"));
            }
        }
    }

    pub fn diff(&self, relative: &str, untracked: bool) -> Result<Value, String> {
        let relative = files::clean_relative(relative, self.language)?;
        let (owner, path) = self.owner(&relative)?;
        let before = if untracked {
            String::new()
        } else {
            owner
                .run(&["show", &format!("HEAD:{path}")])
                .unwrap_or_default()
        };
        let work = self.read(&relative)?;
        if work["tooBig"] == true {
            return Ok(
                json!({"path": relative, "st": if untracked {"A"} else {"M"}, "before": "", "after": "", "binary": false, "tooBig": true}),
            );
        }
        Ok(git::diff_body(&relative, untracked, &work, before))
    }

    pub fn discard(&self, relative: &str, untracked: bool) -> Result<(), String> {
        let relative = files::clean_relative(relative, self.language)?;
        let (owner, path) = self.owner(&relative)?;
        let status = owner.run(&[
            "--literal-pathspecs",
            "status",
            "--porcelain=v1",
            "-z",
            "-uall",
            "-b",
            "--no-renames",
            "--",
            &path,
        ])?;
        let entries = git::parse_status(&status);
        let entry = entries
            .iter()
            .find(|entry| entry.path == path)
            .filter(|entry| entry.untracked == untracked)
            .ok_or_else(|| self.error("Git 状态已更改，请刷新后重试"))?;
        if untracked {
            if let Some(host) = self.host {
                let script = ssh::remove_remote_script(
                    host["platform"].as_str().unwrap_or("linux"),
                    &self.root,
                    &relative,
                    false,
                    self.language,
                )?;
                ssh::run(self.data, host, &script, None, self.language)?;
            } else {
                let root =
                    crate::real_path(Path::new(&self.root)).map_err(|error| error.to_string())?;
                let absolute = root.join(&relative);
                let parent = crate::real_path(absolute.parent().unwrap_or(&root))
                    .map_err(|error| error.to_string())?;
                if !parent.starts_with(&root) {
                    return Err(self.error("路径超出项目目录"));
                }
                std::fs::remove_file(absolute).map_err(|error| error.to_string())?;
            }
            return Ok(());
        }
        let mut paths = vec![path.clone()];
        if entry.status == "A" || entry.staged_addition {
            if status.starts_with("## No commits yet on ")
                || status.starts_with("## Initial commit on ")
            {
                owner.run(&["--literal-pathspecs", "rm", "-f", "--", &path])?;
                return Ok(());
            }
            let renamed = owner.run(&["status", "--porcelain=v1", "-z", "-uno", "--renames"])?;
            if let Some(previous) = git::parse_status(&renamed)
                .iter()
                .find(|entry| entry.path == path)
                .and_then(|entry| entry.previous_path.as_ref())
            {
                let original = owner.join(previous);
                if within(&self.root, &original, self.windows()).is_none() {
                    return Err(self.error("路径超出项目目录"));
                }
                paths.push(previous.clone());
            }
        }
        let mut args = vec![
            "--literal-pathspecs",
            "restore",
            "--source=HEAD",
            "--worktree",
            "--staged",
            "--",
        ];
        args.extend(paths.iter().map(String::as_str));
        owner.run(&args)?;
        Ok(())
    }

    pub fn ignore(&self, relative: &str, directory: bool, repository: &str) -> Result<(), String> {
        let relative = files::clean_relative(relative, self.language)?;
        let repository = files::clean_relative(repository, self.language)?;
        if relative.is_empty()
            || relative.contains(['\r', '\n'])
            || (!repository.is_empty() && !relative.starts_with(&format!("{repository}/")))
        {
            return Err(self.error("无法将此路径加入 .gitignore"));
        }
        let (owner, path) = self.owner(&relative)?;
        let scope = if repository.is_empty() {
            self.root.clone()
        } else {
            self.join(&repository)
        };
        let in_repo = within(&owner.root, &scope, self.windows())
            .ok_or_else(|| self.error("路径超出 Git 仓库"))?;
        if !repository.is_empty() && !in_repo.is_empty() {
            return Err(self.error("路径超出 Git 仓库"));
        }
        let name = if repository.is_empty() {
            relative.clone()
        } else {
            relative[repository.len() + 1..].to_string()
        };
        if name.eq_ignore_ascii_case(".gitignore") {
            return Err(self.error("不能忽略用于写入规则的 .gitignore"));
        }
        let mut pattern = String::from("/");
        for c in name.chars() {
            if "\\*?[]".contains(c) {
                pattern.push('\\');
            }
            pattern.push(c);
        }
        if directory {
            pattern.push('/');
        }
        let file = if repository.is_empty() {
            ".gitignore".into()
        } else {
            format!("{repository}/.gitignore")
        };
        let mut args = vec!["--cached", "--ignore-unmatch"];
        if directory {
            args.push("-r");
        }
        args.extend(["--", &path]);
        let mut dry = vec!["--literal-pathspecs", "rm", "--dry-run"];
        dry.extend(args.iter().copied());
        owner.run(&dry)?;
        if self.host.is_none() {
            if std::fs::symlink_metadata(Path::new(&self.root).join(&file))
                .is_ok_and(|meta| meta.file_type().is_symlink())
            {
                return Err(self.error("不支持链接目录"));
            }
        }
        let current = self.read(&file)?;
        if current["binary"] == true || current["tooBig"] == true {
            return Err(self.error("无法编辑 .gitignore，请确认它是可编辑的 UTF-8 文本"));
        }
        let text = current["text"].as_str().unwrap_or("");
        let existing = text.trim_start_matches('\u{feff}');
        let lines: Vec<&str> = existing
            .split('\n')
            .map(|line| line.trim_end_matches('\r'))
            .collect();
        let already = lines
            .iter()
            .rposition(|line| *line == pattern)
            .is_some_and(|at| !lines[at + 1..].iter().any(|line| line.starts_with('!')));
        if !already {
            let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
            let next = format!(
                "{text}{}{pattern}{eol}",
                if !existing.is_empty() && !existing.ends_with('\n') {
                    eol
                } else {
                    ""
                }
            );
            self.write(&file, &next, current["version"].as_str())?;
        }
        owner
            .run(&[
                "check-ignore",
                "--no-index",
                "--quiet",
                "--",
                &format!("./{path}{}", if directory { "/" } else { "" }),
            ])
            .map_err(|_| {
                self.error("已写入 .gitignore，但 Git 未应用此规则。请检查更靠近该路径的忽略规则。")
            })?;
        let mut remove = vec!["--literal-pathspecs", "rm"];
        remove.extend(args);
        owner.run(&remove).map_err(|error| {
            format!(
                "{} {error}",
                self.error("已写入 .gitignore，但未能从索引移除，请重试。")
            )
        })?;
        Ok(())
    }
}
fn equal_path(a: &str, b: &str, windows: bool) -> bool {
    let a = a.replace('\\', "/");
    let b = b.replace('\\', "/");
    if windows {
        a.eq_ignore_ascii_case(&b)
    } else {
        a == b
    }
}
fn within(root: &str, path: &str, windows: bool) -> Option<String> {
    let root = root.replace('\\', "/");
    let root = root.trim_end_matches('/');
    let path = path.replace('\\', "/");
    if equal_path(root, &path, windows) {
        return Some(String::new());
    }
    if path.len() <= root.len()
        || !path.is_char_boundary(root.len())
        || !equal_path(root, &path[..root.len()], windows)
        || path.as_bytes()[root.len()] != b'/'
    {
        return None;
    }
    let relative = &path[root.len() + 1..];
    if relative.split('/').any(|part| part == "..") {
        return None;
    }
    Some(relative.to_string())
}
fn parent_path(path: &str) -> String {
    let path = path.trim_end_matches(['/', '\\']);
    let at = path.rfind(['/', '\\']).unwrap_or(0);
    if at == 0 {
        "/".to_string()
    } else {
        path[..at].to_string()
    }
}
