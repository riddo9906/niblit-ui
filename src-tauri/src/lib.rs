use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::process::Command;
use std::time::Duration;
use tauri::menu::{MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder};
use tauri::{ipc::Channel, Emitter, Manager};

mod stream_decode;

/// Local endpoints the desktop may stream from: Ollama, llama.cpp and
/// Cloud's OpenAI-compatible proxy. Nothing outside loopback is reachable.
const ALLOWED_MODEL_PORTS: [u16; 12] =
    [8766, 8767, 8768, 8769, 8770, 8771, 8773, 8774, 8775, 8791, 11434, 11435];

mod browser;

const BOUNTYFORGE_ROOT: &str = r"D:\BountyForge\bountyforge-0.2.0-windows";

/// Single source of truth for the doctor child's workflow-mutation posture.
/// The value is passed to the child as `BOUNTYFORGE_ALLOW_WORKFLOW_MUTATIONS`
/// and the reported flag is derived from it, so the two cannot disagree.
const BOUNTYFORGE_ALLOW_WORKFLOW_MUTATIONS: &str = "0";

/// Canonical local listener inventory for the Doctor console. These are the
/// configured Niblit runtime and infrastructure endpoints; a failed probe is
/// reported as offline, never silently omitted. TCP reachability is not health.
const SERVICE_LISTENER_TARGETS: [(&str, u16); 21] = [
    ("Niblit Core", 8801),
    ("Niblit Cloud / llama.cpp", 8791),
    ("Niblit Lean", 8792),
    ("MT5 Adapter", 8793),
    ("ChatGPT MCP Gateway", 8794),
    ("Gemini MCP Gateway", 8795),
    ("Desktop Commander MCP", 8796),
    ("Local Model MCP", 8797),
    ("Paper Trading API", 8100),
    ("Mobile Gateway", 8214),
    ("Niblit UI", 5173),
    ("Freqtrade UI", 8080),
    ("Niblit Client Portal", 8769),
    ("Niblit Hybrid Portal", 8879),
    ("PostgreSQL", 5432),
    ("Qdrant", 6333),
    ("PgBouncer", 6432),
    ("Temporal", 7233),
    ("Ollama endpoint A", 11434),
    ("Ollama endpoint B", 11435),
    ("MT5 MCP", 22346),
];

#[derive(Debug, Clone, Serialize)]
pub struct PortProbe {
    pub service: &'static str,
    pub port: u16,
    pub reachable: bool,
    pub meaning: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct SkillMirrorParityResult {
    pub total: usize,
    pub source_counts: Vec<(String, usize)>,
    pub all_paths: Vec<String>,
    pub combined_hash: String,
    pub measured: bool,
}

#[derive(Debug, Serialize)]
pub struct BountyForgeDoctorResult {
    pub exit_code: Option<i32>,
    pub report: Value,
    /// Effective workflow-mutation posture for this read-only run. The child is
    /// spawned with `BOUNTYFORGE_ALLOW_WORKFLOW_MUTATIONS=0`, so this is always
    /// false; it is surfaced so the console renders the real value instead of a
    /// hard-coded badge. No environment variable is written here.
    #[serde(rename = "allow_workflow_mutations")]
    pub allow_workflow_mutations: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DoctorEvent {
    pub phase: String,
    pub message: String,
    pub done: bool,
    pub exit_code: Option<i32>,
    pub report: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelEndpointStatus {
    pub service: String,
    pub port: u16,
    pub reachable: bool,
    pub models: Vec<String>,
    pub loaded_models: Vec<String>,
    /// Why the listing failed, in plain words. Empty when it worked.
    pub detail: String,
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
    /// Ollama only: 0 forces the CPU, which is the last fallback when the GPU is full.
    pub num_gpu: Option<i32>,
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

/// The bearer token a local llama.cpp server expects. It lives in Core's
/// runtime folder. A missing or empty file means no header is sent, so Ollama
/// (which does not need one) keeps working.
fn local_model_key() -> Option<String> {
    const KEY_PATHS: [&str; 2] = [
        r"D:\NiblitAIOS\repositories\Niblit\runtime\client-portal\gguf-api-key",
        r"D:\NiblitAIOS\runtime\client-portal\gguf-api-key",
    ];
    for candidate in KEY_PATHS {
        if let Ok(raw) = std::fs::read_to_string(candidate) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn loopback_json(port: u16, path: &str) -> Option<Value> {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(1500)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    stream.set_write_timeout(Some(Duration::from_secs(2))).ok()?;
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut response = Vec::new();
    let mut buf = [0u8; 4096];
    let mut header_end: Option<usize> = None;
    let mut content_length: Option<usize> = None;
    loop {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                response.extend_from_slice(&buf[..n]);
                if header_end.is_none() {
                    if let Some(pos) = response.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos);
                        let headers = String::from_utf8_lossy(&response[..pos]);
                        for line in headers.lines() {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    content_length = v.trim().parse::<usize>().ok();
                                }
                            }
                        }
                    }
                }
                if let (Some(pos), Some(len)) = (header_end, content_length) {
                    if response.len() >= pos + 4 + len {
                        break;
                    }
                }
            }
            Err(_) => break,
        }
    }
    let split = header_end.or_else(|| response.windows(4).position(|window| window == b"\r\n\r\n"))?;
    let headers = String::from_utf8_lossy(&response[..split]);
    let status = headers.lines().next()?.split_whitespace().nth(1)?;
    if status != "200" || headers.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        return None;
    }
    let body = match content_length {
        Some(len) if response.len() >= split + 4 + len => &response[split + 4..split + 4 + len],
        _ => &response[split + 4..],
    };
    serde_json::from_slice(body).ok()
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

