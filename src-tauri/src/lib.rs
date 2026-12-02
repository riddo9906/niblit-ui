use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::process::Command;
use std::time::Duration;
use tauri::{ipc::Channel, Emitter, Manager};

const BOUNTYFORGE_ROOT: &str = r"D:\BountyForge\bountyforge-0.2.0-windows";

#[derive(Debug, Clone, Serialize)]
pub struct PortProbe {
    pub service: &'static str,
    pub port: u16,
    pub reachable: bool,
    pub meaning: &'static str,
}

#[derive(Debug, Serialize)]
pub struct BountyForgeDoctorResult {
    pub exit_code: Option<i32>,
    pub report: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelEndpointStatus {
    pub service: String,
    pub port: u16,
    pub reachable: bool,
    pub models: Vec<String>,
    pub loaded_models: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalModelPolicyStatus {
    pub registered: bool,
    pub principal_enabled: bool,
    pub tool_count: usize,
    pub scopes: Vec<String>,
    pub workspaces: Vec<String>,
    pub allowed_roots: Vec<String>,
    pub write_approval_required: bool,
    pub shell_execution: bool,
    pub admin_approval: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaStreamChunk {
    pub session_id: String,
    pub thinking_delta: String,
    pub content_delta: String,
    pub tool_calls: Vec<Value>,
    pub done: bool,
    pub model: String,
    pub endpoint: String,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaChatStreamRequest {
    pub session_id: String,
    pub endpoint: String,
    pub model: String,
    pub keep_alive: Option<Value>,
    pub num_ctx: Option<u32>,
    pub temperature: Option<f32>,
    pub format: Option<Value>,
    pub messages: Vec<Value>,
    pub tools: Option<Vec<Value>>,
    pub desktop_instance: Option<String>,
    pub core_pid: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalModelStatus {
    pub ollama_11434: ModelEndpointStatus,
    pub ollama_11435: ModelEndpointStatus,
    pub niblit_cloud_llamacpp: ModelEndpointStatus,
    pub mcp_edge_reachable: bool,
    pub oauth_enabled: bool,
    pub oauth_consent_configured: bool,
    pub oauth_subject: String,
    pub oauth_active_access_tokens: usize,
    pub desktop_commander_reachable: bool,
    pub policy: LocalModelPolicyStatus,
}

fn tcp_reachable(port: u16) -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&address, Duration::from_millis(350)).is_ok()
}

fn loopback_json(port: u16, path: &str) -> Option<Value> {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(700)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    stream.set_write_timeout(Some(Duration::from_secs(2))).ok()?;
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut response = Vec::new();
    stream.read_to_end(&mut response).ok()?;
    let split = response.windows(4).position(|window| window == b"\r\n\r\n")?;
    let headers = String::from_utf8_lossy(&response[..split]);
    let status = headers.lines().next()?.split_whitespace().nth(1)?;
    if status != "200" || headers.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        return None;
    }
    serde_json::from_slice(&response[split + 4..]).ok()
}

fn array_values(value: Option<&Value>, field: &str) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get(field).and_then(Value::as_str).map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn endpoint_status(
    service: &str,
    port: u16,
    list_path: &str,
    list_key: &str,
    model_key: &str,
    loaded_path: Option<&str>,
) -> ModelEndpointStatus {
    let listed = loopback_json(port, list_path);
    let models = array_values(listed.as_ref().and_then(|value| value.get(list_key)), model_key);
    let loaded_models = loaded_path
        .and_then(|path| loopback_json(port, path))
        .map(|value| array_values(value.get("models"), "name"))
        .unwrap_or_default();
    ModelEndpointStatus {
        service: service.to_string(),
        port,
        reachable: listed.is_some(),
        models,
        loaded_models,
    }
}

fn local_model_policy_status() -> LocalModelPolicyStatus {
    let principal_path = Path::new(r"D:\NiblitAIOS\repositories\Niblit\config\external_principals.json");
    let profile_path = Path::new(r"D:\NiblitAIOS\repositories\Niblit\config\mcp_client_profiles.v1.json");
    let principals: Value = std::fs::read_to_string(principal_path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or(Value::Null);
    let profiles: Value = std::fs::read_to_string(profile_path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or(Value::Null);
    let principal = principals.get("principals").and_then(|value| value.get("localmodel.agent"));
    let profile = profiles.get("profiles").and_then(|value| value.get("localmodel.agent"));
    let scopes: Vec<String> = principal
        .and_then(|value| value.get("scopes"))
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default();
    let workspaces: Vec<String> = principal
        .and_then(|value| value.get("workspaces"))
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default();
    let allowed_roots: Vec<String> = profile
        .and_then(|value| value.get("allowed_root_ids"))
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default();
    let tool_allowlist = profile.and_then(|value| value.get("tool_allowlist"));
    LocalModelPolicyStatus {
        registered: principal.is_some() && profile.is_some(),
        principal_enabled: principal
            .and_then(|value| value.get("enabled"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        tool_count: tool_allowlist.and_then(Value::as_array).map(Vec::len).unwrap_or(0),
        scopes: scopes.clone(),
        workspaces,
        allowed_roots,
        write_approval_required: tool_allowlist
            .and_then(Value::as_array)
            .map(|items| items.iter().any(|item| item.as_str() == Some("desktop_write_file")))
            .unwrap_or(false),
        shell_execution: tool_allowlist
            .and_then(Value::as_array)
            .map(|items| items.iter().any(|item| item.as_str() == Some("desktop_run_bounded_command")))
            .unwrap_or(false),
        admin_approval: scopes.iter().any(|scope| scope == "niblit.approve"),
    }
}

fn allowed_console(console_id: &str) -> Option<(&'static str, &'static str)> {
    match console_id {
        "bountyforge" => Some(("BountyForge Console", "bountyforge")),
        "governed-mcp" => Some(("Niblit Governed MCP Console", "governed-mcp")),
        "doctor" => Some(("Niblit Doctor Console", "doctor")),
        "auth-command" => Some(("Auth, Reconnection & Command", "auth-command")),
        _ => None,
    }
}

mod console_commands {
    use super::*;

    #[tauri::command]
    pub fn open_standalone_console(
        app: tauri::AppHandle,
        console_id: String,
    ) -> Result<String, String> {
        let (title, route) = allowed_console(console_id.trim())
            .ok_or_else(|| "Unknown standalone console identifier".to_string())?;
        let label = format!("niblit-console-{route}");

        if let Some(window) = app.get_webview_window(&label) {
            window.set_focus().map_err(|_| "Could not focus the existing console window".to_string())?;
            return Ok(label);
        }

        let url = tauri::WebviewUrl::App("index.html".into());
        let init_script = format!("window.history.replaceState(null, '', '/?console={route}');");
        let window = tauri::WebviewWindowBuilder::new(&app, &label, url)
            .initialization_script(init_script)
            .title(title)
            .inner_size(1180.0, 820.0)
            .min_inner_size(820.0, 600.0)
            .resizable(true)
            .build()
            .map_err(|_| "Could not create the standalone console window".to_string())?;

        let _ = app.emit("niblit://console-opened", &label);
        window.set_focus().map_err(|_| "Console opened but could not be focused".to_string())?;
        Ok(label)
    }

    #[tauri::command]
    pub fn probe_niblit_services() -> Vec<PortProbe> {
        let services: [(&str, u16); 10] = [
            ("Niblit Cloud", 8791),
            ("Niblit Lean", 8792),
            ("Niblit MCP Gateway", 8794),
            ("Local Model MCP", 8797),
            ("Desktop Commander MCP", 8796),
            ("Niblit Core", 8801),
            ("Operator Console", 8799),
            ("Niblit UI", 5173),
            ("Ollama endpoint A", 11434),
            ("Ollama endpoint B", 11435),
        ];

        services
            .iter()
            .map(|(service, port)| {
                let address = SocketAddr::from(([127, 0, 0, 1], *port));
                let reachable = TcpStream::connect_timeout(&address, Duration::from_millis(450)).is_ok();
                PortProbe {
                    service,
                    port: *port,
                    reachable,
                    meaning: "Loopback TCP listener reachability only; not an application health or authorization check",
                }
            })
            .collect()
    }

    #[tauri::command]
    pub fn probe_local_model_status() -> LocalModelStatus {
        let health = loopback_json(8797, "/healthz");
        let oauth = health.as_ref().and_then(|value| value.get("oauth"));
        LocalModelStatus {
            ollama_11434: endpoint_status("Ollama endpoint A", 11434, "/api/tags", "models", "name", Some("/api/ps")),
            ollama_11435: endpoint_status("Ollama endpoint B", 11435, "/api/tags", "models", "name", Some("/api/ps")),
            niblit_cloud_llamacpp: endpoint_status("Niblit Cloud / llama.cpp", 8791, "/v1/models", "data", "id", None),
            mcp_edge_reachable: tcp_reachable(8797),
            oauth_enabled: oauth.and_then(|value| value.get("enabled")).and_then(Value::as_bool).unwrap_or(false),
            oauth_consent_configured: oauth.and_then(|value| value.get("consent_configured")).and_then(Value::as_bool).unwrap_or(false),
            oauth_subject: oauth.and_then(|value| value.get("subject")).and_then(Value::as_str).unwrap_or("").to_string(),
            oauth_active_access_tokens: oauth.and_then(|value| value.get("active_access_tokens")).and_then(Value::as_u64).unwrap_or(0) as usize,
            desktop_commander_reachable: tcp_reachable(8796),
            policy: local_model_policy_status(),
        }
    }

    #[tauri::command]
    pub fn start_local_model_mcp() -> Result<String, String> {
        let script = Path::new(r"D:\NiblitAIOS\integrations\local-model-mcp\Start-Local-Model-MCP.ps1");
        if !script.is_file() {
            return Err("Local Model MCP start script is missing from the D: integration workspace".to_string());
        }
        let output = Command::new("powershell.exe")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(script)
            .output()
            .map_err(|_| "Could not start the Local Model MCP edge; verify PowerShell availability".to_string())?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr);
            return Err(detail.chars().take(1200).collect());
        }
        for _ in 0..30 {
            if tcp_reachable(8797) {
                return Ok(String::from_utf8_lossy(&output.stdout).trim().to_string());
            }
            std::thread::sleep(Duration::from_millis(300));
        }
        Err("The Local Model MCP launcher exited but port 8797 did not become reachable. Inspect the D: integration logs.".to_string())
    }

    #[tauri::command]
    pub fn run_bountyforge_doctor() -> Result<BountyForgeDoctorResult, String> {
        let root = Path::new(BOUNTYFORGE_ROOT);
        if !root.join("bin").join("bfg.js").is_file() {
            return Err("BountyForge CLI was not found at its configured D: workspace".to_string());
        }

        let output = Command::new("node")
            .current_dir(root)
            .arg("bin/bfg.js")
            .arg("doctor")
            .arg("--json")
            .arg("--no-sources")
            .env("MODELS_DIR", r"D:\models")
            .env("BOUNTYFORGE_ALLOW_WORKFLOW_MUTATIONS", "0")
            .env("NIBLIT_TRADING_BACKEND", "paper")
            .output()
            .map_err(|_| "Could not start the read-only BountyForge doctor; verify Node.js availability".to_string())?;

        if output.stdout.len() > 1_000_000 {
            return Err("BountyForge doctor output exceeded the one-megabyte safety limit".to_string());
        }
        let report: Value = serde_json::from_slice(&output.stdout)
            .map_err(|_| "BountyForge doctor did not return its expected JSON contract".to_string())?;

        Ok(BountyForgeDoctorResult {
            exit_code: output.status.code(),
            report,
        })
    }

    #[tauri::command]
    pub fn list_ollama_models(port: u16) -> Result<ModelEndpointStatus, String> {
        if ![11434u16, 11435u16].contains(&port) {
            return Err("Only loopback Ollama ports 11434 and 11435 are allowed".to_string());
        }
        let service = if port == 11435 {
            "Ollama endpoint B"
        } else {
            "Ollama endpoint A"
        };
        Ok(endpoint_status(service, port, "/api/tags", "models", "name", Some("/api/ps")))
    }

    #[tauri::command]
    pub async fn ollama_chat_stream(
        req: OllamaChatStreamRequest,
        on_chunk: Channel<OllamaStreamChunk>,
    ) -> Result<(), String> {
        let parsed = url::Url::parse(req.endpoint.trim())
            .map_err(|_| "Invalid Ollama endpoint URL".to_string())?;
        let host = parsed.host_str().unwrap_or("");
        if parsed.scheme() != "http" || !matches!(host, "127.0.0.1" | "localhost" | "::1") {
            return Err("Only loopback http://127.0.0.1 or localhost Ollama endpoints are permitted".to_string());
        }
        let port = parsed.port().unwrap_or(11435);
        if !matches!(port, 11434 | 11435) {
            return Err("Ollama chat streaming is restricted to loopback ports 11434 and 11435".to_string());
        }
        if req.model.trim().is_empty() {
            return Err("Model identifier is required".to_string());
        }
        if let Some(instance) = &req.desktop_instance {
            if !instance.trim().is_empty()
                && (instance.len() != 32 || !instance.chars().all(|c| c.is_ascii_hexdigit()))
            {
                return Err("Invalid desktop instance binding".to_string());
            }
        }
        if let Some(pid) = req.core_pid {
            if pid == 0 {
                return Err("Invalid owning Core PID".to_string());
            }
        }

        let mut options = serde_json::Map::new();
        if let Some(num_ctx) = req.num_ctx {
            options.insert("num_ctx".to_string(), Value::from(num_ctx));
        }
        if let Some(temp) = req.temperature {
            options.insert("temperature".to_string(), Value::from(temp));
        }

        let mut body = serde_json::Map::new();
        body.insert("model".to_string(), Value::from(req.model.trim()));
        body.insert("messages".to_string(), Value::from(req.messages));
        body.insert("stream".to_string(), Value::from(true));
        if !options.is_empty() {
            body.insert("options".to_string(), Value::Object(options));
        }
        if let Some(keep_alive) = req.keep_alive {
            if !keep_alive.is_null() {
                body.insert("keep_alive".to_string(), keep_alive);
            }
        }
        if let Some(format) = req.format {
            if !format.is_null() {
                body.insert("format".to_string(), format);
            }
        }
        if let Some(tools) = req.tools {
            if !tools.is_empty() {
                body.insert("tools".to_string(), Value::from(tools));
            }
        }

        let payload_bytes = serde_json::to_vec(&Value::Object(body))
            .map_err(|_| "Could not serialize Ollama chat request".to_string())?;
        let ip = if host == "::1" {
            std::net::IpAddr::V6(std::net::Ipv6Addr::LOCALHOST)
        } else {
            std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
        };
        let addr = SocketAddr::new(ip, port);
        let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2))
            .map_err(|_| format!("Ollama endpoint on 127.0.0.1:{port} is unreachable"))?;
        stream.set_read_timeout(Some(Duration::from_secs(30))).ok();
        stream.set_write_timeout(Some(Duration::from_secs(10))).ok();

        let host_header = if host.contains(':') {
            format!("[{host}]:{port}")
        } else {
            format!("{host}:{port}")
        };
        let mut http_req = format!(
            "POST /api/chat HTTP/1.1\r\nHost: {host_header}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
            payload_bytes.len()
        );
        if let Some(instance) = &req.desktop_instance {
            if !instance.trim().is_empty() {
                http_req.push_str(&format!("X-Niblit-Desktop-Instance: {}\r\n", instance.trim()));
            }
        }
        http_req.push_str("\r\n");

        stream
            .write_all(http_req.as_bytes())
            .and_then(|_| stream.write_all(&payload_bytes))
            .map_err(|_| "Failed to send request to Ollama endpoint".to_string())?;

        let mut raw = Vec::new();
        stream
            .read_to_end(&mut raw)
            .map_err(|_| "Failed reading stream from Ollama endpoint".to_string())?;

        let header_end = raw
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .ok_or_else(|| "Malformed HTTP response from Ollama".to_string())?;
        let headers_str = String::from_utf8_lossy(&raw[..header_end]);
        let status_code = headers_str
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse::<u16>().ok())
            .unwrap_or(502);
        let body_bytes = &raw[header_end + 4..];
        let decoded_body = if headers_str.to_ascii_lowercase().contains("transfer-encoding: chunked") {
            decode_http_chunked(body_bytes)?
        } else {
            body_bytes.to_vec()
        };

        if status_code >= 400 {
            let err_msg = String::from_utf8_lossy(&decoded_body).trim().to_string();
            return Err(if err_msg.is_empty() {
                format!("Ollama returned HTTP {status_code}")
            } else {
                format!("Ollama HTTP {status_code}: {}", err_msg.chars().take(400).collect::<String>())
            });
        }

        let text = String::from_utf8_lossy(&decoded_body);
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(frame) = serde_json::from_str::<Value>(trimmed) {
                let thinking_delta = frame
                    .get("message")
                    .and_then(|m| m.get("thinking"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let content_delta = frame
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let tool_calls = frame
                    .get("message")
                    .and_then(|m| m.get("tool_calls"))
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let done = frame.get("done").and_then(Value::as_bool).unwrap_or(false);
                let frame_err = frame.get("error").and_then(Value::as_str).map(str::to_owned);
                let _ = on_chunk.send(OllamaStreamChunk {
                    session_id: req.session_id.clone(),
                    thinking_delta,
                    content_delta,
                    tool_calls,
                    done,
                    model: req.model.clone(),
                    endpoint: req.endpoint.clone(),
                    error: frame_err,
                });
            }
        }
        Ok(())
    }
}

fn decode_http_chunked(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut idx = 0usize;
    while idx < data.len() {
        let line_end = data[idx..]
            .windows(2)
            .position(|w| w == b"\r\n")
            .ok_or_else(|| "Invalid chunked framing".to_string())?;
        let size_str = std::str::from_utf8(&data[idx..idx + line_end])
            .map_err(|_| "Invalid chunk size encoding".to_string())?
            .split(';')
            .next()
            .unwrap_or("0")
            .trim();
        let chunk_size = usize::from_str_radix(size_str, 16)
            .map_err(|_| "Invalid hexadecimal chunk size".to_string())?;
        idx += line_end + 2;
        if chunk_size == 0 {
            break;
        }
        if idx + chunk_size > data.len() {
            return Err("Truncated chunk payload".to_string());
        }
        out.extend_from_slice(&data[idx..idx + chunk_size]);
        idx += chunk_size + 2;
    }
    Ok(out)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            console_commands::open_standalone_console,
            console_commands::probe_niblit_services,
            console_commands::probe_local_model_status,
            console_commands::start_local_model_mcp,
            console_commands::run_bountyforge_doctor,
            console_commands::list_ollama_models,
            console_commands::ollama_chat_stream
        ])
        .run(tauri::generate_context!())
        .expect("error while running Niblit desktop shell");
}
