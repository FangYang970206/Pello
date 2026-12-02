//! JSON-RPC stand-in: thread allocation only, never a model request.
use serde_json::{json, Value};
use std::io::{BufRead, Write};
fn main() {
    let mut output = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(request) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let method = request["method"].as_str().unwrap_or("");
        if let Ok(path) = std::env::var("PELLO_CODEX_TRACE") {
            let mut f = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .unwrap();
            writeln!(f, "{method}").unwrap();
        }
        let response = match method {
            "initialize" => json!({"id":1,"result":{}}),
            "initialized" => continue,
            "thread/start" => {
                if std::env::var("PELLO_CODEX_FIXTURE_MODE").ok().as_deref() == Some("error") {
                    json!({"id":2,"error":{"message":"fixture-secret rejected"}})
                } else {
                    json!({"id":2,"result":{"thread":{"id":"fixture-thread-123"}}})
                }
            }
            "thread/name/set" => {
                assert_eq!(request["params"]["threadId"], "fixture-thread-123");
                assert_eq!(request["params"]["name"], "Pello");
                json!({"id":3,"result":{}})
            }
            _ => panic!("unexpected request {method}"),
        };
        writeln!(output, "{response}").unwrap();
        output.flush().unwrap();
    }
}