/// Says why a model listing failed, in plain words: no listener, an HTTP error,
/// or a slow answer. Used only when the listing itself returned nothing.
fn probe_failure_reason(port: u16, path: &str) -> String {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = match TcpStream::connect_timeout(&address, Duration::from_millis(800)) {
        Ok(stream) => stream,
        Err(error) => return format!("Could not connect to 127.0.0.1:{port}: {error}"),
    };
    stream.set_read_timeout(Some(Duration::from_secs(3))).ok();
    stream.set_write_timeout(Some(Duration::from_secs(2))).ok();
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return format!("Could not send a request to 127.0.0.1:{port} for {path}.");
    }
    let mut first = Vec::new();
    let mut byte = [0u8; 1];
    while first.len() < 256 {
        match stream.read(&mut byte) {
            Ok(0) => break,
            Ok(_) => {
                first.push(byte[0]);
                if first.len() >= 2 && &first[first.len() - 2..] == b"\r\n" {
                    break;
                }
            }
            Err(error) => {
                return format!("127.0.0.1:{port} did not answer {path}: {error}");
            }
        }
    }
    let status_line = String::from_utf8_lossy(&first).trim().to_string();
    let status = status_line.split_whitespace().nth(1).unwrap_or("").to_string();
    if status.is_empty() {
        return format!("127.0.0.1:{port} answered {path} without an HTTP status.");
    }
    format!("{path} on 127.0.0.1:{port} answered HTTP {status}.")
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
    let detail = if listed.is_none() {
        probe_failure_reason(port, list_path)
    } else {
        String::new()
    };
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
        detail,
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

/// Validate the Core health identity and build the desktop binding. Pure, so
/// `desktop_binding` and its tests share exactly one validation path. The
/// origins are the loopback ports this shell already probes (Core 8801 is the
/// `/health` this identity came from, Cloud 8791 is its sibling service).
fn binding_from_health(health: &Value) -> Result<Value, String> {
    if health.get("service").and_then(Value::as_str) != Some("niblit")
        || health.get("core_bound").and_then(Value::as_bool) != Some(true)
    {
        return Err("The loopback service is not a bound Niblit Core instance".to_string());
    }
    let core_pid = health
        .get("process_id")
        .and_then(Value::as_u64)
        .filter(|pid| *pid > 0)
        .ok_or_else(|| "Niblit Core did not report a valid process identity".to_string())?;
    let instance = health
        .get("desktop_instance")
        .and_then(Value::as_str)
        .filter(|value| {
            value.len() == 32
                && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
        .ok_or_else(|| "Niblit Core did not report a valid desktop instance identity".to_string())?;

    let mut binding = serde_json::json!({
        "core_url": "http://127.0.0.1:8801",
        "core_pid": core_pid,
        "instance": instance,
        "release": format!("niblit-ui@{}", env!("CARGO_PKG_VERSION")),
    });
    // A Cloud origin is emitted only when the Core reports one, or when nothing
    // has said Cloud is unavailable. A mirror with no verified Cloud never gets
    // a fabricated loopback origin it could not reach.
    match health.get("cloud_url").and_then(|value| value.as_str()) {
        Some(cloud) => binding["cloud_url"] = serde_json::json!(cloud),
        None => {
            if health.get("cloud_available") != Some(&serde_json::Value::Bool(false)) {
                binding["cloud_url"] = serde_json::json!("http://127.0.0.1:8791");
            }
        }
    }
    Ok(binding)
}

/// Window geometry the MCS desk remembers between launches. Physical pixels,
/// so a restored window lands on the same spot at the same display scale.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
struct McsWindowGeometry {
    width: u32,
    height: u32,
    x: i32,
    y: i32,
}

fn mcs_geometry_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("mcs-window.json"))
}

