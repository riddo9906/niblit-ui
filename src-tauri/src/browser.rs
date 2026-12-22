//! Embedded browser views for the Browser workspace.
//!
//! Each browser tab is a real child WebView2 view owned by the main window. It
//! uses Tauri's official multi-webview API (`Window::add_child` +
//! `WebviewBuilder`), which is why `tauri` enables the `unstable` feature in
//! `Cargo.toml`. There is no iframe, no image and no fake page here: the same
//! engine that draws the Niblit shell draws the page.
//!
//! Safety posture:
//! - only `http` and `https` URLs are accepted, in the create command, in the
//!   navigate command and in the navigation handler (so `file:`, `data:`,
//!   `javascript:` and `tauri:` targets never load);
//! - downloads are refused unless the operator enables them in Browser settings;
//! - a new-window request is refused and reported to the UI, which opens it as
//!   a Niblit tab instead;
//! - ad/tracker blocking is enforced at the WebView2 network layer with a
//!   `WebResourceRequested` filter (not CSS hiding);
//! - the Rust host executes only approved Core actions; it never authorizes a
//!   model request. Core owns approval, audit and records.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, Window};

/// Prefix of every browser child view label, so `close_all` never touches the shell.
const LABEL_PREFIX: &str = "niblit-browser-";
const RUFFLE_PREFIX: &str = "niblit-ruffle-";
const HOME_WINDOW: &str = "main";

// ── settings / prefs ─────────────────────────────────────────────────────

#[derive(Clone, Debug, serde::Deserialize, serde::Serialize)]
#[serde(default)]
pub struct BrowserPrefs {
    pub profile: String,
    pub adblock_enabled: bool,
    pub adblock_allowlist: Vec<String>,
    pub downloads_enabled: bool,
    pub gpu_mode: String,
    pub default_zoom: f64,
}

impl Default for BrowserPrefs {
    fn default() -> Self {
        Self {
            profile: "default".to_string(),
            adblock_enabled: true,
            adblock_allowlist: Vec::new(),
            downloads_enabled: false,
            gpu_mode: "default".to_string(),
            default_zoom: 1.0,
        }
    }
}

fn prefs_cell() -> &'static Mutex<BrowserPrefs> {
    static PREFS: OnceLock<Mutex<BrowserPrefs>> = OnceLock::new();
    PREFS.get_or_init(|| Mutex::new(BrowserPrefs::default()))
}

fn prefs_snapshot() -> BrowserPrefs {
    prefs_cell().lock().map(|p| p.clone()).unwrap_or_default()
}

fn page_hosts() -> &'static Mutex<HashMap<String, String>> {
    static HOSTS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    HOSTS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn remember_page(tab_id: &str, url: &str) {
    if let Ok(mut hosts) = page_hosts().lock() {
        hosts.insert(tab_id.to_string(), url.to_string());
    }
}

fn page_url_for(tab_id: &str) -> String {
    page_hosts()
        .lock()
        .ok()
        .and_then(|hosts| hosts.get(tab_id).cloned())
        .unwrap_or_default()
}

// ── ad blocking (network layer) ──────────────────────────────────────────

static BLOCKED_COUNT: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Default)]
struct Blocklist {
    domains: Vec<String>,
    patterns: Vec<String>,
}

impl Blocklist {
    fn parse(text: &str) -> Self {
        let mut list = Blocklist::default();
        for raw in text.lines() {
            let line = raw.trim();
            if line.is_empty() || line.starts_with('!') || line.starts_with('[') || line.starts_with('#') {
                continue;
            }
            if line.starts_with("@@") || line.contains("##") || line.contains("#@#") || line.contains("#?#") {
                continue; // cosmetic rules are not request blocking
            }
            if let Some(rest) = line.strip_prefix("||") {
                let domain = rest
                    .split(['^', '/', '$'])
                    .next()
                    .unwrap_or("")
                    .trim()
                    .trim_start_matches('*')
                    .trim_end_matches('*')
                    .to_ascii_lowercase();
                if !domain.is_empty()
                    && domain.len() <= 253
                    && domain
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
                {
                    list.domains.push(domain);
                }
                continue;
            }
            let cleaned = line.trim_start_matches('|').split('$').next().unwrap_or("").trim();
            if cleaned.len() >= 3 {
                list.patterns.push(cleaned.to_ascii_lowercase());
            }
        }
        list.domains.sort();
        list.domains.dedup();
        list
    }

    fn host_matches(&self, host: &str) -> bool {
        let host = host.to_ascii_lowercase();
        self.domains.iter().any(|domain| {
            host == *domain || host.ends_with(&format!(".{domain}"))
        })
    }

    fn url_matches(&self, url: &str) -> bool {
        let lowered = url.to_ascii_lowercase();
        self.patterns.iter().any(|pattern| {
            if let Some((prefix, suffix)) = pattern.split_once('*') {
                lowered.starts_with(prefix) && lowered.contains(suffix)
            } else {
                lowered.contains(pattern)
            }
        })
    }
}

fn blocklist() -> &'static Blocklist {
    static LIST: OnceLock<Blocklist> = OnceLock::new();
    LIST.get_or_init(|| Blocklist::parse(include_str!("../adblock-list.txt")))
}

fn host_allowed(host: &str, allowlist: &[String]) -> bool {
    let host = host.to_ascii_lowercase();
    allowlist.iter().any(|entry| {
        let entry = entry.trim().to_ascii_lowercase();
        !entry.is_empty() && (host == entry || host.ends_with(&format!(".{entry}")))
    })
}

