//! Local, per-user JSON queue for the desktop companion. The frontend polls
//! serially and commits the task with the request ID before acknowledging it.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

const REQUEST_LIMIT: u64 = 16 * 1024;
const RESPONSE_LIMIT: usize = 2 * 1024 * 1024;

fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_digit() || (b'a'..=b'f').contains(&c)
            }
        })
}

fn plain(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false; // includes directory junctions
        }
    }
    !meta.is_symlink()
}

fn queue_root(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?.join("agent");
    for dir in [root.clone(), root.join("requests"), root.join("responses")] {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let meta = fs::symlink_metadata(dir).map_err(|e| e.to_string())?;
        if !plain(&meta) || !meta.is_dir() {
            return Err("队列目录不能是链接".into());
        }
    }
    Ok(root)
}

fn read_request(path: &Path) -> io::Result<Vec<u8>> {
    let meta = fs::symlink_metadata(path)?;
    if !plain(&meta) || !meta.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "请求必须是普通文件"));
    }
    let mut data = Vec::new();
    File::open(path)?.take(REQUEST_LIMIT + 1).read_to_end(&mut data)?;
    Ok(data)
}

fn decode_request(data: &[u8], id: &str) -> Result<Value, &'static str> {
    if data.len() as u64 > REQUEST_LIMIT {
        return Err("请求超过 16 KiB");
    }
    let value: Value = serde_json::from_slice(data).map_err(|_| "请求不是有效 JSON")?;
    if value["id"].as_str() != Some(id) {
        return Err("请求 ID 与文件名不符");
    }
    let allowed: &[&str] = match value["op"].as_str() {
        Some("add") => {
            let text = value["text"].as_str().ok_or("缺少待办内容")?;
            if text.trim().is_empty() || text.chars().count() > 4000 {
                return Err("待办内容应为 1 至 4000 个字符");
            }
            &["id", "op", "text", "date", "time", "repeat", "leadMinutes"]
        }
        Some("list") => &["id", "op", "date"],
        Some("status") => &["id", "op"],
        _ => return Err("未知操作"),
    };
    for (field, item) in value.as_object().ok_or("请求格式错误")? {
        if !allowed.contains(&field.as_str()) {
            return Err("包含不支持的请求字段");
        }
        match field.as_str() {
            "leadMinutes" if !matches!(item.as_u64(), Some(0..=1440)) => return Err("提前分钟数无效"),
            "date" | "time" | "repeat" if !item.is_string() => return Err("日程参数格式错误"),
            _ => {}
        }
    }
    Ok(value)
}

// Publish a complete file without replacing an earlier successful response.
fn publish(path: &Path, data: &[u8]) -> io::Result<()> {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let tmp = path.with_extension(format!("{}.{}.tmp", std::process::id(), stamp));
    let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    let written = file.write_all(data).and_then(|_| file.sync_all());
    drop(file);
    let result = written.and_then(|_| fs::hard_link(&tmp, path));
    let _ = fs::remove_file(tmp);
    match result {
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        other => other,
    }
}

fn reply(root: &Path, id: &str, raw: &[u8], mut result: Value) -> Result<(), String> {
    let name = format!("{id}.json");
    let digest = format!("{:x}", Sha256::digest(raw));
    result["_requestSha256"] = json!(digest);
    let mut data = serde_json::to_vec(&result).map_err(|e| e.to_string())?;
    if data.len() > RESPONSE_LIMIT {
        data = serde_json::to_vec(&json!({
            "id": id, "ok": false, "error": "结果超过 2 MiB，请按日期查询",
            "_requestSha256": digest
        })).map_err(|e| e.to_string())?;
    }
    publish(&root.join("responses").join(&name), &data).map_err(|e| e.to_string())?;
    remove_request(&root.join("requests").join(name))
}

fn remove_request(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

fn poll(root: &Path) -> Result<Option<Value>, String> {
    let mut queue = Vec::new();
    for entry in fs::read_dir(root.join("requests")).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".json")) else { continue };
        if !valid_id(id) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
        if !plain(&meta) || !meta.is_file() {
            continue;
        }
        queue.push((meta.modified().unwrap_or(UNIX_EPOCH), id.to_owned()));
    }
    queue.sort_unstable();
    for (_, id) in queue {
        let name = format!("{id}.json");
        let path = root.join("requests").join(&name);
        // The process may have exited between publishing and deleting the request.
        if root.join("responses").join(&name).try_exists().map_err(|e| e.to_string())? {
            remove_request(&path)?;
            continue;
        }
        let data = match read_request(&path) {
            Ok(data) => data,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.to_string()),
        };
        match decode_request(&data, &id) {
            Ok(request) => return Ok(Some(request)),
            Err(error) => reply(root, &id, &data, json!({"ok": false, "id": id, "error": error}))?,
        }
    }
    Ok(None)
}

#[tauri::command]
pub fn agent_poll(app: AppHandle) -> Result<Option<Value>, String> {
    poll(&queue_root(&app)?)
}

#[tauri::command]
pub fn agent_reply(app: AppHandle, id: String, result: Value) -> Result<(), String> {
    if !valid_id(&id) || result["id"].as_str() != Some(id.as_str()) || !result["ok"].is_boolean() {
        return Err("响应缺少有效的 ID 或 ok 标志".into());
    }
    let root = queue_root(&app)?;
    let name = format!("{id}.json");
    let path = root.join("requests").join(&name);
    if root.join("responses").join(name).try_exists().map_err(|e| e.to_string())? {
        return remove_request(&path);
    }
    let raw = read_request(&path).map_err(|e| e.to_string())?;
    decode_request(&raw, &id)?;
    reply(&root, &id, &raw, result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_known_verb_and_matching_canonical_uuid_are_allowed() {
        let id = "f178860c-a7cb-41a9-a123-9b5e9d7434fc";
        assert!(valid_id(id));
        assert!(!valid_id("../requests"));
        assert!(!valid_id("f178860c-a7cb-41a9-a123-9b5e9d7434f/"));
        let request = json!({"id": id, "op": "add", "text": "下周二下午三点开会", "leadMinutes": 10});
        assert_eq!(decode_request(request.to_string().as_bytes(), id).unwrap(), request);
        assert!(decode_request(request.to_string().as_bytes(), "other").is_err());
        for payload in [
            json!({"id": id, "op": "add", "text": "", "leadMinutes": 0}),
            json!({"id": id, "op": "add", "text": "test", "leadMinutes": 1441}),
            json!({"id": id, "op": "status", "path": ".."}),
            json!({"id": id, "op": "other"}),
        ] {
            assert!(decode_request(payload.to_string().as_bytes(), id).is_err());
        }
        assert!(decode_request(&vec![0; REQUEST_LIMIT as usize + 1], id).is_err());
    }
}