/// Open the Market Cognition System window, or focus it when it already exists.
/// The desk is read-only: this creates a window and nothing else.
fn open_mcs_window_impl(app: &tauri::AppHandle) -> Result<String, String> {
    let label = "niblit-mcs";

    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        window
            .set_focus()
            .map_err(|_| "Could not focus the existing MCS window".to_string())?;
        return Ok(label.to_string());
    }

    let geometry = mcs_geometry_path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|raw| serde_json::from_str::<McsWindowGeometry>(&raw).ok())
        .filter(|saved| saved.width >= 700 && saved.height >= 500);

    let init_script = "window.__NIBLIT_MCS__ = '1'; try { if (window.location.origin && window.location.origin !== 'null') { window.history.replaceState(null, '', '/mcs'); } } catch (_e) {}";
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        label,
        tauri::WebviewUrl::App("index.html?mcs=1".into()),
    )
    .initialization_script(init_script)
    .title("MCS")
    .inner_size(1440.0, 940.0)
    .min_inner_size(1024.0, 680.0)
    .resizable(true);

    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/mcs.png")) {
        builder = builder
            .icon(icon)
            .map_err(|_| "Could not apply the MCS window icon".to_string())?;
    }

    let window = builder
        .build()
        .map_err(|_| "Could not create the MCS window".to_string())?;

    if let Some(saved) = geometry {
        let _ = window.set_size(tauri::PhysicalSize::new(saved.width, saved.height));
        let _ = window.set_position(tauri::PhysicalPosition::new(saved.x, saved.y));
    }

    let app_for_close = app.clone();
    let window_for_close = window.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
            // Inner size is what set_size restores; outer size would grow the
            // window by the frame on every save and restore cycle.
            if let (Ok(size), Ok(position)) = (
                window_for_close.inner_size(),
                window_for_close.outer_position(),
            ) {
                if let Some(path) = mcs_geometry_path(&app_for_close) {
                    let saved = McsWindowGeometry {
                        width: size.width,
                        height: size.height,
                        x: position.x,
                        y: position.y,
                    };
                    if let Some(parent) = path.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    if let Ok(raw) = serde_json::to_string(&saved) {
                        let _ = std::fs::write(path, raw);
                    }
                }
            }
        }
    });

    let _ = app.emit("niblit://mcs-opened", label);
    window
        .set_focus()
        .map_err(|_| "MCS window opened but could not be focused".to_string())?;
    Ok(label.to_string())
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
    pub async fn desktop_binding() -> Result<String, String> {
        tauri::async_runtime::spawn_blocking(|| {
            let health = loopback_json(8801, "/health")
                .ok_or_else(|| "The authoritative Niblit Core health identity is unavailable".to_string())?;
            let binding = binding_from_health(&health)?;
            serde_json::to_string(&binding)
                .map_err(|_| "Could not serialize the verified Niblit desktop binding".to_string())
        })
        .await
        .map_err(|_| "Desktop binding task failed".to_string())?
    }

    #[tauri::command]
    pub async fn open_standalone_console(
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

        let url = tauri::WebviewUrl::App(format!("index.html?console={route}").into());
        let init_script = format!(
            "window.__NIBLIT_CONSOLE_ID__ = '{route}'; try {{ if (window.location.origin && window.location.origin !== 'null') {{ window.history.replaceState(null, '', '/?console={route}'); }} }} catch (_e) {{}}"
        );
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
    pub async fn open_mcs_window(app: tauri::AppHandle) -> Result<String, String> {
        super::open_mcs_window_impl(&app)
    }

    #[tauri::command]
    pub async fn open_standalone_ndc(app: tauri::AppHandle) -> Result<String, String> {
        let label = "niblit-ndc-standalone".to_string();
        if let Some(window) = app.get_webview_window(&label) {
            window.set_focus().map_err(|_| "Could not focus the existing NDC window".to_string())?;
            return Ok(label);
        }
        if !tcp_reachable(8796) {
            let py = Path::new(r"D:\NiblitAIOS\repositories\niblit-desktop-commander\.venv\Scripts\python.exe");
            let entry = Path::new(r"D:\NiblitAIOS\repositories\niblit-desktop-commander\ndc_serve_8796.py");
            if py.is_file() && entry.is_file() {
                let _ = Command::new(py)
                    .arg(entry)
                    .current_dir(r"D:\NiblitAIOS\repositories\niblit-desktop-commander")
                    .spawn();
                for _ in 0..20 {
                    if tcp_reachable(8796) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(250));
                }
            }
        }
        if !tcp_reachable(8796) {
            return Err("Niblit Desktop Commander on 127.0.0.1:8796 is not reachable.".to_string());
        }
        let parsed: url::Url = "http://127.0.0.1:8796/".parse().map_err(|_| "Invalid NDC URL".to_string())?;
        let window = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::External(parsed))
            .title("Niblit Desktop Commander")
            .inner_size(1280.0, 840.0)
            .min_inner_size(860.0, 620.0)
            .resizable(true)
            .build()
            .map_err(|_| "Could not create the standalone NDC window".to_string())?;
        window.set_focus().map_err(|_| "NDC window opened but could not be focused".to_string())?;
        Ok(label)
    }

    #[tauri::command]
    pub async fn probe_niblit_services() -> Result<Vec<PortProbe>, String> {
        tauri::async_runtime::spawn_blocking(|| {
            SERVICE_LISTENER_TARGETS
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
        })
        .await
        .map_err(|_| "Service probe task failed".to_string())
    }

    #[tauri::command]
    pub async fn probe_local_model_status() -> Result<LocalModelStatus, String> {
        tauri::async_runtime::spawn_blocking(|| {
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
        })
        .await
        .map_err(|_| "Local model probe task failed".to_string())
    }

    #[tauri::command]
    pub async fn start_local_model_mcp() -> Result<String, String> {
        tauri::async_runtime::spawn_blocking(|| {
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
        })
        .await
        .map_err(|_| "Local Model MCP task failed".to_string())?
    }

    #[tauri::command]
    pub async fn run_bountyforge_doctor() -> Result<BountyForgeDoctorResult, String> {
        tauri::async_runtime::spawn_blocking(|| {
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
                .env(
                    "BOUNTYFORGE_ALLOW_WORKFLOW_MUTATIONS",
                    BOUNTYFORGE_ALLOW_WORKFLOW_MUTATIONS,
                )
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
                allow_workflow_mutations: BOUNTYFORGE_ALLOW_WORKFLOW_MUTATIONS != "0",
            })
        })
        .await
        .map_err(|_| "BountyForge doctor task failed".to_string())?
    }

    /// The same read-only doctor, streamed phase by phase over a Channel so the
    /// console paints progress instead of waiting for one large payload.
    #[tauri::command]
    pub async fn run_bountyforge_doctor_stream(
        on_event: Channel<DoctorEvent>,
    ) -> Result<(), String> {
        tauri::async_runtime::spawn_blocking(move || {
            let phase = |name: &str, message: &str, done: bool| {
                let _ = on_event.send(DoctorEvent {
                    phase: name.to_string(),
                    message: message.to_string(),
                    done,
                    exit_code: None,
                    report: None,
                });
            };

            phase("preflight", "Locating the BountyForge CLI in its configured D: workspace", false);
            let root = Path::new(BOUNTYFORGE_ROOT);
            if !root.join("bin").join("bfg.js").is_file() {
                phase("failed", "BountyForge CLI was not found at its configured D: workspace", true);
                return Err("BountyForge CLI was not found at its configured D: workspace".to_string());
            }

            phase("doctor", "Running the read-only doctor; no workflow mutation is permitted", false);
            let output = Command::new("node")
                .current_dir(root)
                .arg("bin/bfg.js")
                .arg("doctor")
                .arg("--json")
                .arg("--no-sources")
                .env("MODELS_DIR", r"D:\models")
                .env(
                    "BOUNTYFORGE_ALLOW_WORKFLOW_MUTATIONS",
                    BOUNTYFORGE_ALLOW_WORKFLOW_MUTATIONS,
                )
                .env("NIBLIT_TRADING_BACKEND", "paper")
                .output()
                .map_err(|_| "Could not start the read-only BountyForge doctor; verify Node.js availability".to_string())?;

            if output.stdout.len() > 1_000_000 {
                phase("failed", "Doctor output exceeded the one-megabyte safety limit", true);
                return Err("BountyForge doctor output exceeded the one-megabyte safety limit".to_string());
            }
            let report: Value = serde_json::from_slice(&output.stdout)
                .map_err(|_| "BountyForge doctor did not return its expected JSON contract".to_string())?;
            phase("complete", "Doctor report received", false);
            let _ = on_event.send(DoctorEvent {
                phase: "result".to_string(),
                message: "Read-only doctor finished".to_string(),
                done: true,
                exit_code: output.status.code(),
                report: Some(report),
            });
            Ok(())
        })
        .await
        .map_err(|_| "BountyForge doctor stream task failed".to_string())?
    }

    #[tauri::command]
    pub async fn list_ollama_models(port: u16) -> Result<ModelEndpointStatus, String> {
        if ![11434u16, 11435u16].contains(&port) {
            return Err("Only loopback Ollama ports 11434 and 11435 are allowed".to_string());
        }
        tauri::async_runtime::spawn_blocking(move || {
            let service = if port == 11435 {
                "Ollama endpoint B"
            } else {
                "Ollama endpoint A"
            };
            endpoint_status(service, port, "/api/tags", "models", "name", Some("/api/ps"))
        })
        .await
        .map_err(|_| "Ollama model listing task failed".to_string())
    }

    /// List the models a local OpenAI-compatible endpoint serves (`/v1/models`).
    /// Used by the llama.cpp instances, so the UI shows the models that are
    /// actually loaded instead of a fixed list.
    #[tauri::command]
    pub async fn list_openai_models(port: u16) -> Result<ModelEndpointStatus, String> {
        if !ALLOWED_MODEL_PORTS.contains(&port) {
            return Err(format!("Port {port} is not an allowed local model endpoint"));
        }
        tauri::async_runtime::spawn_blocking(move || {
            endpoint_status(
                &format!("Local llama.cpp {port}"),
                port,
                "/v1/models",
                "data",
                "id",
                None,
            )
        })
        .await
        .map_err(|_| "Model listing task failed".to_string())
    }

    #[tauri::command]
    pub async fn measure_skill_mirror_parity() -> Result<SkillMirrorParityResult, String> {
        tauri::async_runtime::spawn_blocking(measure_skill_mirror_parity_blocking)
            .await
            .map_err(|_| "Skill mirror parity task failed".to_string())?
    }

    /// Blocking half of the parity measurement. It is kept separate so the
    /// command can run it on the blocking pool, and so the unit test can call
    /// it in-process without starting a runtime, a window or a server.
    pub(crate) fn measure_skill_mirror_parity_blocking() -> Result<SkillMirrorParityResult, String> {
        const SKILL_MD: &str = "SKILL.md";
        use std::path::{Path, PathBuf};
        use std::sync::OnceLock;

        static LAST_RESULT: OnceLock<SkillMirrorParityResult> = OnceLock::new();
        if let Some(cached) = LAST_RESULT.get() {
            return Ok(cached.clone());
        }

        let mut total = 0usize;
        // Sorted, not a HashMap: two measurements of the same trees must return
        // byte-identical structures, and HashMap iteration order is randomized.
        let mut source_counts = std::collections::BTreeMap::new();
        let mut all_paths = Vec::new();

        // Each live mirror is resolved explicitly. Stripping the leading dot from
        // ".freebuff" / ".claude" / ".agents" pointed at directories that do not
        // exist, so every measurement silently reported zero files.
        let sources: [(&'static str, PathBuf); 4] = [
            (r".freebuff/skills", PathBuf::from(r"D:\BountyForge\.freebuff\skills")),
            (r".claude/skills", PathBuf::from(r"D:\BountyForge\.claude\skills")),
            (
                r"integrations/freebuff/skills",
                PathBuf::from(r"D:\NiblitAIOS\integrations\freebuff\skills"),
            ),
            (r".agents/skills", PathBuf::from(r"D:\BountyForge\.agents\skills")),
        ];

        fn walk_dir(dir: &Path, results: &mut Vec<String>) {
            let entries = match std::fs::read_dir(dir) {
                Ok(entries) => entries,
                Err(_) => return,
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
                    walk_dir(&path, results);
                } else if path.file_name().and_then(|n| n.to_str()) == Some(SKILL_MD) {
                    results.push(path.to_string_lossy().to_string());
                }
            }
        }

        for (label, base) in sources.iter() {
            if !base.is_dir() {
                continue;
            }
            let mut paths = Vec::new();
            walk_dir(base, &mut paths);
            all_paths.extend(paths.iter().cloned());
            source_counts.insert(*label, paths.len());
            total += paths.len();
        }

        // Hash in a stable order so directory-iteration order cannot change the
        // parity digest between runs.
        all_paths.sort();

        // Compute combined SHA-256 of all SKILL.md file contents
        use sha2::{Sha256, Digest};
        let mut hasher = Sha256::new();
        for path_str in &all_paths {
            if let Ok(content) = std::fs::read(path_str) {
                hasher.update(&content);
            }
        }
        let combined_hash = format!("{:x}", hasher.finalize());

        let result = SkillMirrorParityResult {
            total,
            source_counts: source_counts.into_iter().map(|(k, v)| (k.to_string(), v)).collect(),
            all_paths: all_paths.clone(),
            combined_hash,
            measured: !all_paths.is_empty(),
        };
        LAST_RESULT.set(result.clone()).ok();
        Ok(result)
    }

    /// Stream one chat completion from a local model endpoint.
    ///
    /// Frames are emitted as their bytes arrive. The previous version buffered
    /// the whole response first, so a long task hit the socket read timeout and
    /// the user lost the whole answer. The timeout is now per read, not per
    /// answer, and finished tokens are never thrown away.
    #[tauri::command]
    pub async fn ollama_chat_stream(
        req: OllamaChatStreamRequest,
        on_chunk: Channel<OllamaStreamChunk>,
    ) -> Result<(), String> {
        let parsed = url::Url::parse(req.endpoint.trim())
            .map_err(|_| "Invalid model endpoint URL".to_string())?;
        let host = parsed.host_str().unwrap_or("").to_string();
        if parsed.scheme() != "http" || !matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1") {
            return Err("Only loopback http://127.0.0.1 or localhost model endpoints are permitted".to_string());
        }
        let port = parsed.port().unwrap_or(11435);
        if !ALLOWED_MODEL_PORTS.contains(&port) {
            return Err(format!("Model streaming is restricted to local ports {ALLOWED_MODEL_PORTS:?}"));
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

        let openai = stream_decode::is_openai_endpoint(&req.endpoint);
        tauri::async_runtime::spawn_blocking(move || {
            let mut body = serde_json::Map::new();
            body.insert("model".to_string(), Value::from(req.model.trim()));
            body.insert("messages".to_string(), Value::from(req.messages.clone()));
            body.insert("stream".to_string(), Value::from(true));
            if let Some(temp) = req.temperature {
                body.insert("temperature".to_string(), Value::from(temp));
            }
            if openai {
                body.insert(
                    "stream_options".to_string(),
                    Value::from(serde_json::json!({ "include_usage": false })),
                );
            } else {
                let mut options = serde_json::Map::new();
                if let Some(num_ctx) = req.num_ctx {
                    options.insert("num_ctx".to_string(), Value::from(num_ctx));
                }
                if let Some(num_gpu) = req.num_gpu {
                    options.insert("num_gpu".to_string(), Value::from(num_gpu));
                }
                if let Some(temp) = req.temperature {
                    options.insert("temperature".to_string(), Value::from(temp));
                }
                if !options.is_empty() {
                    body.insert("options".to_string(), Value::Object(options));
                }
                if let Some(keep_alive) = req.keep_alive.clone() {
                    if !keep_alive.is_null() {
                        body.insert("keep_alive".to_string(), keep_alive);
                    }
                }
                if let Some(format) = req.format.clone() {
                    if !format.is_null() {
                        body.insert("format".to_string(), format);
                    }
                }
            }
            if let Some(tools) = req.tools.clone() {
                if !tools.is_empty() {
                    body.insert("tools".to_string(), Value::from(tools));
                }
            }

            let payload_bytes = serde_json::to_vec(&Value::Object(body))
                .map_err(|_| "Could not serialize the model chat request".to_string())?;
            let ip = if host == "::1" {
                std::net::IpAddr::V6(std::net::Ipv6Addr::LOCALHOST)
            } else {
                std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
            };
            let addr = SocketAddr::new(ip, port);
            let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2))
                .map_err(|_| format!("Model endpoint on 127.0.0.1:{port} is unreachable"))?;
            // Per read, not per answer: a cold model may take a while to load.
            stream.set_read_timeout(Some(Duration::from_secs(180))).ok();
            stream.set_write_timeout(Some(Duration::from_secs(10))).ok();

            let path = if openai { "/v1/chat/completions" } else { "/api/chat" };
            let host_header = if host.contains(':') {
                format!("[{host}]:{port}")
            } else {
                format!("{host}:{port}")
            };
            let mut http_req = format!(
                "POST {path} HTTP/1.1\r\nHost: {host_header}\r\nContent-Type: application/json\r\nAccept: text/event-stream, application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n",
                payload_bytes.len()
            );
            if let Some(instance) = &req.desktop_instance {
                if !instance.trim().is_empty() {
                    http_req.push_str(&format!("X-Niblit-Desktop-Instance: {}\r\n", instance.trim()));
                }
            }
            // llama.cpp instances are started with an api-key file, so the
            // request must carry it. Ollama ignores the header.
            if let Some(key) = local_model_key() {
                http_req.push_str(&format!("Authorization: Bearer {key}\r\n"));
            }
            http_req.push_str("\r\n");

            stream
                .write_all(http_req.as_bytes())
                .and_then(|_| stream.write_all(&payload_bytes))
                .map_err(|_| "Failed to send the request to the model endpoint".to_string())?;

            let mut reader = BufReader::new(stream);
            let mut status_line = String::new();
            reader
                .read_line(&mut status_line)
                .map_err(|_| "No response line from the model endpoint".to_string())?;
            let status_code = status_line
                .split_whitespace()
                .nth(1)
                .and_then(|code| code.parse::<u16>().ok())
                .unwrap_or(502);

            let mut chunked = false;
            loop {
                let mut header = String::new();
                let read = reader
                    .read_line(&mut header)
                    .map_err(|_| "Malformed HTTP headers from the model endpoint".to_string())?;
                if read == 0 || header == "\r\n" || header == "\n" {
                    break;
                }
                if header.to_ascii_lowercase().contains("transfer-encoding: chunked") {
                    chunked = true;
                }
            }

            if status_code >= 400 {
                let mut rest = Vec::new();
                let _ = reader.read_to_end(&mut rest);
                let message = String::from_utf8_lossy(&rest).trim().to_string();
                return Err(if message.is_empty() {
                    format!("Model endpoint returned HTTP {status_code}")
                } else {
                    format!("Model endpoint HTTP {status_code}: {}", message.chars().take(400).collect::<String>())
                });
            }

            let mut chunked_decoder = stream_decode::ChunkedBodyDecoder::new();
            let mut line_decoder = stream_decode::LineDecoder::new();
            let mut saw_done = false;
            let mut buf = [0u8; 8192];

            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let body = if chunked {
                            chunked_decoder.push(&buf[..n])
                        } else {
                            buf[..n].to_vec()
                        };
                        if chunked && body.is_empty() && chunked_decoder.finished() {
                            break;
                        }
                        if body.is_empty() {
                            continue;
                        }
                        for line in line_decoder.push(&body) {
                            let trimmed = line.trim();
                            if trimmed == "data: [DONE]" || trimmed == "[DONE]" {
                                saw_done = true;
                                continue;
                            }
                            let Some(frame) = stream_decode::parse_frame(trimmed, openai) else {
                                continue;
                            };
                            let frame_done = frame.done;
                            let _ = on_chunk.send(OllamaStreamChunk {
                                session_id: req.session_id.clone(),
                                thinking_delta: frame.thinking,
                                content_delta: frame.content,
                                tool_calls: frame.tool_calls,
                                done: frame_done,
                                model: req.model.clone(),
                                endpoint: req.endpoint.clone(),
                                error: frame.error,
                            });
                            if frame_done {
                                saw_done = true;
                            }
                        }
                    }
                    Err(err) => {
                        let message = if matches!(
                            err.kind(),
                            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                        ) {
                            format!("The model endpoint on 127.0.0.1:{port} sent nothing for 180 seconds, so the stream stopped. Tokens already received were kept.")
                        } else {
                            format!("Failed reading the model stream from 127.0.0.1:{port}: {err}")
                        };
                        let _ = on_chunk.send(OllamaStreamChunk {
                            session_id: req.session_id.clone(),
                            thinking_delta: String::new(),
                            content_delta: String::new(),
                            tool_calls: Vec::new(),
                            done: true,
                            model: req.model.clone(),
                            endpoint: req.endpoint.clone(),
                            error: Some(message.clone()),
                        });
                        return Err(message);
                    }
                }
            }

            if !saw_done {
                let _ = on_chunk.send(OllamaStreamChunk {
                    session_id: req.session_id.clone(),
                    thinking_delta: String::new(),
                    content_delta: String::new(),
                    tool_calls: Vec::new(),
                    done: true,
                    model: req.model.clone(),
                    endpoint: req.endpoint.clone(),
                    error: None,
                });
            }
            Ok(())
        })
        .await
        .map_err(|_| "Model streaming task failed".to_string())?
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            // A menu entry that opens the MCS desk on its own.
            let handle = app.handle();
            let mcs_item = MenuItem::with_id(handle, "open-mcs", "Market Cognition (MCS)", true, None::<&str>)?;
            let window_menu = SubmenuBuilder::new(handle, "Window").item(&mcs_item).build()?;
            let file_menu = SubmenuBuilder::new(handle, "File")
                .item(&PredefinedMenuItem::close_window(handle, Some("Close"))?)
                .item(&PredefinedMenuItem::quit(handle, Some("Exit"))?)
                .build()?;
            let menu = MenuBuilder::new(handle).item(&file_menu).item(&window_menu).build()?;
            app.set_menu(menu)?;
            app.on_menu_event(|app, event| {
                if event.id().as_ref() == "open-mcs" {
                    let _ = open_mcs_window_impl(app);
                }
            });
            // Proof and smoke-test hook: open the desk window at launch. It does
            // nothing unless the variable is set.
            if std::env::var("NIBLIT_MCS_AUTOSTART").is_ok() {
                if let Err(error) = open_mcs_window_impl(app.handle()) {
                    eprintln!("MCS autostart failed: {error}");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            console_commands::desktop_binding,
            console_commands::open_mcs_window,
            console_commands::open_standalone_console,
            console_commands::open_standalone_ndc,
            console_commands::probe_niblit_services,
            console_commands::probe_local_model_status,
            console_commands::start_local_model_mcp,
            console_commands::run_bountyforge_doctor,
            console_commands::run_bountyforge_doctor_stream,
            console_commands::list_ollama_models,
            console_commands::list_openai_models,
            console_commands::measure_skill_mirror_parity,
            console_commands::ollama_chat_stream,
            // Embedded browser views for the Browser workspace (child WebView2).
            browser::browser_create,
            browser::browser_set_bounds,
            browser::browser_show,
            browser::browser_hide,
            browser::browser_close,
            browser::browser_close_all,
            browser::browser_navigate,
            browser::browser_reload,
            browser::browser_back,
            browser::browser_forward,
            browser::browser_stop,
            browser::browser_zoom,
            browser::browser_inspect,
            browser::browser_state,
            browser::browser_list,
            browser::browser_configure,
            browser::browser_execute_action,
            browser::browser_fill_credentials,
            browser::browser_adblock_stats,
            browser::browser_reset_adblock_count,
            browser::browser_profile_info,
            browser::browser_clear_data,
            browser::browser_open_ruffle,
            browser::browser_close_ruffle,
            browser::browser_set_fullscreen,
            browser::browser_state_load,
            browser::browser_state_save,
            browser::browser_get_scroll,
            browser::browser_restore_scroll,
            browser::browser_capture_screenshot
        ])
        .run(tauri::generate_context!())
        .expect("error while running Niblit desktop shell");
}