/// Decide one network request. Pure function so it is unit-tested.
fn should_block(raw_url: &str, page_url: &str, prefs: &BrowserPrefs, list: &Blocklist) -> bool {
    if !prefs.adblock_enabled {
        return false;
    }
    let Ok(url) = url::Url::parse(raw_url) else { return false };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = url.host_str().map(|h| h.to_ascii_lowercase()) else { return false };
    let page_host = url::Url::parse(page_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_default();
    if !page_host.is_empty() && host_allowed(&page_host, &prefs.adblock_allowlist) {
        return false;
    }
    if !page_host.is_empty() && host == page_host {
        return false; // never break the page's own first-party resources
    }
    list.host_matches(&host) || list.url_matches(raw_url)
}

#[cfg(windows)]
fn install_adblock(webview: &tauri::Webview, app: &AppHandle, tab_id: &str) {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
    use webview2_com::{take_pwstr, WebResourceRequestedEventHandler};
    use windows::core::{HSTRING, PCWSTR, PWSTR};

    let app_handle = app.clone();
    let tab = tab_id.to_string();
    let _ = webview.with_webview(move |platform| {
        // SAFETY: documented WebView2 COM calls on the UI thread.
        unsafe {
            let controller = platform.controller();
            let environment = platform.environment();
            let Ok(core) = controller.CoreWebView2() else { return };
            let filter = HSTRING::from("*");
            let _ = core.AddWebResourceRequestedFilter(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
            let env = environment.clone();
            let app_cb = app_handle.clone();
            let tab_cb = tab.clone();
            let handler = WebResourceRequestedEventHandler::create(Box::new(move |_sender, args| {
                let Some(args) = args else { return Ok(()) };
                let request = args.Request()?;
                let mut uri_ptr = PWSTR::null();
                request.Uri(&mut uri_ptr)?;
                let uri = take_pwstr(uri_ptr);
                let prefs = prefs_snapshot();
                if should_block(&uri, &page_url_for(&tab_cb), &prefs, blocklist()) {
                    let count = BLOCKED_COUNT.fetch_add(1, Ordering::SeqCst) + 1;
                    let headers = HSTRING::from(
                        "Content-Type: text/plain\r\nAccess-Control-Allow-Origin: *\r\n",
                    );
                    let reason = HSTRING::from("Blocked by Niblit ad blocker");
                    if let Ok(response) = env.CreateWebResourceResponse(
                        None,
                        403,
                        PCWSTR(reason.as_ptr()),
                        PCWSTR(headers.as_ptr()),
                    ) {
                        let _ = args.SetResponse(&response);
                        let _ = app_cb.emit(
                            "browser://adblock",
                            serde_json::json!({
                                "tab_id": tab_cb,
                                "url": uri,
                                "count": count,
                            }),
                        );
                    }
                }
                Ok(())
            }));
            let mut token: i64 = 0;
            let _ = core.add_WebResourceRequested(&handler, &mut token);
        }
    });
}

#[cfg(not(windows))]
fn install_adblock(_webview: &tauri::Webview, _app: &AppHandle, _tab_id: &str) {}

// ── URL / label rules ────────────────────────────────────────────────────

/// A label is derived from a Core tab id. Only ASCII alphanumerics and `-`
/// survive, so a tab id can never smuggle a second path or a label clash.
fn view_label(tab_id: &str) -> Result<String, String> {
    let cleaned: String = tab_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' })
        .take(64)
        .collect();
    if cleaned.trim_matches('-').is_empty() {
        return Err("A browser tab id is required".to_string());
    }
    Ok(format!("{LABEL_PREFIX}{cleaned}"))
}

fn ruffle_label(tab_id: &str) -> Result<String, String> {
    let cleaned: String = tab_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' })
        .take(48)
        .collect();
    if cleaned.trim_matches('-').is_empty() {
        return Err("A browser tab id is required".to_string());
    }
    Ok(format!("{RUFFLE_PREFIX}{cleaned}"))
}

/// The one URL rule: a web page is `http` or `https`. Everything else — local
/// files, data URLs, `javascript:` and internal `tauri:` addresses — is refused.
fn parse_web_url(raw: &str) -> Result<url::Url, String> {
    let parsed = url::Url::parse(raw.trim()).map_err(|_| "Invalid browser URL".to_string())?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        other => Err(format!("The browser opens http and https pages only; {other}: is refused")),
    }
}

fn is_allowed_url(url: &url::Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

fn origin_of(url: &url::Url) -> String {
    match (url.host_str(), url.port()) {
        (Some(host), Some(port)) => format!("{}://{}:{}", url.scheme(), host.to_ascii_lowercase(), port),
        (Some(host), None) => format!("{}://{}", url.scheme(), host.to_ascii_lowercase()),
        _ => String::new(),
    }
}

fn main_window(app: &AppHandle) -> Result<Window, String> {
    app.get_window(HOME_WINDOW)
        .ok_or_else(|| "The Niblit main window is not available".to_string())
}

fn existing(app: &AppHandle, label: &str) -> Option<tauri::Webview> {
    app.get_webview(label)
}

fn place(webview: &tauri::Webview, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    let width = width.max(1.0);
    let height = height.max(1.0);
    webview
        .set_position(LogicalPosition::new(x, y))
        .map_err(|_| "Could not position the browser view".to_string())?;
    webview
        .set_size(LogicalSize::new(width, height))
        .map_err(|_| "Could not size the browser view".to_string())?;
    Ok(())
}

/// Portable WebView2 profile directory under the app data directory.
fn profile_directory(app: &AppHandle, profile: &str) -> PathBuf {
    let base = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("niblit-ui"));
    let cleaned: String = profile
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '-' })
        .take(32)
        .collect();
    let name = if cleaned.trim_matches('-').is_empty() { "default".to_string() } else { cleaned };
    let dir = base.join("browser").join("profiles").join(name);
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn window_client_size(window: &Window) -> (f64, f64) {
    let scale = window.scale_factor().unwrap_or(1.0).max(0.1);
    match window.inner_size() {
        Ok(size) => (
            (size.width as f64 / scale).max(1.0),
            (size.height as f64 / scale).max(1.0),
        ),
        Err(_) => (1280.0, 800.0),
    }
}

/// Stretch every browser view (and Ruffle view) to the whole window client area.
/// Used when the window enters full screen so no DOM zoom, scroll or layout
/// rounding can leave a gap around the page view.
fn fill_browser_views(app: &AppHandle) {
    let Ok(window) = main_window(app) else { return };
    let (width, height) = window_client_size(&window);
    let labels: Vec<String> = app
        .webviews()
        .into_iter()
        .map(|(label, _)| label)
        .filter(|label| label.starts_with(LABEL_PREFIX) || label.starts_with(RUFFLE_PREFIX))
        .collect();
    for label in labels {
        if let Some(webview) = app.get_webview(&label) {
            let _ = place(&webview, 0.0, 0.0, width, height);
        }
    }
}

fn schedule_fill_browser_views(app: &AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        // The OS applies the full screen frame a moment after the call; refill
        // twice so the views match the final client rectangle.
        std::thread::sleep(Duration::from_millis(120));
        fill_browser_views(&handle);
        std::thread::sleep(Duration::from_millis(450));
        fill_browser_views(&handle);
    });
}

/// When the main window is full screen, ignore renderer bounds and use the full
/// client area. This is the authoritative full screen size.
fn fullscreen_bounds(app: &AppHandle, x: f64, y: f64, width: f64, height: f64) -> (f64, f64, f64, f64) {
    let Ok(window) = main_window(app) else { return (x, y, width, height) };
    if window.is_fullscreen().unwrap_or(false) {
        let (w, h) = window_client_size(&window);
        (0.0, 0.0, w, h)
    } else {
        (x, y, width, height)
    }
}

fn gpu_args(mode: &str) -> Option<String> {
    match mode {
        "disabled" => Some("--disable-gpu --disable-gpu-compositing".to_string()),
        "low_power" => Some("--force-low-power-gpu".to_string()),
        _ => None,
    }
}

