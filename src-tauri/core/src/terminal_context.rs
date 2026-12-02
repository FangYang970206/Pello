//! Private, session-bound shell reports; ordinary terminal text never changes a target.
use base64::Engine;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
#[derive(Clone)]
pub struct Context {
    pub project_id: String,
    pub terminal_id: String,
    pub host: Value,
    pub cwd: String,
    pub route: Value,
}
fn contexts() -> &'static Mutex<HashMap<String, Context>> {
    static ALL: OnceLock<Mutex<HashMap<String, Context>>> = OnceLock::new();
    ALL.get_or_init(|| Mutex::new(HashMap::new()))
}
pub fn target(id: &str) -> Option<Context> {
    contexts().lock().expect("contexts").get(id).cloned()
}
pub struct Tracker {
    pub token: String,
    terminal: String,
    project: String,
    host: Value,
    cwd: String,
    pending: String,
    signature: String,
    pub current: Value,
}
impl Tracker {
    pub fn new(terminal: &str, project: &str, host: &Value, cwd: &str) -> Self {
        Self {
            token: crate::random_id(),
            terminal: terminal.into(),
            project: project.into(),
            host: host.clone(),
            cwd: if cwd == "/" {
                "/".into()
            } else {
                cwd.trim_end_matches('/').into()
            },
            pending: String::new(),
            signature: String::new(),
            current: Value::Null,
        }
    }
    pub fn push(&mut self, chunk: &str) -> (String, bool) {
        let marker = format!("\u{1b}]777;pello;context;{};", self.token);
        self.pending.push_str(chunk);
        let mut text = String::new();
        let mut changed = false;
        while !self.pending.is_empty() {
            let Some(at) = self.pending.find(&marker) else {
                let hold = self
                    .pending
                    .rfind('\u{1b}')
                    .filter(|at| marker.starts_with(&self.pending[*at..]));
                if let Some(at) = hold {
                    text.push_str(&self.pending[..at]);
                    self.pending = self.pending[at..].into();
                } else {
                    text.push_str(&self.pending);
                    self.pending.clear();
                }
                break;
            };
            text.push_str(&self.pending[..at]);
            let Some(end) = self.pending[at..].find('\u{7}').map(|end| at + end) else {
                self.pending = self.pending[at..].into();
                if self.pending.len() > 65_536 {
                    self.pending.clear();
                }
                break;
            };
            let payload = self.pending[at + marker.len()..end].to_string();
            self.pending = self.pending[end + 1..].into();
            let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(payload) else {
                continue;
            };
            let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
                continue;
            };
            let Some(cwd) = value["cwd"]
                .as_str()
                .filter(|cwd| cwd.starts_with('/') && !cwd.contains(['\0', '\r', '\n']))
            else {
                continue;
            };
            let Some(route) = value["route"].as_array().filter(|route| route.len() <= 8) else {
                continue;
            };
            if !value["user"].is_string()
                || !value["hostname"].is_string()
                || !route.iter().all(valid_hop)
            {
                continue;
            }
            let signature = if route.is_empty() && cwd == self.cwd {
                String::new()
            } else {
                json!([route, cwd]).to_string()
            };
            if signature == self.signature {
                continue;
            }
            self.signature = signature.clone();
            let mut all = contexts().lock().expect("contexts");
            all.retain(|_, entry| {
                entry.terminal_id != self.terminal
                    || entry.route.as_array().is_some_and(|old| {
                        old.len() <= route.len() && old.iter().zip(route).all(|(a, b)| a == b)
                    })
            });
            if signature.is_empty() {
                self.current = Value::Null;
                changed = true;
                continue;
            }
            let id = all
                .iter()
                .find(|(_, entry)| {
                    entry.terminal_id == self.terminal
                        && entry.route == value["route"]
                        && entry.cwd == cwd
                })
                .map(|(id, _)| id.clone())
                .unwrap_or_else(|| format!("terminal:{}", crate::random_id()));
            all.insert(
                id.clone(),
                Context {
                    project_id: self.project.clone(),
                    terminal_id: self.terminal.clone(),
                    host: self.host.clone(),
                    cwd: cwd.into(),
                    route: value["route"].clone(),
                },
            );
            self.current =
                json!({"id":id,"cwd":cwd,"user":value["user"],"hostname":value["hostname"]});
            changed = true;
        }
        (text, changed)
    }
    pub fn dispose(&mut self) {
        contexts()
            .lock()
            .expect("contexts")
            .retain(|_, entry| entry.terminal_id != self.terminal);
        self.current = Value::Null;
    }
}
impl Drop for Tracker {
    fn drop(&mut self) {
        self.dispose();
    }
}
fn valid_hop(hop: &Value) -> bool {
    let Some(socket) = hop["socket"].as_str() else {
        return false;
    };
    let Some(name) = socket
        .strip_prefix("/tmp/pello-ssh.")
        .and_then(|s| s.strip_suffix("/master"))
    else {
        return false;
    };
    !name.is_empty()
        && name.chars().all(|c| c.is_ascii_alphanumeric())
        && hop["destination"].as_str().is_some_and(|s| {
            !s.is_empty() && !s.starts_with('-') && !s.contains(['\0', '\r', '\n'])
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reports_are_private_streamed_and_invalidated_on_logout() {
        let mut tracker = Tracker::new("terminal", "project", &json!({"id":"ssh"}), "/project");
        let report = |token: &str, cwd: &str, route: Value| {
            format!(
                "\u{1b}]777;pello;context;{token};{}\u{7}",
                base64::engine::general_purpose::STANDARD
                    .encode(json!({"cwd":cwd,"route":route,"user":"u","hostname":"h"}).to_string())
            )
        };
        let marker = report(
            &tracker.token,
            "/work",
            json!([{"socket":"/tmp/pello-ssh.ABC123/master","destination":"u@host"}]),
        );
        let (a, changed) = tracker.push(&marker[..15]);
        assert_eq!(a, "");
        assert!(!changed);
        let (b, changed) = tracker.push(&marker[15..]);
        assert_eq!(b, "");
        assert!(changed);
        let id = tracker.current["id"].as_str().unwrap().to_string();
        assert_eq!(target(&id).unwrap().cwd, "/work");
        let fake = report("wrong", "/outside", json!([]));
        assert_eq!(tracker.push(&fake).0, fake);
        assert_eq!(tracker.current["id"], id);
        let bad = report(
            &tracker.token,
            "/work",
            json!([{"socket":"/tmp/evil","destination":"h"}]),
        );
        assert!(!tracker.push(&bad).1);
        let logout = report(&tracker.token, "/project", json!([]));
        assert!(tracker.push(&logout).1);
        assert!(target(&id).is_none());
        assert!(tracker.current.is_null());
    }
}