#[cfg(test)]
mod desktop_binding_tests {
    use super::{binding_from_health, SERVICE_LISTENER_TARGETS};
    use serde_json::json;

    #[test]
    fn listener_inventory_covers_runtime_and_infrastructure_services() {
        let ports: Vec<u16> = SERVICE_LISTENER_TARGETS.iter().map(|(_, port)| *port).collect();
        for required in [
            8801, 8791, 8792, 8793, 8794, 8795, 8796, 8797,
            8100, 8214, 5173, 8080, 8769, 8879, 5432, 6333, 6432,
            7233, 11434, 11435, 22346,
        ] {
            assert!(ports.contains(&required), "listener inventory missing port {required}");
        }
        assert!(!ports.contains(&8799), "reserved activation-safety port 8799 must remain unused");
        let unique: std::collections::HashSet<u16> = ports.iter().copied().collect();
        assert_eq!(unique.len(), ports.len(), "listener inventory contains duplicate ports");
    }

    fn health() -> serde_json::Value {
        json!({
            "service": "niblit",
            "core_bound": true,
            "process_id": 8424,
            "desktop_instance": "15d03f7e4a7f4ee29b158f55b630ea93",
        })
    }

    #[test]
    fn builds_the_binding_from_a_valid_identity() {
        let binding = binding_from_health(&health()).expect("valid identity must bind");
        assert_eq!(binding["core_pid"], 8424);
        assert_eq!(binding["instance"], "15d03f7e4a7f4ee29b158f55b630ea93");
        assert_eq!(binding["core_url"], "http://127.0.0.1:8801");
        assert_eq!(binding["cloud_url"], "http://127.0.0.1:8791");
        assert!(binding["release"].as_str().unwrap().starts_with("niblit-ui@"));
    }