fn build_webview(
    app: &AppHandle,
    label: &str,
    url: &url::Url,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<tauri::Webview, String> {
    let window = main_window(app)?;
    let tab_id = label.trim_start_matches(LABEL_PREFIX).to_string();
    let prefs = prefs_snapshot();
    let data_dir = profile_directory(app, &prefs.profile);

    let app_load = app.clone();
    let tab_load = tab_id.clone();
    let app_popup = app.clone();
    let tab_popup = tab_id.clone();
    let app_title = app.clone();
    let tab_title = tab_id.clone();
    let app_download = app.clone();
    let tab_download = tab_id.clone();

    let mut builder = WebviewBuilder::new(label.to_string(), WebviewUrl::External(url.clone()))
        .data_directory(data_dir)
        .on_navigation(|target| is_allowed_url(target))
        .on_new_window(move |target, _features| {
            // A popup never opens a window of its own. The UI turns it into a
            // Niblit tab, so the person keeps one browser surface.
            if is_allowed_url(&target) {
                let _ = app_popup.emit(
                    "browser://popup",
                    serde_json::json!({ "tab_id": tab_popup, "url": target.as_str() }),
                );
            }
            NewWindowResponse::Deny
        })
        .on_page_load(move |_webview, payload| {
            let phase = match payload.event() {
                PageLoadEvent::Started => "Started",
                PageLoadEvent::Finished => "Finished",
            };
            remember_page(&tab_load, payload.url().as_str());
            let _ = app_load.emit(
                "browser://page-load",
                serde_json::json!({
                    "tab_id": tab_load,
                    "url": payload.url().as_str(),
                    "event": phase,
                }),
            );
        })
        .on_document_title_changed(move |_webview, title| {
            let _ = app_title.emit(
                "browser://title",
                serde_json::json!({ "tab_id": tab_title, "title": title }),
            );
        })
        .on_download(move |_webview, event| {
            let allow = prefs_snapshot().downloads_enabled;
            if let DownloadEvent::Requested { url, .. } = event {
                if allow {
                    let _ = app_download.emit(
                        "browser://download-started",
                        serde_json::json!({ "tab_id": tab_download, "url": url.as_str() }),
                    );
                } else {
                    let _ = app_download.emit(
                        "browser://download-refused",
                        serde_json::json!({ "tab_id": tab_download, "url": url.as_str() }),
                    );
                }
            }
            allow
        })
        .zoom_hotkeys_enabled(true);
    if let Some(args) = gpu_args(&prefs.gpu_mode) {
        builder = builder.additional_browser_args(&args);
    }

    let webview = window
        .add_child(
            builder,
            LogicalPosition::new(x.max(0.0), y.max(0.0)),
            LogicalSize::new(width.max(1.0), height.max(1.0)),
        )
        .map_err(|error| format!("Could not create the embedded browser view: {error}"))?;
    if prefs.default_zoom.is_finite() {
        let _ = webview.set_zoom(prefs.default_zoom.clamp(0.25, 3.0));
    }
    install_adblock(&webview, app, &tab_id);
    install_fullscreen_keys(&webview, app, &tab_id);
    Ok(webview)
}

// ── full screen ──────────────────────────────────────────────────────────

/// Decide the next full screen state for one key press inside a page.
/// F11 toggles; Escape only leaves full screen; other keys do nothing.
fn fullscreen_after_key(key: &str, active: bool) -> Option<bool> {
    match key {
        "F11" => Some(!active),
        "Escape" => if active { Some(false) } else { None },
        _ => None,
    }
}

/// Apply one full screen key press from a browser view. Returns true when the
/// host consumed the key (F11), so the page does not also act on it. Escape is
/// left for the page as well, so a site's own video full screen also exits.
fn fullscreen_key_action(app: &AppHandle, tab_id: &str, key: &str) -> bool {
    let Ok(window) = main_window(app) else { return false };
    let active = window.is_fullscreen().unwrap_or(false);
    let Some(next) = fullscreen_after_key(key, active) else { return false };
    if window.set_fullscreen(next).is_ok() {
        fill_browser_views(app);
        schedule_fill_browser_views(app);
        let _ = app.emit(
            "browser://fullscreen",
            serde_json::json!({ "fullscreen": next, "tab_id": tab_id }),
        );
    }
    key == "F11"
}

/// Watch the WebView2 controller for F11 and Escape. The browser views are
/// outside the Tauri IPC allow list on purpose (remote page content must never
/// receive Tauri IPC), so the shortcut is handled natively at the controller.
/// WebView2's own full screen API (for example a video player button) is not
/// changed.
#[cfg(windows)]
fn install_fullscreen_keys(webview: &tauri::Webview, app: &AppHandle, tab_id: &str) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
    };
    use webview2_com::AcceleratorKeyPressedEventHandler;

    let app_handle = app.clone();
    let tab = tab_id.to_string();
    let _ = webview.with_webview(move |platform| {
        // SAFETY: documented WebView2 COM calls on the UI thread.
        unsafe {
            let controller = platform.controller();
            let app_cb = app_handle.clone();
            let tab_cb = tab.clone();
            let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_sender, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                if args.KeyEventKind(&mut kind).is_err() {
                    return Ok(());
                }
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                    && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                {
                    return Ok(());
                }
                let mut vk: u32 = 0;
                if args.VirtualKey(&mut vk).is_err() {
                    return Ok(());
                }
                let key = match vk {
                    0x7A => "F11",   // VK_F11
                    0x1B => "Escape", // VK_ESCAPE
                    _ => return Ok(()),
                };
                if fullscreen_key_action(&app_cb, &tab_cb, key) {
                    let _ = args.SetHandled(true);
                }
                Ok(())
            }));
            let mut token: i64 = 0;
            let _ = controller.add_AcceleratorKeyPressed(&handler, &mut token);
        }
    });
}

#[cfg(not(windows))]
fn install_fullscreen_keys(_webview: &tauri::Webview, _app: &AppHandle, _tab_id: &str) {}

// ── page inspection / interaction scripts ────────────────────────────────

const INSPECTION_SCRIPT: &str = r#"(function(){
  try {
    var sel = '';
    try { sel = window.getSelection ? String(window.getSelection().toString()) : ''; } catch (e) { sel = ''; }
    var links = [];
    try {
      links = [].slice.call(document.querySelectorAll('a[href]')).slice(0, 40).map(function (a) {
        return { href: String(a.href).slice(0, 2048), text: String(a.textContent || '').trim().slice(0, 160) };
      });
    } catch (e) { links = []; }
    var interactive = [];
    try {
      function selFor(el) {
        if (el.id) return '#' + CSS.escape(el.id);
        var name = el.getAttribute('name');
        if (name) return el.tagName.toLowerCase() + '[name="' + name.replace(/"/g, '\\"') + '"]';
        var path = el.tagName.toLowerCase();
        var parent = el.parentElement;
        if (parent) {
          var same = [].slice.call(parent.children).filter(function (c) { return c.tagName === el.tagName; });
          if (same.length > 1) path += ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
        }
        return path;
      }
      var nodes = document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [onclick]');
      interactive = [].slice.call(nodes).filter(function (el) {
        var r = el.getBoundingClientRect();
        var st = window.getComputedStyle(el);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
      }).slice(0, 60).map(function (el) {
        return {
          tag: el.tagName.toLowerCase(),
          role: String(el.getAttribute('role') || ''),
          type: String(el.getAttribute('type') || ''),
          text: String(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 120),
          selector: selFor(el).slice(0, 400),
          href: el.href ? String(el.href).slice(0, 2048) : ''
        };
      });
    } catch (e) { interactive = []; }
    var flash = [];
    try {
      [].slice.call(document.querySelectorAll('object, embed')).forEach(function (el) {
        var type = String(el.getAttribute('type') || el.getAttribute('src') || '').toLowerCase();
        var data = String(el.getAttribute('data') || el.getAttribute('src') || '');
        if (type.indexOf('shockwave') >= 0 || type.indexOf('flash') >= 0 || /\.swf(\?|$)/i.test(data)) {
          flash.push({ url: data.slice(0, 2048), kind: 'plugin', title: String(el.getAttribute('title') || document.title || '').slice(0, 200) });
        }
      });
      [].slice.call(document.querySelectorAll('a[href]')).forEach(function (a) {
        var href = String(a.href || '');
        if (/\.swf(\?|$)/i.test(href)) {
          flash.push({ url: href.slice(0, 2048), kind: 'swf_link', title: String(a.textContent || '').trim().slice(0, 200) });
        }
      });
      if (/\.swf(\?|$)/i.test(String(location.href))) {
        flash.push({ url: String(location.href).slice(0, 2048), kind: 'swf_page', title: String(document.title || '').slice(0, 200) });
      }
      var seen = {};
      flash = flash.filter(function (f) { if (!f.url || seen[f.url]) return false; seen[f.url] = 1; return true; }).slice(0, 20);
    } catch (e) { flash = []; }
    var metadata = {};
    try {
      ['description', 'og:title', 'og:description', 'author', 'keywords'].forEach(function (name) {
        var node = document.querySelector('meta[name="' + name + '"], meta[property="' + name + '"]');
        if (node) metadata[name] = String(node.getAttribute('content') || '');
      });
    } catch (e) { metadata = {}; }
    var body = '';
    try { body = document.body ? String(document.body.innerText || '') : ''; } catch (e) { body = ''; }
    var scrollX = 0, scrollY = 0;
    try { scrollX = Math.round(window.scrollX || 0); scrollY = Math.round(window.scrollY || 0); } catch (e) {}
    return JSON.stringify({
      url: String(location.href),
      title: String(document.title || ''),
      ready_state: String(document.readyState || ''),
      selected_text: sel.slice(0, 4000),
      main_text: body.slice(0, 20000),
      links: links,
      interactive: interactive,
      flash: flash,
      metadata: metadata,
      scroll_x: scrollX,
      scroll_y: scrollY
    });
  } catch (error) {
    return JSON.stringify({
      url: String(location.href), title: String(document.title || ''), ready_state: 'error',
      selected_text: '', main_text: 'inspection failed: ' + String(error), links: [],
      interactive: [], flash: [], metadata: {}, scroll_x: 0, scroll_y: 0
    });
  }
})()"#;

