use pello_core::{paths::Paths, terminal_library, workbench::Workbench};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Arc,
};
struct Fixture {
    root: PathBuf,
    bench: Workbench,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("pello-parity-{}", pello_core::random_id()));
        fs::create_dir_all(root.join("project")).unwrap();
        let bench = Self::open(&root);
        bench.dispatch("db:projects", &[json!([{"id":"p", "name":"P", "path":root.join("project"), "host":"local", "branch":"", "agent":"shell"}])]).unwrap();
        Self { root, bench }
    }
    fn open(root: &Path) -> Workbench {
        Workbench::open(
            Paths {
                installation: root.into(),
                data: root.join("data"),
                legacy: root.join("missing"),
                config_file: root.join("pello.config.json"),
            },
            Arc::new(|_| {}),
        )
        .unwrap()
    }
    fn call(&self, channel: &str, args: &[Value]) -> Value {
        self.bench.dispatch(channel, args).unwrap()
    }
    fn project(&self) -> PathBuf {
        self.root.join("project")
    }
    fn git(&self, args: &[&str]) -> String {
        git(&self.project(), args)
    }
    fn init(&self) {
        self.git(&["init"]);
        self.git(&["config", "user.email", "parity@example.com"]);
        self.git(&["config", "user.name", "Parity"]);
        self.git(&["config", "core.autocrlf", "false"]);
    }
    fn commit(&self) {
        self.git(&["add", "."]);
        self.git(&["commit", "-m", "base"]);
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn git(root: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap()
}

#[test]
fn snippets_migrate_validate_tree_and_preserve_text() {
    let legacy = json!([{"id":"one","category":" Shell ","name":" Test ","text":"  a\r\nb\t\n"}, {"id":"bad","category":"Shell","name":"Bad","text":"\u{1b}[x"}]);
    let entries = terminal_library::load(&Value::Null, &legacy);
    assert_eq!(entries.as_array().unwrap().len(), 2);
    assert_eq!(entries[1]["text"], "  a\r\nb\t\n");
    assert_eq!(entries[1]["parentId"], entries[0]["id"]);
    let invalid = json!([{"id":"orphan","name":"x","kind":"text","text":"x","parentId":"absent"}, {"id":"a","name":"A","kind":"category","parentId":"b"},{"id":"b","name":"B","kind":"category","parentId":"a"}]);
    assert_eq!(terminal_library::load(&invalid, &Value::Null), json!([]));
}

#[test]
fn snippet_edits_moves_deletes_and_conflicts_survive_restart() {
    let f = Fixture::new();
    for value in [
        json!({"id":"a","kind":"category","name":"A","parentId":null}),
        json!({"id":"b","kind":"category","name":"B","parentId":"a"}),
        json!({"id":"text","kind":"text","name":"Cmd","text":"echo old","parentId":"b"}),
    ] {
        f.call(
            "db:terminal-library",
            &[json!({"action":"create","entry":value})],
        );
    }
    for change in [
        json!({"action":"move","id":"a","parentId":"b"}),
        json!({"action":"edit","id":"text","text":"echo new","expectedText":"stale"}),
        json!({"action":"rename","id":"a","name":"\u{7}"}),
    ] {
        assert!(f.bench.dispatch("db:terminal-library", &[change]).is_err());
    }
    f.call(
        "db:terminal-library",
        &[json!({"action":"edit","id":"text","text":"echo new","expectedText":"echo old"})],
    );
    f.call(
        "db:terminal-library",
        &[json!({"action":"move","id":"text","parentId":null})],
    );
    f.call(
        "db:terminal-library",
        &[json!({"action":"delete","id":"a"})],
    );
    let reopened = Fixture::open(&f.root);
    assert_eq!(
        reopened.dispatch("db:get", &[]).unwrap()["db"]["terminalLibrary"],
        json!([{"id":"text","kind":"text","name":"Cmd","text":"echo new","parentId":null}])
    );
    fs::remove_file(f.root.join("data/workbench.json")).unwrap();
    fs::create_dir(f.root.join("data/workbench.json")).unwrap();
    assert!(f
        .bench
        .dispatch(
            "db:terminal-library",
            &[json!({"action":"delete","id":"text"})]
        )
        .is_err());
    assert_eq!(
        f.call("db:get", &[])["db"]["terminalLibrary"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn ignore_preserves_bom_crlf_disk_and_staged_only_content() {
    let f = Fixture::new();
    f.init();
    fs::write(f.project().join("a[1].txt"), "base\n").unwrap();
    fs::write(f.project().join(".gitignore"), "\u{feff}# keep\r\n").unwrap();
    f.commit();
    fs::write(f.project().join("a[1].txt"), "work\n").unwrap();
    f.call(
        "git:ignore",
        &[json!("p"), json!("a[1].txt"), json!(false), json!("")],
    );
    assert_eq!(
        fs::read_to_string(f.project().join(".gitignore")).unwrap(),
        "\u{feff}# keep\r\n/a\\[1\\].txt\r\n"
    );
    assert_eq!(
        fs::read_to_string(f.project().join("a[1].txt")).unwrap(),
        "work\n"
    );
    assert_eq!(f.git(&["ls-files", "a[1].txt"]), "");
    fs::write(f.project().join("unique.txt"), "index only\n").unwrap();
    f.git(&["add", "unique.txt"]);
    fs::write(f.project().join("unique.txt"), "disk\n").unwrap();
    let before = fs::read(f.project().join(".gitignore")).unwrap();
    assert!(f
        .bench
        .dispatch(
            "git:ignore",
            &[json!("p"), json!("unique.txt"), json!(false), json!("")]
        )
        .is_err());
    assert_eq!(fs::read(f.project().join(".gitignore")).unwrap(), before);
    assert_eq!(f.git(&["show", ":unique.txt"]), "index only\n");
}

#[test]
fn git_restores_nested_repositories_subdirectories_renames_and_literal_paths() {
    let f = Fixture::new();
    f.init();
    fs::create_dir(f.project().join("sub")).unwrap();
    fs::write(f.project().join("sub/a[1].txt"), "base\n").unwrap();
    fs::write(f.project().join("sub/a1.txt"), "untouched\n").unwrap();
    f.commit();
    let head = f.git(&["rev-parse", "HEAD"]);
    f.call("db:projects",&[json!([{"id":"p","name":"P","path":f.project().join("sub"),"host":"local","branch":"","agent":"shell"}])]);
    fs::write(f.project().join("sub/a[1].txt"), "changed\n").unwrap();
    let diff = f.call("git:diff", &[json!("p"), json!("a[1].txt"), json!(false)]);
    assert_eq!(diff["before"], "base\n");
    f.call(
        "git:discard",
        &[json!("p"), json!("a[1].txt"), json!(false)],
    );
    assert_eq!(
        fs::read_to_string(f.project().join("sub/a[1].txt")).unwrap(),
        "base\n"
    );
    assert!(f
        .bench
        .dispatch("git:discard", &[json!("p"), json!("a[1].txt"), json!(true)])
        .is_err());
    f.git(&["mv", "sub/a[1].txt", "sub/new.txt"]);
    f.call("git:discard", &[json!("p"), json!("new.txt"), json!(false)]);
    assert!(f.project().join("sub/a[1].txt").is_file());
    assert!(!f.project().join("sub/new.txt").exists());
    assert_eq!(f.git(&["rev-parse", "HEAD"]), head);
    f.call(
        "git:ignore",
        &[json!("p"), json!("a[1].txt"), json!(false), json!("")],
    );
    assert!(f.project().join("sub/.gitignore").is_file());
    assert!(!f.project().join(".gitignore").exists());
    let nested = f.root.join("container/repo");
    fs::create_dir_all(&nested).unwrap();
    git(&nested, &["init"]);
    git(&nested, &["config", "user.email", "t@t"]);
    git(&nested, &["config", "user.name", "T"]);
    fs::write(nested.join("file.txt"), "nested base\n").unwrap();
    git(&nested, &["add", "."]);
    git(&nested, &["commit", "-m", "base"]);
    fs::write(nested.join("file.txt"), "nested new\n").unwrap();
    f.call("db:projects",&[json!([{"id":"p","name":"P","path":f.root.join("container"),"host":"local","branch":"","agent":"shell"}])]);
    assert_eq!(
        f.call(
            "git:diff",
            &[json!("p"), json!("repo/file.txt"), json!(false)]
        )["before"],
        "nested base\n"
    );
    f.call(
        "git:discard",
        &[json!("p"), json!("repo/file.txt"), json!(false)],
    );
    assert_eq!(
        fs::read_to_string(nested.join("file.txt")).unwrap(),
        "nested base\n"
    );
}

#[test]
fn temporary_root_keeps_unrelated_configuration_and_writes_both_instructions() {
    let f = Fixture::new();
    fs::write(
        f.root.join("pello.config.json"),
        r#"{"custom":42,"remoteTemporarySessionsDirectories":{"ssh":"/srv/temp"}}"#,
    )
    .unwrap();
    let root = f.root.join("temp sessions");
    let result = f.call("temporary:create", &[json!(root), json!("local")]);
    let project = result["database"]["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == result["projectId"])
        .unwrap();
    let directory = Path::new(project["path"].as_str().unwrap());
    assert_eq!(project["host"], "local");
    assert!(directory.starts_with(&root));
    assert!(fs::read_to_string(directory.join("AGENTS.md"))
        .unwrap()
        .contains(directory.to_str().unwrap()));
    assert_eq!(
        fs::read_to_string(directory.join("CLAUDE.md")).unwrap(),
        "@AGENTS.md\n"
    );
    let config: Value =
        serde_json::from_slice(&fs::read(f.root.join("pello.config.json")).unwrap()).unwrap();
    assert_eq!(config["custom"], 42);
    assert_eq!(
        config["remoteTemporarySessionsDirectories"]["ssh"],
        "/srv/temp"
    );
    assert_eq!(
        f.call("temporary:directory", &[json!("local")]),
        json!(root)
    );
    assert!(f
        .bench
        .dispatch("temporary:directory", &[json!("missing")])
        .is_err());
}

#[test]
fn media_preview_uses_the_opened_bytes_and_retry_has_a_new_url() {
    let f = Fixture::new();
    let bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\"><text>original</text></svg>";
    fs::write(f.project().join("test.svg"), bytes).unwrap();
    let opened = f.call("git:read", &[json!("p"), json!("test.svg")]);
    assert!(opened["assetToken"].is_string());
    fs::write(f.project().join("test.svg"), b"<svg>new</svg>").unwrap();
    let first = f.call(
        "file:preview-url",
        &[
            json!("p"),
            json!("test.svg"),
            Value::Null,
            opened["assetToken"].clone(),
        ],
    );
    let url = first.as_str().unwrap();
    let response = reqwest::blocking::get(url).unwrap().bytes().unwrap();
    assert_eq!(response.as_ref(), bytes);
    let second = f.call(
        "file:preview-url",
        &[json!("p"), json!("test.svg"), Value::Null],
    );
    assert_ne!(first, second);
    let response = reqwest::blocking::get(second.as_str().unwrap())
        .unwrap()
        .text()
        .unwrap();
    assert_eq!(response, "<svg>new</svg>");
}

#[test]
#[cfg(unix)]
fn ssh_password_transport_runs_remote_temporary_git_and_safe_read_operations() {
    let f = Fixture::new();
    let server = pello_core::ssh::start_fixture("fixture password").unwrap();
    let local = f.call("db:get", &[])["db"]["hosts"][0].clone();
    let host = json!({"id":"ssh","name":"SSH fixture","addr":"127.0.0.1","user":"tester","port":server.port,"auth":"password","password":"fixture password","platform":"linux","os":"Linux","on":true});
    f.call("db:hosts", &[json!([local, host])]);
    let root = f.root.join("remote 'quoted directory");
    let created = f.call("temporary:create", &[json!(root), json!("ssh")]);
    let id = created["projectId"].as_str().unwrap();
    let project = created["database"]["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == id)
        .unwrap();
    assert_eq!(project["host"], "ssh");
    let folder = Path::new(project["path"].as_str().unwrap());
    assert!(folder.join("AGENTS.md").is_file());
    assert!(folder.join("CLAUDE.md").is_file());
    git(folder, &["init"]);
    git(folder, &["config", "user.email", "t@t"]);
    git(folder, &["config", "user.name", "T"]);
    fs::write(folder.join("quote ' file.txt"), "old\n").unwrap();
    git(folder, &["add", "."]);
    git(folder, &["commit", "-m", "base"]);
    fs::write(folder.join("quote ' file.txt"), "new\n").unwrap();
    let file = f.call("git:read", &[json!(id), json!("quote ' file.txt")]);
    assert_eq!(file["text"], "new\n");
    assert!(f
        .call(
            "git:refresh",
            &[
                json!(id),
                json!("quote ' file.txt"),
                file["fileStamp"].clone()
            ]
        )
        .is_null());
    let diff = f.call(
        "git:diff",
        &[json!(id), json!("quote ' file.txt"), json!(false)],
    );
    assert_eq!(diff["before"], "old\n");
    f.call(
        "git:discard",
        &[json!(id), json!("quote ' file.txt"), json!(false)],
    );
    assert_eq!(
        fs::read_to_string(folder.join("quote ' file.txt")).unwrap(),
        "old\n"
    );
    f.call(
        "git:ignore",
        &[
            json!(id),
            json!("quote ' file.txt"),
            json!(false),
            json!(""),
        ],
    );
    assert!(fs::read_to_string(folder.join(".gitignore"))
        .unwrap()
        .contains("/quote ' file.txt"));
    assert!(folder.join("quote ' file.txt").is_file());
}

#[test]
fn explicit_rescan_discovers_new_repositories_and_keeps_full_paths() {
    let f = Fixture::new();
    assert_eq!(
        f.call("git:status", &[json!("p"), json!(true)])["repositories"],
        json!([])
    );
    let repo = f.project().join("nested/repo");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init"]);
    fs::write(repo.join("new.txt"), "new\n").unwrap();
    assert_eq!(
        f.call("git:status", &[json!("p"), json!(false)])["repositories"],
        json!([])
    );
    let panel = f.call("git:status", &[json!("p"), json!(true)]);
    assert_eq!(panel["repositories"][0]["path"], "nested/repo");
    assert_eq!(panel["files"][0]["path"], "nested/repo/new.txt");
    assert_eq!(panel["files"][0]["repository"], "nested/repo");
    assert_eq!(panel["untracked"]["nested/repo/new.txt"], true);
}

#[test]
fn update_download_checks_integrity_and_never_installs_on_quit() {
    use base64::Engine;
    use pello_core::updates::Service;
    use sha2::{Digest, Sha512};
    let root =
        std::env::temp_dir().join(format!("pello-update-parity-{}", pello_core::random_id()));
    fs::create_dir_all(&root).unwrap();
    let previous = std::env::var_os("AWB_UPDATE_FEED");
    std::env::set_var("AWB_UPDATE_FEED", &root);
    struct Restore(Option<std::ffi::OsString>);
    impl Drop for Restore {
        fn drop(&mut self) {
            if let Some(value) = &self.0 {
                std::env::set_var("AWB_UPDATE_FEED", value)
            } else {
                std::env::remove_var("AWB_UPDATE_FEED")
            }
        }
    }
    let _restore = Restore(previous);
    let bytes = b"fixture installer";
    fs::write(root.join("Pello.exe"), bytes).unwrap();
    let manifest = |hash: &str| {
        format!(
            "version: 999.0.0\npath: Pello.exe\nsha512: {hash}\nsize: {}\n",
            bytes.len()
        )
    };
    fs::write(root.join("latest.yml"), manifest("invalid")).unwrap();
    let mut updates = Service::new(true);
    assert_eq!(updates.check()["phase"], "available");
    assert!(!updates.installs_on_quit());
    updates.begin_download();
    assert_eq!(
        updates.finish_download(&root.join("data"))["failed"],
        "download"
    );
    assert!(!root.join("data/updates/Pello.exe").exists());
    let hash = base64::engine::general_purpose::STANDARD.encode(Sha512::digest(bytes));
    fs::write(root.join("latest.yml"), manifest(&hash)).unwrap();
    updates.check();
    updates.begin_download();
    let mut progress = Vec::new();
    // A checksum retry rechecks the manifest before downloading.
    let recorded = std::sync::Mutex::new(&mut progress);
    let finished = updates.finish_download_with(&root.join("data"), |value| {
        recorded.lock().unwrap().push(value)
    });
    assert_eq!(finished["phase"], "downloaded");
    assert!(progress.contains(&100));
    assert_eq!(
        fs::read(root.join("data/updates/Pello.exe")).unwrap(),
        bytes
    );
    assert!(!updates.install(&root.join("data"), true));
    assert_eq!(updates.state()["phase"], "downloaded");
    updates.set_enabled(false);
    assert!(!updates.poll(u64::MAX));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn codex_allocates_and_names_a_durable_thread_without_a_turn_request() {
    let f = Fixture::new();
    let trace = f.root.join("rpc.log");
    let previous = std::env::var_os("AWB_CODEX_BIN");
    std::env::set_var("AWB_CODEX_BIN", env!("CARGO_BIN_EXE_awb-codex-fixture"));
    struct Restore(Option<std::ffi::OsString>);
    impl Drop for Restore {
        fn drop(&mut self) {
            if let Some(v) = &self.0 {
                std::env::set_var("AWB_CODEX_BIN", v)
            } else {
                std::env::remove_var("AWB_CODEX_BIN")
            }
        }
    }
    let _restore = Restore(previous);
    let env = vec![(
        "PELLO_CODEX_TRACE".into(),
        trace.to_string_lossy().to_string(),
    )];
    let id = pello_core::codex_session::create_thread(
        &f.root,
        &f.project().to_string_lossy(),
        None,
        &env,
        vec![],
        "en",
    )
    .unwrap();
    assert_eq!(id, "fixture-thread-123");
    assert_eq!(
        fs::read_to_string(trace).unwrap(),
        "initialize\ninitialized\nthread/start\nthread/name/set\n"
    );
    let error = pello_core::codex_session::create_thread(
        &f.root,
        &f.project().to_string_lossy(),
        None,
        &[("PELLO_CODEX_FIXTURE_MODE".into(), "error".into())],
        vec!["fixture-secret".into()],
        "en",
    )
    .unwrap_err();
    assert_eq!(error, "•••• rejected");
}

#[test]
fn remote_executor_environment_is_absent_from_the_ssh_command_line() {
    let values = vec![("API_TOKEN".into(), "do-not-put-this-secret-in-argv".into())];
    let linux = pello_core::ssh::shell_bootstrap(
        &json!({"platform":"linux"}),
        "/project",
        "bash",
        Some("private-context"),
        &values,
    );
    assert!(!linux.contains(&values[0].1));
    assert!(linux.contains("environment-applied"));
    let windows = pello_core::ssh::shell_bootstrap(
        &json!({"platform":"windows"}),
        "C:\\project",
        "pwsh",
        None,
        &values,
    );
    let decoded = pello_core::ssh::decode_powershell_command(&windows).unwrap();
    assert!(!decoded.contains(&values[0].1));
    assert!(decoded.contains("environment-applied"));
}

#[test]
#[cfg(windows)]
fn windows_credentials_use_account_bound_encryption() {
    let password = b"fixture password";
    let sealed = pello_core::sys::protect_secret(password).unwrap();
    assert!(!sealed.windows(password.len()).any(|b| b == password));
    assert_eq!(
        pello_core::sys::unprotect_secret(&sealed).unwrap(),
        password
    );
    assert_ne!(sealed, pello_core::sys::protect_secret(password).unwrap());
}

#[test]
fn native_menu_action_ids_match_the_renderer() {
    let f=Fixture::new();
    let file=f.call("menu:file",&[json!({"json":true,"editable":true})]);
    let ids:Vec<&str>=file.as_array().unwrap().iter().filter_map(|item|item["id"].as_str()).collect();
    assert!(ids.contains(&"json-format"));assert!(ids.contains(&"json-compact"));
    let sidebar=f.call("sidebar:menu",&[json!("p"),json!("project")]);
    let ids:Vec<&str>=sidebar.as_array().unwrap().iter().filter_map(|item|item["id"].as_str()).collect();
    assert_eq!(ids,vec!["reveal","copy-full","pin","rename","remove"]);
}