    #[test]
    fn rejects_an_unbound_loopback_service() {
        let mut value = health();
        value["core_bound"] = json!(false);
        assert_eq!(
            binding_from_health(&value),
            Err("The loopback service is not a bound Niblit Core instance".to_string())
        );
    }

    #[test]
    fn rejects_another_process_or_release() {
        let mut wrong_pid = health();
        wrong_pid["process_id"] = json!(0);
        assert_eq!(
            binding_from_health(&wrong_pid),
            Err("Niblit Core did not report a valid process identity".to_string())
        );

        for instance in ["b".repeat(31), "not-hex".repeat(6), "Z".repeat(32)] {
            let mut wrong_instance = health();
            wrong_instance["desktop_instance"] = json!(instance);
            assert_eq!(
                binding_from_health(&wrong_instance),
                Err("Niblit Core did not report a valid desktop instance identity".to_string())
            );
        }
    }

    /// Optional live contract check: run with `NIBLIT_LIVE_HEALTH` set to the
    /// body of the owning Core's `/health`, so the real command path accepts the
    /// identity the running Core actually reports. Skipped when unset.
    #[test]
    fn accepts_the_live_core_health_identity() {
        let Ok(raw) = std::env::var("NIBLIT_LIVE_HEALTH") else { return };
        let live: serde_json::Value = serde_json::from_str(&raw).expect("live health must be JSON");
        let binding = binding_from_health(&live).expect("the live Core identity must be accepted");
        assert_eq!(binding["core_pid"], live["process_id"]);
        assert_eq!(binding["instance"], live["desktop_instance"]);
    }