/// Build the page-side script for one bounded, already-approved action.
fn action_script(action: &str, arguments: &serde_json::Value) -> Result<String, String> {
    let selector = arguments.get("selector").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let text = arguments.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let direction = arguments.get("direction").and_then(|v| v.as_str()).unwrap_or("down").to_string();
    let amount = arguments.get("amount").and_then(|v| v.as_i64()).unwrap_or(600).clamp(1, 3000);
    let submit = arguments.get("submit").and_then(|v| v.as_bool()).unwrap_or(false);
    let sel_json = serde_json::to_string(&selector).map_err(|_| "invalid selector".to_string())?;
    let text_json = serde_json::to_string(&text).map_err(|_| "invalid text".to_string())?;
    let body = match action {
        "click" => format!(
            "var el = document.querySelector({sel_json}); if (!el) return fail('element_not_found'); \
             el.scrollIntoView({{block:'center'}}); el.click(); return ok({{tag: el.tagName.toLowerCase()}});"
        ),
        "type" => format!(
            "var el = document.querySelector({sel_json}); if (!el) return fail('element_not_found'); \
             el.scrollIntoView({{block:'center'}}); el.focus(); \
             if ('value' in el) {{ el.value = {text_json}; }} else {{ el.textContent = {text_json}; }} \
             el.dispatchEvent(new Event('input', {{bubbles:true}})); el.dispatchEvent(new Event('change', {{bubbles:true}})); \
             var submitted = false; \
             if ({submit} && el.form) {{ submitted = true; if (el.form.requestSubmit) el.form.requestSubmit(); else el.form.submit(); }} \
             return ok({{tag: el.tagName.toLowerCase(), submitted: submitted}});"
        ),
        "scroll" => format!(
            "var dir = {}; var amt = {}; \
             if (dir === 'top') window.scrollTo(0, 0); else if (dir === 'bottom') window.scrollTo(0, document.body.scrollHeight); \
             else if (dir === 'up') window.scrollBy(0, -amt); else window.scrollBy(0, amt); \
             return ok({{x: window.scrollX, y: window.scrollY}});",
            serde_json::to_string(&direction).map_err(|_| "invalid direction".to_string())?,
            amount
        ),
        "click_at" => {
            let x = arguments.get("x").and_then(|v| v.as_f64()).unwrap_or(-1.0);
            let y = arguments.get("y").and_then(|v| v.as_f64()).unwrap_or(-1.0);
            if !x.is_finite() || !y.is_finite() || x < 0.0 || y < 0.0 || x > 10000.0 || y > 10000.0 {
                return Err("invalid_point".to_string());
            }
            format!(
                "var x = {x}; var y = {y}; var el = document.elementFromPoint(x, y); \
                 if (!el) return fail('no_element_at_point'); \
                 var opts = {{bubbles:true, cancelable:true, clientX:x, clientY:y, button:0, view:window}}; \
                 try {{ el.dispatchEvent(new MouseEvent('mousedown', opts)); el.dispatchEvent(new MouseEvent('mouseup', opts)); el.dispatchEvent(new MouseEvent('click', opts)); }} \
                 catch (e) {{ return fail('click_failed'); }} \
                 return ok({{tag: el.tagName.toLowerCase(), x:x, y:y}});"
            )
        }
        "key" => {
            let key = arguments.get("key").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            if key.is_empty() || key.len() > 20 || !key.chars().all(|c| c.is_ascii_alphanumeric()) {
                return Err("invalid_key".to_string());
            }
            let key_json = serde_json::to_string(&key).map_err(|_| "invalid key".to_string())?;
            format!(
                "var key = {key_json}; var code = key; \
                 if (/^[a-zA-Z]$/.test(key)) code = 'Key' + key.toUpperCase(); \
                 else if (/^[0-9]$/.test(key)) code = 'Digit' + key; \
                 var realKey = key === 'Space' ? ' ' : key; \
                 var target = document.activeElement || document.body || document.documentElement; \
                 try {{ \
                   target.dispatchEvent(new KeyboardEvent('keydown', {{key: realKey, code: code, bubbles:true, cancelable:true}})); \
                   if (realKey.length === 1) target.dispatchEvent(new KeyboardEvent('keypress', {{key: realKey, code: code, bubbles:true, cancelable:true}})); \
                   target.dispatchEvent(new KeyboardEvent('keyup', {{key: realKey, code: code, bubbles:true, cancelable:true}})); \
                 }} catch (e) {{ return fail('key_failed'); }} \
                 return ok({{key: realKey, code: code, target: target.tagName ? target.tagName.toLowerCase() : 'window'}});"
            )
        }
        other => return Err(format!("unsupported browser action: {other}")),
    };
    Ok(format!(
        "(function(){{ function ok(v){{ return JSON.stringify({{ok:true, observation:v||{{}}}}); }} \
         function fail(code){{ return JSON.stringify({{ok:false, error:String(code)}}); }} \
         try {{ {body} }} catch (e) {{ return fail(String(e)); }} }})()"
    ))
}

fn run_eval_script(
    app: &AppHandle,
    webview: &tauri::Webview,
    event: &str,
    request_id: String,
    script: String,
) {
    let app_ok = app.clone();
    let app_err = app.clone();
    let req_ok = request_id.clone();
    let req_err = request_id;
    let event_name = event.to_string();
    let event_err = event_name.clone();
    let placed = webview.eval_with_callback(script, move |raw| {
        let text = serde_json::from_str::<String>(&raw).unwrap_or(raw);
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap_or_else(|_| {
            serde_json::json!({ "ok": false, "error": "unreadable_result" })
        });
        let _ = app_ok.emit(
            &event_name,
            serde_json::json!({ "request_id": req_ok, "ok": parsed.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
                                "observation": parsed.get("observation").cloned().unwrap_or(serde_json::Value::Null),
                                "error": parsed.get("error").cloned().unwrap_or(serde_json::Value::Null) }),
        );
    });
    if let Err(error) = placed {
        let _ = app_err.emit(
            &event_err,
            serde_json::json!({ "request_id": req_err, "ok": false, "error": format!("script could not run: {error}") }),
        );
    }
}

