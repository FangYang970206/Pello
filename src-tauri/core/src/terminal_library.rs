//! Persisted snippet tree. Validation and migration match main/terminal-library.ts.
use crate::i18n::translate;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

fn valid_id(value: &Value) -> bool {
    value.as_str().is_some_and(|s| {
        !s.is_empty()
            && s.len() <= 80
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    })
}
fn valid_name(value: &Value) -> bool {
    value.as_str().is_some_and(|s| {
        !s.trim().is_empty() && s.encode_utf16().count() <= 80 && !s.chars().any(char::is_control)
    })
}
fn valid_text(value: &Value) -> bool {
    value.as_str().is_some_and(|s| {
        s.encode_utf16().count() <= 65_536
            && !s
                .chars()
                .any(|c| c.is_control() && !['\r', '\n', '\t'].contains(&c))
    })
}
fn entry(value: &Value) -> Option<Value> {
    if !valid_id(&value["id"])
        || !valid_name(&value["name"])
        || !(value.get("parentId").is_some_and(Value::is_null) || valid_id(&value["parentId"]))
    {
        return None;
    }
    let mut next = json!({"id": value["id"], "name": value["name"].as_str()?.trim(), "parentId": value["parentId"], "kind": value["kind"]});
    match value["kind"].as_str()? {
        "category" => {}
        "text" if valid_text(&value["text"]) => next["text"] = value["text"].clone(),
        _ => return None,
    }
    Some(next)
}
fn descendants(entries: &[Value], parent: &Value) -> HashSet<String> {
    let mut pending = vec![parent.clone()];
    let mut result = HashSet::new();
    while let Some(id) = pending.pop() {
        for item in entries.iter().filter(|item| item["parentId"] == id) {
            if let Some(id) = item["id"].as_str() {
                if result.insert(id.to_string()) && item["kind"] == "category" {
                    pending.push(item["id"].clone());
                }
            }
        }
    }
    result
}

pub fn load(entries: &Value, legacy: &Value) -> Value {
    let mut next = Vec::new();
    let mut ids = HashSet::new();
    if let Some(entries) = entries.as_array() {
        for value in entries {
            if let Some(value) = entry(value) {
                if ids.insert(value["id"].as_str().unwrap().to_string()) {
                    next.push(value);
                }
            }
        }
        let rooted = descendants(&next, &Value::Null);
        next.retain(|item| rooted.contains(item["id"].as_str().unwrap()));
    } else if let Some(legacy) = legacy.as_array() {
        let mut categories = HashMap::new();
        for value in legacy {
            if !valid_id(&value["id"])
                || !valid_name(&value["category"])
                || !valid_name(&value["name"])
                || !valid_text(&value["text"])
                || value["text"].as_str().unwrap().trim().is_empty()
            {
                continue;
            }
            let name = value["category"].as_str().unwrap().trim();
            let parent = categories.entry(name.to_string()).or_insert_with(|| {
                let id = crate::random_id();
                ids.insert(id.clone());
                next.push(json!({"id": id, "name": name, "kind": "category", "parentId": null}));
                id
            });
            if ids.insert(value["id"].as_str().unwrap().to_string()) {
                next.push(json!({"id": value["id"], "name": value["name"].as_str().unwrap().trim(), "parentId": parent, "kind": "text", "text": value["text"]}));
            }
        }
    }
    Value::Array(next)
}

pub fn update(entries: &Value, change: &Value, language: &str) -> Result<Value, String> {
    let error = |s| translate(language, s, &[] as &[String]);
    let mut entries = entries.as_array().cloned().unwrap_or_default();
    let category = |id: &Value| {
        id.is_null()
            || (valid_id(id)
                && entries
                    .iter()
                    .any(|item| item["id"] == *id && item["kind"] == "category"))
    };
    let unique = |value: &Value| {
        value["kind"] != "category"
            || !entries.iter().any(|other| {
                other["kind"] == "category"
                    && other["id"] != value["id"]
                    && other["parentId"] == value["parentId"]
                    && other["name"] == value["name"]
            })
    };
    if change["action"] == "create" {
        let value = entry(&change["entry"]).ok_or_else(|| error("请输入有效的名称和文本"))?;
        if entries.iter().any(|other| other["id"] == value["id"]) {
            return Err(error("请输入有效的名称和文本"));
        }
        if !category(&value["parentId"]) {
            return Err(error("目标分类已不存在"));
        }
        if !unique(&value) {
            return Err(error("同一级已存在同名分类"));
        }
        entries.push(value);
        return Ok(Value::Array(entries));
    }
    if !change.is_object() {
        return Err(error("无效的常用文本操作"));
    }
    let at = entries
        .iter()
        .position(|item| item["id"] == change["id"])
        .ok_or_else(|| error("常用文本条目已不存在"))?;
    let mut value = entries[at].clone();
    match change["action"].as_str() {
        Some("delete") => {
            let removed = descendants(&entries, &value["id"]);
            entries.retain(|item| {
                item["id"] != value["id"] && !removed.contains(item["id"].as_str().unwrap_or(""))
            });
            return Ok(Value::Array(entries));
        }
        Some("rename") => {
            if !valid_name(&change["name"]) {
                return Err(error("请输入有效的名称"));
            }
            value["name"] = json!(change["name"].as_str().unwrap().trim());
        }
        Some("move") => {
            if change.get("parentId").is_none() || !category(&change["parentId"]) {
                return Err(error("目标分类已不存在"));
            }
            if value["kind"] == "category"
                && !change["parentId"].is_null()
                && (change["parentId"] == value["id"]
                    || descendants(&entries, &value["id"])
                        .contains(change["parentId"].as_str().unwrap_or("")))
            {
                return Err(error("不能将分类移到自身或其子分类"));
            }
            value["parentId"] = change["parentId"].clone();
        }
        Some("edit") if value["kind"] == "text" => {
            if !valid_text(&change["text"]) {
                return Err(error("请输入有效的文本"));
            }
            if change
                .get("expectedText")
                .is_some_and(|text| text != &value["text"])
            {
                return Err(error("常用文本已更改，请重新读取"));
            }
            value["text"] = change["text"].clone();
        }
        _ => return Err(error("无效的常用文本操作")),
    }
    if !unique(&value) {
        return Err(error("同一级已存在同名分类"));
    }
    entries[at] = value;
    Ok(Value::Array(entries))
}