    #[test]
    fn rejects_a_service_that_is_not_niblit() {
        let mut value = health();
        value["service"] = json!("other");
        assert!(binding_from_health(&value).is_err());
    }

}

#[cfg(test)]
mod skill_mirror_parity_tests {
    use super::console_commands::measure_skill_mirror_parity;
    use sha2::{Digest, Sha256};
    use std::collections::{BTreeMap, BTreeSet, HashSet};
    use std::path::Path;

    /// Drives the real async command in-process: no window, no server, no GUI.
    fn measure() -> Result<super::SkillMirrorParityResult, String> {
        tauri::async_runtime::block_on(measure_skill_mirror_parity())
    }

    /// The four live mirrors production resolves, in the command's own order.
    const LIVE_MIRRORS: [(&str, &str); 4] = [
        (".freebuff/skills", r"D:\BountyForge\.freebuff\skills"),
        (".claude/skills", r"D:\BountyForge\.claude\skills"),
        (
            "integrations/freebuff/skills",
            r"D:\NiblitAIOS\integrations\freebuff\skills",
        ),
        (".agents/skills", r"D:\BountyForge\.agents\skills"),
    ];

    /// Independent walker: the expected counts must not come from the code under
    /// test, or the comparison would be self-fulfilling.
    fn count_skill_md(dir: &Path) -> usize {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return 0;
        };
        entries
            .flatten()
            .map(|entry| {
                let path = entry.path();
                if entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                    count_skill_md(&path)
                } else if path.file_name().and_then(|name| name.to_str()) == Some("SKILL.md") {
                    1
                } else {
                    0
                }
            })
            .sum()
    }

    // Runs the real command body in-process against the live D:\ mirrors, so
    // measured parity is proven without launching a GUI or server.
    #[test]
    fn reports_measured_parity_for_the_live_skill_mirrors() {
        let result = measure().expect("parity measurement should not fail");

        let present: Vec<(&str, &str, usize)> = LIVE_MIRRORS
            .iter()
            .filter(|(_, root)| Path::new(root).is_dir())
            .map(|(label, root)| (*label, *root, count_skill_md(Path::new(root))))
            .collect();
        assert!(
            !present.is_empty(),
            "no live skill mirror exists on this host"
        );
        // The command covers a fixed set of four mirrors. Asserting the count
        // means a mirror that silently disappears shows up as a failure rather
        // than a smaller "parity" number nobody notices.
        assert_eq!(
            present.len(),
            LIVE_MIRRORS.len(),
            "all configured skill mirrors must exist; a missing one would shrink the parity set"
        );

        let expected: BTreeMap<&str, usize> = present
            .iter()
            .map(|(label, _, count)| (*label, *count))
            .collect();
        let reported: BTreeMap<&str, usize> = result
            .source_counts
            .iter()
            .map(|(label, count)| (label.as_str(), *count))
            .collect();

        // Only mirrors that exist on disk may be reported, and each must report
        // the file count an independent walk of that same tree finds.
        assert_eq!(
            reported, expected,
            "per-mirror SKILL.md counts must match an independent walk of the live roots"
        );
        assert_eq!(
            reported.len(),
            LIVE_MIRRORS.len(),
            "the measurement must cover exactly the configured skill directories"
        );

        let counted = expected.values().sum::<usize>();
        assert_eq!(result.total, counted, "total must be the sum of the mirror counts");
        assert!(result.total > 0, "no live SKILL.md files were counted");
        assert!(result.measured, "a non-empty result must report measured parity");
        assert_eq!(result.all_paths.len(), result.total);

        assert!(
            result.all_paths.iter().all(|path| path.ends_with("SKILL.md")),
            "only SKILL.md files may contribute to parity"
        );
        assert_eq!(
            result.all_paths.iter().collect::<HashSet<_>>().len(),
            result.all_paths.len(),
            "no SKILL.md path may be counted twice"
        );
        for path in &result.all_paths {
            assert!(
                present.iter().any(|(_, root, _)| path.starts_with(root)),
                "{path} did not come from one of the four live mirrors"
            );
        }

        let mut sorted = result.all_paths.clone();
        sorted.sort();
        assert_eq!(sorted, result.all_paths, "paths must be hashed in stable order");

        let mut hasher = Sha256::new();
        for path in &result.all_paths {
            let content = std::fs::read(path).unwrap_or_else(|_| panic!("cannot read {path}"));
            hasher.update(&content);
        }
        let recomputed = format!("{:x}", hasher.finalize());
        assert_eq!(recomputed.len(), 64);
        assert_eq!(
            recomputed, result.combined_hash,
            "the reported digest must cover every counted SKILL.md in sorted order"
        );
    }

    // Calls the blocking measurement directly, with no async runtime at all.
    // This is the narrowest proof that the live D:\ mirrors are read in-process.
    #[test]
    fn blocking_measurement_reads_the_live_mirrors_without_a_runtime() {
        let result = super::console_commands::measure_skill_mirror_parity_blocking()
            .expect("blocking parity measurement should not fail");
        let expected = LIVE_MIRRORS
            .iter()
            .filter(|(_, root)| Path::new(root).is_dir())
            .map(|(_, root)| count_skill_md(Path::new(root)))
            .sum::<usize>();

        assert_eq!(result.total, expected);
        assert!(result.measured);
        assert_eq!(result.all_paths.len(), result.total);
        assert!(
            result.all_paths.iter().all(|path| path.ends_with("SKILL.md")),
            "only SKILL.md files may contribute to parity"
        );
    }

    /// Names of the skill directories that hold a SKILL.md, derived from disk so
    /// the expected sets never come from the code under test.
    fn skill_names(root: &str) -> BTreeSet<String> {
        fn walk(dir: &Path, out: &mut BTreeSet<String>) {
            let Ok(entries) = std::fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                    walk(&path, out);
                } else if path.file_name().and_then(|name| name.to_str()) == Some("SKILL.md") {
                    if let Some(name) = path
                        .parent()
                        .and_then(|parent| parent.file_name())
                        .and_then(|name| name.to_str())
                    {
                        out.insert(name.to_string());
                    }
                }
            }
        }
        let mut out = BTreeSet::new();
        walk(Path::new(root), &mut out);
        out
    }

    // The live trees do not hold parity today: `.agents/skills` carries three
    // skills the other mirrors do not. This records the concrete state the
    // command measures, so the divergence is asserted rather than assumed away
    // by a count-vs-count comparison. When the mirrors are intentionally
    // changed, re-record these values from the printed measurement.
    #[test]
    fn reports_the_live_mismatch_between_the_skill_mirrors() {
        let result = measure().expect("parity measurement should not fail");
        let reported: BTreeMap<&str, usize> = result
            .source_counts
            .iter()
            .map(|(label, count)| (label.as_str(), *count))
            .collect();

        println!(
            "measured={} total={} hash={}",
            result.measured, result.total, result.combined_hash
        );
        for (label, count) in &reported {
            println!("mirror {label}: {count} SKILL.md");
        }

        // Recorded state of the live D:\ trees on 2026-12-08.
        assert_eq!(reported.get(".freebuff/skills"), Some(&24), "mirror: {reported:?}");
        assert_eq!(reported.get(".claude/skills"), Some(&24), "mirror: {reported:?}");
        assert_eq!(
            reported.get("integrations/freebuff/skills"),
            Some(&24),
            "mirror: {reported:?}"
        );
        assert_eq!(reported.get(".agents/skills"), Some(&27), "mirror: {reported:?}");
        assert_eq!(result.total, 99, "mirror: {reported:?}");
        assert!(result.measured);

        // The three 24-skill trees are a genuine mirror set: same skill names.
        let base = skill_names(LIVE_MIRRORS[0].1);
        assert_eq!(base.len(), 24);
        assert_eq!(skill_names(LIVE_MIRRORS[1].1), base, ".claude must mirror .freebuff");
        assert_eq!(
            skill_names(LIVE_MIRRORS[2].1),
            base,
            "integrations/freebuff must mirror .freebuff"
        );

        // The concrete mismatch: exactly these three skills exist only in .agents.
        let extras: BTreeSet<String> = skill_names(LIVE_MIRRORS[3].1)
            .difference(&base)
            .cloned()
            .collect();
        println!(".agents/skills extras: {extras:?}");
        let expected: BTreeSet<String> = [
            "bountyforge-doctor-and-niblit-debugger",
            "niblit-full-cognition-gguf-bountyforge-suite",
            "niblit-mt5-cognition-gguf-suite",
        ]
        .iter()
        .map(|name| name.to_string())
        .collect();
        assert_eq!(
            extras, expected,
            "the .agents/skills divergence changed; record the new measured mismatch"
        );
        assert!(
            result.total == 99 && extras.len() == 3,
            "the mismatch must be reported, not hidden"
        );
    }

    #[test]
    fn repeat_measurements_report_the_same_parity() {
        let first = measure().expect("parity measurement should not fail");
        let second = measure().expect("parity measurement should not fail");

        assert_eq!(first.total, second.total);
        assert_eq!(first.source_counts, second.source_counts);
        assert_eq!(first.all_paths, second.all_paths);
        assert_eq!(first.combined_hash, second.combined_hash);
        assert_eq!(first.measured, second.measured);
    }
}