/// Run a document inspection in the page and report it back as one event.
fn run_inspection(app: &AppHandle, webview: &tauri::Webview, tab_id: String, request_id: String) {
    let app = app.clone();
    let retry_app = app.clone();
    let retry_tab = tab_id.clone();
    let retry_request = request_id.clone();
    let placed = webview.eval_with_callback(INSPECTION_SCRIPT.to_string(), move |raw| {
        // The runtime wraps the returned string once more in JSON quotes.
        let text = serde_json::from_str::<String>(&raw).unwrap_or(raw);
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap_or_else(|_| {
            serde_json::json!({
                "url": "", "title": "", "ready_state": "unreadable", "selected_text": "",
                "main_text": "", "links": [], "interactive": [], "flash": [], "metadata": {}
            })
        });
        let _ = app.emit(
            "browser://inspection",
            serde_json::json!({
                "tab_id": tab_id,
                "request_id": request_id,
                "url": parsed.get("url").cloned().unwrap_or_default(),
                "title": parsed.get("title").cloned().unwrap_or_default(),
                "ready_state": parsed.get("ready_state").cloned().unwrap_or_default(),
                "selected_text": parsed.get("selected_text").cloned().unwrap_or_default(),
                "main_text": parsed.get("main_text").cloned().unwrap_or_default(),
                "links": parsed.get("links").cloned().unwrap_or_default(),
                "interactive": parsed.get("interactive").cloned().unwrap_or_default(),
                "flash": parsed.get("flash").cloned().unwrap_or_default(),
                "metadata": parsed.get("metadata").cloned().unwrap_or_default(),
                "scroll_x": parsed.get("scroll_x").and_then(|v| v.as_i64()).unwrap_or(0),
                "scroll_y": parsed.get("scroll_y").and_then(|v| v.as_i64()).unwrap_or(0),
            }),
        );
    });
    if let Err(error) = placed {
        let _ = retry_app.emit(
            "browser://inspection",
            serde_json::json!({
                "tab_id": retry_tab, "request_id": retry_request, "url": "", "title": "",
                "ready_state": "unavailable", "selected_text": "",
                "main_text": format!("inspection could not run: {error}"), "links": [],
                "interactive": [], "flash": [], "metadata": {}, "scroll_x": 0, "scroll_y": 0
            }),
        );
    }
}

// ── commands ─────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn browser_configure(settings: serde_json::Value) -> Result<BrowserPrefs, String> {
    let parsed: BrowserPrefs = serde_json::from_value(settings)
        .map_err(|_| "Invalid browser settings".to_string())?;
    let prefs = BrowserPrefs {
        profile: parsed.profile,
        adblock_enabled: parsed.adblock_enabled,
        adblock_allowlist: parsed.adblock_allowlist,
        downloads_enabled: parsed.downloads_enabled,
        gpu_mode: parsed.gpu_mode,
        default_zoom: if parsed.default_zoom.is_finite() {
            parsed.default_zoom.clamp(0.25, 3.0)
        } else {
            1.0
        },
    };
    if let Ok(mut cell) = prefs_cell().lock() {
        *cell = prefs.clone();
    }
    Ok(prefs)
}

#[tauri::command]
pub async fn browser_create(
    app: AppHandle,
    tab_id: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let target = parse_web_url(&url)?;
    let (x, y, width, height) = fullscreen_bounds(&app, x, y, width, height);
    if let Some(webview) = existing(&app, &label) {
        // Already alive from an earlier visit: reposition and show it. The page
        // is not reloaded, so leaving the workspace and coming back keeps it.
        place(&webview, x, y, width, height)?;
        webview.show().map_err(|_| "Could not show the browser view".to_string())?;
        return Ok(());
    }
    let webview = build_webview(&app, &label, &target, x, y, width, height)?;
    remember_page(&tab_id, target.as_str());
    webview
        .show()
        .map_err(|_| "Could not show the browser view".to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn browser_set_bounds(
    app: AppHandle,
    tab_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    let (x, y, width, height) = fullscreen_bounds(&app, x, y, width, height);
    place(&webview, x, y, width, height)
}

#[tauri::command]
pub async fn browser_show(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    webview.show().map_err(|_| "Could not show the browser view".to_string())
}

#[tauri::command]
pub async fn browser_hide(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let Some(webview) = existing(&app, &label) else { return Ok(()) };
    webview.hide().map_err(|_| "Could not hide the browser view".to_string())
}

#[tauri::command]
pub async fn browser_close(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let Some(webview) = existing(&app, &label) else { return Ok(()) };
    webview.close().map_err(|_| "Could not close the browser view".to_string())
}

#[tauri::command]
pub async fn browser_close_all(app: AppHandle) -> Result<usize, String> {
    let views: Vec<tauri::Webview> = app
        .webviews()
        .into_iter()
        .filter(|(label, _webview)| label.starts_with(LABEL_PREFIX) || label.starts_with(RUFFLE_PREFIX))
        .map(|(_label, webview)| webview)
        .collect();
    let mut closed = 0usize;
    for webview in views {
        if webview.close().is_ok() {
            closed += 1;
        }
    }
    Ok(closed)
}

#[tauri::command]
pub async fn browser_navigate(app: AppHandle, tab_id: String, url: String) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let target = parse_web_url(&url)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    remember_page(&tab_id, target.as_str());
    webview
        .navigate(target)
        .map_err(|_| "Could not navigate the embedded browser view".to_string())
}

#[tauri::command]
pub async fn browser_reload(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    webview.reload().map_err(|_| "Could not reload the page".to_string())
}

#[tauri::command]
pub async fn browser_back(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    webview
        .eval("history.back();")
        .map_err(|_| "Could not go back in the page history".to_string())
}

#[tauri::command]
pub async fn browser_forward(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    webview
        .eval("history.forward();")
        .map_err(|_| "Could not go forward in the page history".to_string())
}

#[tauri::command]
pub async fn browser_stop(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    webview
        .eval("try { window.stop(); } catch (e) {}")
        .map_err(|_| "Could not stop loading".to_string())
}

#[tauri::command]
pub async fn browser_zoom(app: AppHandle, tab_id: String, scale: f64) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    let clamped = if scale.is_finite() { scale.clamp(0.25, 3.0) } else { 1.0 };
    webview
        .set_zoom(clamped)
        .map_err(|_| "Could not change the page zoom".to_string())
}

#[tauri::command]
pub async fn browser_inspect(
    app: AppHandle,
    tab_id: String,
    request_id: String,
) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    run_inspection(&app, &webview, tab_id, request_id);
    Ok(())
}

/// Execute one Core-approved action in the active child view.
/// The renderer passes the action only after Core consumed a one-time approval.
#[tauri::command]
pub async fn browser_execute_action(
    app: AppHandle,
    tab_id: String,
    request_id: String,
    action: String,
    arguments: serde_json::Value,
    expected_url: Option<String>,
) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    if let Some(expected) = expected_url.filter(|value| !value.is_empty()) {
        let current = webview.url().map(|u| u.to_string()).unwrap_or_default();
        let norm = |value: &str| value.trim_end_matches('/').to_string();
        if !current.is_empty() && norm(&current) != norm(&expected) && action != "navigate" {
            let _ = app.emit(
                "browser://action-result",
                serde_json::json!({ "request_id": request_id, "ok": false,
                                    "error": "stale_page", "observation": { "expected_url": expected, "current_url": current } }),
            );
            return Ok(());
        }
    }
    if action == "navigate" {
        let raw = arguments.get("url").and_then(|v| v.as_str()).unwrap_or("");
        let target = parse_web_url(raw)?;
        remember_page(&tab_id, target.as_str());
        webview.navigate(target).map_err(|_| "Could not navigate the embedded browser view".to_string())?;
        let _ = app.emit(
            "browser://action-result",
            serde_json::json!({ "request_id": request_id, "ok": true,
                                "observation": { "navigating": true, "url": raw } }),
        );
        return Ok(());
    }
    let script = action_script(&action, &arguments)?;
    run_eval_script(&app, &webview, "browser://action-result", request_id, script);
    Ok(())
}

/// Fill a saved login after the operator chose "Fill". The password is never
/// echoed back or logged; the view origin must match the saved login origin.
#[tauri::command]
pub async fn browser_fill_credentials(
    app: AppHandle,
    tab_id: String,
    request_id: String,
    origin: String,
    username: String,
    password: String,
    submit: bool,
) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    let current = webview.url().map_err(|_| "The page URL is not available".to_string())?;
    if origin_of(&current) != origin_of(&url::Url::parse(&origin).map_err(|_| "Invalid origin".to_string())?) {
        let _ = app.emit(
            "browser://fill-result",
            serde_json::json!({ "request_id": request_id, "ok": false, "error": "origin_mismatch" }),
        );
        return Ok(());
    }
    let username_json = serde_json::to_string(&username).map_err(|_| "invalid username".to_string())?;
    let password_json = serde_json::to_string(&password).map_err(|_| "invalid password".to_string())?;
    let script = format!(
        "(function(){{ function done(v){{ return JSON.stringify(v); }} \
         try {{ \
           var user = document.querySelector('input[type=\"email\"], input[name*=\"user\" i], input[name*=\"email\" i], input[autocomplete=\"username\"], input[type=\"text\"]'); \
           var pass = document.querySelector('input[type=\"password\"]'); \
           if (!pass) return done({{ok:false, error:'password_field_not_found'}}); \
           if (user) {{ user.focus(); user.value = {username_json}; user.dispatchEvent(new Event('input', {{bubbles:true}})); user.dispatchEvent(new Event('change', {{bubbles:true}})); }} \
           pass.focus(); pass.value = {password_json}; pass.dispatchEvent(new Event('input', {{bubbles:true}})); pass.dispatchEvent(new Event('change', {{bubbles:true}})); \
           var submitted = false; \
           if ({submit} && pass.form) {{ submitted = true; if (pass.form.requestSubmit) pass.form.requestSubmit(); else pass.form.submit(); }} \
           return done({{ok:true, observation:{{username_filled: !!user, password_filled: true, submitted: submitted}}}}); \
         }} catch (e) {{ return done({{ok:false, error:'fill_failed'}}); }} }})()",
        submit = if submit { "true" } else { "false" },
    );
    run_eval_script(&app, &webview, "browser://fill-result", request_id, script);
    Ok(())
}

#[tauri::command]
pub async fn browser_adblock_stats() -> Result<serde_json::Value, String> {
    let prefs = prefs_snapshot();
    let list = blocklist();
    Ok(serde_json::json!({
        "blocked": BLOCKED_COUNT.load(Ordering::SeqCst),
        "enabled": prefs.adblock_enabled,
        "allowlist": prefs.adblock_allowlist,
        "rules": list.domains.len() + list.patterns.len(),
    }))
}

#[tauri::command]
pub async fn browser_reset_adblock_count() -> Result<(), String> {
    BLOCKED_COUNT.store(0, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn browser_profile_info(app: AppHandle) -> Result<serde_json::Value, String> {
    let prefs = prefs_snapshot();
    let dir = profile_directory(&app, &prefs.profile);
    Ok(serde_json::json!({
        "profile": prefs.profile,
        "profile_directory": dir.to_string_lossy().to_string(),
        "gpu_mode": prefs.gpu_mode,
        "downloads_enabled": prefs.downloads_enabled,
        "note": "cookies and site sessions live in the profile directory; GPU changes apply to new views or after reopening the app",
    }))
}

/// Clear browsing data for the active profile: close its views and remove the
/// profile directory (cookies, site storage, cache) plus in-memory page hosts.
#[tauri::command]
pub async fn browser_clear_data(app: AppHandle) -> Result<serde_json::Value, String> {
    let prefs = prefs_snapshot();
    let dir = profile_directory(&app, &prefs.profile);
    let labels: Vec<String> = app
        .webviews()
        .into_iter()
        .filter(|(label, _)| label.starts_with(LABEL_PREFIX))
        .map(|(label, _)| label)
        .collect();
    for label in &labels {
        if let Some(webview) = app.get_webview(label) {
            let _ = webview.close();
        }
    }
    if let Ok(mut hosts) = page_hosts().lock() {
        hosts.clear();
    }
    let removed = std::fs::remove_dir_all(&dir).is_ok();
    let _ = std::fs::create_dir_all(&dir);
    Ok(serde_json::json!({
        "cleared": removed, "profile": prefs.profile,
        "profile_directory": dir.to_string_lossy().to_string(), "views_closed": labels.len(),
    }))
}

/// Enter or leave full screen for the whole Niblit window. The Browser page
/// hides its own chrome in full screen, so the active page fills the window.
#[tauri::command]
pub async fn browser_set_fullscreen(app: AppHandle, fullscreen: bool) -> Result<(), String> {
    let window = main_window(&app)?;
    window
        .set_fullscreen(fullscreen)
        .map_err(|_| "Could not change full screen mode".to_string())?;
    fill_browser_views(&app);
    schedule_fill_browser_views(&app);
    let _ = app.emit("browser://fullscreen", serde_json::json!({ "fullscreen": fullscreen }));
    Ok(())
}

// ── browser memory in the profile folder ────────────────────

fn state_path(app: &AppHandle) -> PathBuf {
    profile_directory(app, &prefs_snapshot().profile).join("workspace-state.json")
}

/// Load the saved workspace (tabs, active tab, back/forward history, scroll
/// positions, bookmarks) from the profile data folder.
#[tauri::command]
pub async fn browser_state_load(app: AppHandle) -> Result<serde_json::Value, String> {
    let path = state_path(&app);
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(serde_json::from_str(&text).unwrap_or_else(|_| serde_json::json!({}))),
        Err(_) => Ok(serde_json::json!({})),
    }
}

/// Save the workspace into the profile data folder. No passwords are kept here;
/// logins use the existing OS-backed vault and WebView2 profile cookies.
#[tauri::command]
pub async fn browser_state_save(app: AppHandle, state: serde_json::Value) -> Result<(), String> {
    let path = state_path(&app);
    let serialized = serde_json::to_string(&state)
        .map_err(|_| "Invalid browser workspace state".to_string())?;
    if serialized.len() > 512 * 1024 {
        return Err("Browser workspace state is too large".to_string());
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serialized).map_err(|e| format!("Could not save browser state: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Could not save browser state: {e}"))?;
    Ok(())
}

// ── scroll position (kept across tab switches and restarts) ──────────────

const SCROLL_SCRIPT: &str = "(function(){ try { return JSON.stringify({x: Math.round(window.scrollX || 0), y: Math.round(window.scrollY || 0)}); } catch (e) { return JSON.stringify({x:0,y:0}); } })()";

#[tauri::command]
pub async fn browser_get_scroll(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let Some(webview) = existing(&app, &label) else { return Ok(()) };
    let app_cb = app.clone();
    let tab_cb = tab_id.clone();
    let placed = webview.eval_with_callback(SCROLL_SCRIPT.to_string(), move |raw| {
        let text = serde_json::from_str::<String>(&raw).unwrap_or(raw);
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap_or_else(|_| serde_json::json!({}));
        let _ = app_cb.emit(
            "browser://scroll",
            serde_json::json!({
                "tab_id": tab_cb,
                "x": parsed.get("x").and_then(|v| v.as_i64()).unwrap_or(0),
                "y": parsed.get("y").and_then(|v| v.as_i64()).unwrap_or(0),
            }),
        );
    });
    let _ = placed;
    Ok(())
}

/// Scroll the page to a saved position, but only when the loaded URL matches.
#[tauri::command]
pub async fn browser_restore_scroll(
    app: AppHandle,
    tab_id: String,
    url: String,
    x: f64,
    y: f64,
) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let target = parse_web_url(&url)?;
    let Some(webview) = existing(&app, &label) else { return Ok(()) };
    let x = if x.is_finite() { x.clamp(0.0, 200000.0).round() } else { 0.0 };
    let y = if y.is_finite() { y.clamp(0.0, 200000.0).round() } else { 0.0 };
    let url_json = serde_json::to_string(target.as_str()).map_err(|_| "invalid URL".to_string())?;
    let script = format!(
        "(function(){{ try {{ window.setTimeout(function(){{ try {{ if (String(location.href) === {url_json}) window.scrollTo({x}, {y}); }} catch (e) {{}} }}, 180); }} catch (e) {{}} }})()"
    );
    webview
        .eval(script)
        .map_err(|_| "Could not restore the scroll position".to_string())
}

// ── page screenshot (for Niblit to see the live page) ────────────────────

#[tauri::command]
pub async fn browser_capture_screenshot(
    app: AppHandle,
    tab_id: String,
    request_id: String,
) -> Result<(), String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    capture_screenshot(&app, &webview, &tab_id, &request_id);
    Ok(())
}

#[cfg(windows)]
fn capture_screenshot(app: &AppHandle, webview: &tauri::Webview, tab_id: &str, request_id: &str) {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
    use webview2_com::CapturePreviewCompletedHandler;
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
    use windows::Win32::System::Com::{STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};

    let prefs = prefs_snapshot();
    let dir = profile_directory(app, &prefs.profile).join("screenshots");
    let _ = std::fs::create_dir_all(&dir);
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let clean: String = tab_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' })
        .take(48)
        .collect();
    let path = dir.join(format!("shot-{clean}-{stamp}.png"));
    let path_string = path.to_string_lossy().to_string();
    let app_handle = app.clone();
    let tab = tab_id.to_string();
    let req = request_id.to_string();

    let _ = webview.with_webview(move |platform| {
        // SAFETY: documented WebView2 COM calls on the UI thread.
        unsafe {
            let controller = platform.controller();
            let Ok(core) = controller.CoreWebView2() else {
                let _ = app_handle.emit(
                    "browser://screenshot",
                    serde_json::json!({ "tab_id": tab.clone(), "request_id": req.clone(), "path": "", "error": "view_not_ready" }),
                );
                return;
            };
            let Ok(stream) = CreateStreamOnHGlobal(HGLOBAL(std::ptr::null_mut()), true) else {
                let _ = app_handle.emit(
                    "browser://screenshot",
                    serde_json::json!({ "tab_id": tab.clone(), "request_id": req.clone(), "path": "", "error": "stream_failed" }),
                );
                return;
            };
            let stream_cb = stream.clone();
            let app_cb = app_handle.clone();
            let req_cb = req.clone();
            let tab_cb = tab.clone();
            let path_cb = path_string.clone();
            let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                let mut error = String::new();
                let mut bytes: Vec<u8> = Vec::new();
                match result {
                    Err(exc) => error = format!("capture_failed: {exc}"),
                    Ok(()) => {
                        let _ = stream_cb.Seek(0, STREAM_SEEK_SET, None);
                        let mut stat = STATSTG::default();
                        if stream_cb.Stat(&mut stat, STATFLAG_NONAME).is_ok()
                            && stat.cbSize > 0
                            && stat.cbSize <= 20 * 1024 * 1024
                        {
                            let mut buf = vec![0u8; stat.cbSize as usize];
                            let mut read: u32 = 0;
                            let hr = stream_cb.Read(buf.as_mut_ptr() as *mut _, buf.len() as u32, Some(&mut read));
                            if hr.is_ok() {
                                buf.truncate(read as usize);
                                bytes = buf;
                            } else {
                                error = "read_failed".to_string();
                            }
                        } else {
                            error = "empty_capture".to_string();
                        }
                    }
                }
                let saved = if error.is_empty() && !bytes.is_empty() {
                    match std::fs::write(&path_cb, &bytes) {
                        Ok(()) => path_cb.clone(),
                        Err(exc) => {
                            error = format!("write_failed: {exc}");
                            String::new()
                        }
                    }
                } else {
                    String::new()
                };
                let _ = app_cb.emit(
                    "browser://screenshot",
                    serde_json::json!({ "tab_id": tab_cb, "request_id": req_cb, "path": saved, "error": error }),
                );
                Ok(())
            }));
            if let Err(exc) = core.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &handler) {
                let _ = app_handle.emit(
                    "browser://screenshot",
                    serde_json::json!({ "tab_id": tab, "request_id": req, "path": "", "error": format!("capture_failed: {exc}") }),
                );
            }
        }
    });
}

#[cfg(not(windows))]
fn capture_screenshot(app: &AppHandle, _webview: &tauri::Webview, tab_id: &str, request_id: &str) {
    let _ = app.emit(
        "browser://screenshot",
        serde_json::json!({ "tab_id": tab_id, "request_id": request_id, "path": "", "error": "unsupported_platform" }),
    );
}

/// Download the SWF into memory so Ruffle can play it even when the host site
/// does not send CORS headers. Returns base64 bytes, or None to let Ruffle try
/// a direct URL load. Uses the Windows system curl; it never enables a proxy
/// server or changes any port.
fn fetch_swf_base64(swf_url: &str) -> Option<String> {
    use base64::Engine as _;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let tmp = std::env::temp_dir().join(format!("niblit-swf-{}-{stamp}.bin", std::process::id()));
    let status = std::process::Command::new("curl")
        .args(["-L", "--max-time", "15", "--silent", "--fail", "-o"])
        .arg(&tmp)
        .arg(swf_url)
        .status()
        .ok()?;
    if !status.success() {
        let _ = std::fs::remove_file(&tmp);
        return None;
    }
    let len = std::fs::metadata(&tmp).ok().map(|m| m.len()).unwrap_or(0);
    if len < 8 || len > 60 * 1024 * 1024 {
        let _ = std::fs::remove_file(&tmp);
        return None;
    }
    let bytes = std::fs::read(&tmp).ok()?;
    let _ = std::fs::remove_file(&tmp);
    if !(bytes.starts_with(b"FWS") || bytes.starts_with(b"CWS") || bytes.starts_with(b"ZWS")) {
        return None;
    }
    Some(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Open a local Ruffle (Flash emulator) view for one SWF URL. Ruffle is bundled
/// under the app's own assets and runs offline; see ruffle/player.html for the
/// plain statement of what content can and cannot work.
#[tauri::command]
pub async fn browser_open_ruffle(
    app: AppHandle,
    tab_id: String,
    swf_url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let target = parse_web_url(&swf_url)?;
    let label = ruffle_label(&tab_id)?;
    if let Some(webview) = existing(&app, &label) {
        place(&webview, x, y, width, height)?;
        webview.show().map_err(|_| "Could not show the Ruffle view".to_string())?;
        return Ok(());
    }
    let window = main_window(&app)?;
    let url_json = serde_json::to_string(target.as_str()).map_err(|_| "invalid SWF URL".to_string())?;
    // Try to download the SWF once so a host without CORS headers can still
    // play. If it fails, the player uses the remote URL directly.
    let fetch_url = target.to_string();
    let swf_b64 = tauri::async_runtime::spawn_blocking(move || fetch_swf_base64(&fetch_url))
        .await
        .ok()
        .flatten();
    let init = match swf_b64 {
        Some(encoded) => format!(
            "window.__NIBLIT_SWF_URL__ = {url_json}; window.__NIBLIT_SWF_B64__ = {};",
            serde_json::to_string(&encoded).map_err(|_| "invalid SWF data".to_string())?
        ),
        None => format!("window.__NIBLIT_SWF_URL__ = {url_json};"),
    };
    let builder = WebviewBuilder::new(label, WebviewUrl::App("ruffle/player.html".into()))
        .initialization_script(&init);
    let webview = window
        .add_child(
            builder,
            LogicalPosition::new(x.max(0.0), y.max(0.0)),
            LogicalSize::new(width.max(1.0), height.max(1.0)),
        )
        .map_err(|error| format!("Could not create the Ruffle view: {error}"))?;
    install_fullscreen_keys(&webview, &app, &tab_id);
    webview.show().map_err(|_| "Could not show the Ruffle view".to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn browser_close_ruffle(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = ruffle_label(&tab_id)?;
    if let Some(webview) = existing(&app, &label) {
        webview.close().map_err(|_| "Could not close the Ruffle view".to_string())?;
    }
    Ok(())
}

/// Current URL and title of a view, read from the live view (not from memory).
/// The Browser workspace uses this to prove what is really loaded.
#[tauri::command]
pub async fn browser_state(app: AppHandle, tab_id: String) -> Result<serde_json::Value, String> {
    let label = view_label(&tab_id)?;
    let webview = existing(&app, &label).ok_or_else(|| "That browser view is not open".to_string())?;
    let url = webview
        .url()
        .map(|value| value.to_string())
        .unwrap_or_default();
    let window_visible = webview.window().is_visible().unwrap_or(false);
    Ok(serde_json::json!({
        "tab_id": tab_id,
        "url": url,
        "label": label,
        "window_visible": window_visible,
    }))
}

/// Labels of every live browser view. Used by the UI to tell an existing page
/// from a stale entry, and by the smoke check.
#[tauri::command]
pub async fn browser_list(app: AppHandle) -> Result<Vec<String>, String> {
    Ok(app
        .webviews()
        .into_iter()
        .filter(|(label, _webview)| label.starts_with(LABEL_PREFIX))
        .map(|(label, _webview)| label)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prefs() -> BrowserPrefs {
        BrowserPrefs::default()
    }

    #[test]
    fn accepts_web_pages_only() {
        assert!(parse_web_url("https://example.com/").is_ok());
        assert!(parse_web_url("http://127.0.0.1:8801/health").is_ok());
        for refused in [
            "file:///C:/Windows/win.ini",
            "C:/Windows/win.ini",
            "data:text/html,<h1>x</h1>",
            "javascript:alert(1)",
            "tauri://localhost/index.html",
            "about:blank",
        ] {
            assert!(parse_web_url(refused).is_err(), "{refused} must be refused");
        }
    }

    #[test]
    fn navigation_rule_matches_the_command_rule() {
        let https = url::Url::parse("https://example.com/").unwrap();
        assert!(is_allowed_url(&https));
        let file = url::Url::parse("file:///C:/secret.txt").unwrap();
        assert!(!is_allowed_url(&file));
    }

    #[test]
    fn labels_are_derived_and_bounded() {
        assert_eq!(view_label("tab-1a2b").unwrap(), "niblit-browser-tab-1a2b");
        assert_eq!(view_label("../evil/label").unwrap(), "niblit-browser----evil-label");
        assert!(view_label("...").is_err());
        assert!(view_label(&"a".repeat(200)).unwrap().len() <= "niblit-browser-".len() + 64);
    }

    #[test]
    fn blocklist_matches_domains_and_patterns() {
        let list = Blocklist::parse(include_str!("../adblock-list.txt"));
        let p = prefs();
        assert!(should_block("https://doubleclick.net/ad.js", "https://news.example/", &p, &list));
        assert!(should_block("https://stats.g.doubleclick.net/x", "https://news.example/", &p, &list));
        assert!(should_block("https://cdn.example/pagead/js/adsbygoogle.js", "https://news.example/", &p, &list));
        assert!(list.patterns.iter().any(|p| p.contains("/ads/")));
        // First-party, non-ad and non-http requests are never blocked.
        assert!(!should_block("https://news.example/ads/photo.jpg", "https://news.example/", &p, &list));
        assert!(!should_block("https://cdn.example/app.js", "https://news.example/", &p, &list));
        assert!(!should_block("file:///C:/x", "https://news.example/", &p, &list));
    }

    #[test]
    fn adblock_respects_toggle_and_per_site_allowlist() {
        let list = Blocklist::parse(include_str!("../adblock-list.txt"));
        let mut off = prefs();
        off.adblock_enabled = false;
        assert!(!should_block("https://doubleclick.net/ad.js", "https://news.example/", &off, &list));
        let mut allowed = prefs();
        allowed.adblock_allowlist = vec!["example.com".to_string()];
        assert!(!should_block("https://doubleclick.net/ad.js", "https://news.example.com/", &allowed, &list));
        assert!(should_block("https://doubleclick.net/ad.js", "https://other.example/", &allowed, &list));
    }

    #[test]
    fn action_scripts_are_bounded_and_escaped() {
        let click = action_script("click", &serde_json::json!({"selector": "#go\"x"})).unwrap();
        assert!(click.contains("querySelector"));
        assert!(action_script("navigate", &serde_json::json!({})).is_err());
        assert!(action_script("eval", &serde_json::json!({})).is_err());
        let typed = action_script("type", &serde_json::json!({"selector": "#q", "text": "a\"b", "submit": true})).unwrap();
        assert!(typed.contains("requestSubmit"));
        let key = action_script("key", &serde_json::json!({"key": "ArrowLeft"})).unwrap();
        assert!(key.contains("KeyboardEvent"));
        assert!(key.contains("ArrowLeft"));
        assert!(action_script("key", &serde_json::json!({"key": "bad key!"})).is_err());
        let click_at = action_script("click_at", &serde_json::json!({"x": 40, "y": 50})).unwrap();
        assert!(click_at.contains("elementFromPoint"));
        assert!(click_at.contains("40"));
        assert!(action_script("click_at", &serde_json::json!({"x": -1, "y": 5})).is_err());
    }

    #[test]
    fn fullscreen_keys_toggle_and_exit_only() {
        assert_eq!(fullscreen_after_key("F11", false), Some(true));
        assert_eq!(fullscreen_after_key("F11", true), Some(false));
        assert_eq!(fullscreen_after_key("Escape", true), Some(false));
        assert_eq!(fullscreen_after_key("Escape", false), None);
        assert_eq!(fullscreen_after_key("f", true), None);
    }

    #[test]
    fn origin_check_ignores_paths_and_normalises_host_case() {
        let a = url::Url::parse("https://Login.Example.com/signin").unwrap();
        let b = url::Url::parse("https://login.example.com/other").unwrap();
        assert_eq!(origin_of(&a), origin_of(&b));
        assert_eq!(origin_of(&a), "https://login.example.com");
    }
}
