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
//! - every download is refused;
//! - a new-window request is refused and reported to the UI, which opens it as
//!   a Niblit tab instead.

use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, Window};

/// Prefix of every child view label, so `close_all` never touches the shell.
const LABEL_PREFIX: &str = "niblit-browser-";
const HOME_WINDOW: &str = "main";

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

    let app_load = app.clone();
    let tab_load = tab_id.clone();
    let app_popup = app.clone();
    let tab_popup = tab_id.clone();
    let app_title = app.clone();
    let tab_title = tab_id.clone();
    let app_download = app.clone();
    let tab_download = tab_id.clone();

    let builder = WebviewBuilder::new(label.to_string(), WebviewUrl::External(url.clone()))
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
            if let DownloadEvent::Requested { url, .. } = event {
                let _ = app_download.emit(
                    "browser://download-refused",
                    serde_json::json!({ "tab_id": tab_download, "url": url.as_str() }),
                );
            }
            // `false` stops the download before it starts.
            false
        })
        .zoom_hotkeys_enabled(true);

    window
        .add_child(
            builder,
            LogicalPosition::new(x.max(0.0), y.max(0.0)),
            LogicalSize::new(width.max(1.0), height.max(1.0)),
        )
        .map_err(|error| format!("Could not create the embedded browser view: {error}"))
}

/// Run a document inspection in the page and report it back as one event.
/// `eval_with_callback` returns the script's value as JSON, so the script
/// always returns a JSON string and never throws on Windows.
fn run_inspection(app: &AppHandle, webview: &tauri::Webview, tab_id: String, request_id: String) {
    let script = r#"(function(){
  try {
    var sel = '';
    try { sel = window.getSelection ? String(window.getSelection().toString()) : ''; } catch (e) { sel = ''; }
    var links = [];
    try {
      links = [].slice.call(document.querySelectorAll('a[href]')).slice(0, 40).map(function (a) {
        return { href: String(a.href).slice(0, 2048), text: String(a.textContent || '').trim().slice(0, 160) };
      });
    } catch (e) { links = []; }
    var metadata = {};
    try {
      ['description', 'og:title', 'og:description', 'author', 'keywords'].forEach(function (name) {
        var node = document.querySelector('meta[name="' + name + '"], meta[property="' + name + '"]');
        if (node) metadata[name] = String(node.getAttribute('content') || '');
      });
    } catch (e) { metadata = {}; }
    var body = '';
    try { body = document.body ? String(document.body.innerText || '') : ''; } catch (e) { body = ''; }
    return JSON.stringify({
      url: String(location.href),
      title: String(document.title || ''),
      ready_state: String(document.readyState || ''),
      selected_text: sel.slice(0, 4000),
      main_text: body.slice(0, 20000),
      links: links,
      metadata: metadata
    });
  } catch (error) {
    return JSON.stringify({
      url: String(location.href), title: String(document.title || ''), ready_state: 'error',
      selected_text: '', main_text: 'inspection failed: ' + String(error), links: [], metadata: {}
    });
  }
})()"#;

    let app = app.clone();
    let retry_app = app.clone();
    let retry_tab = tab_id.clone();
    let retry_request = request_id.clone();
    let placed = webview.eval_with_callback(script.to_string(), move |raw| {
        // The runtime wraps the returned string once more in JSON quotes.
        let text = serde_json::from_str::<String>(&raw).unwrap_or(raw);
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap_or_else(|_| {
            serde_json::json!({
                "url": "", "title": "", "ready_state": "unreadable", "selected_text": "",
                "main_text": "", "links": [], "metadata": {}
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
                "metadata": parsed.get("metadata").cloned().unwrap_or_default(),
            }),
        );
    });
    if let Err(error) = placed {
        let _ = retry_app.emit(
            "browser://inspection",
            serde_json::json!({
                "tab_id": retry_tab, "request_id": retry_request, "url": "", "title": "",
                "ready_state": "unavailable", "selected_text": "",
                "main_text": format!("inspection could not run: {error}"), "links": [], "metadata": {}
            }),
        );
    }
}

// ── commands ─────────────────────────────────────────────────────────────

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
    if let Some(webview) = existing(&app, &label) {
        // Already alive from an earlier visit: reposition and show it. The page
        // is not reloaded, so leaving the workspace and coming back keeps it.
        place(&webview, x, y, width, height)?;
        webview.show().map_err(|_| "Could not show the browser view".to_string())?;
        return Ok(());
    }
    let webview = build_webview(&app, &label, &target, x, y, width, height)?;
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
        .filter(|(label, _webview)| label.starts_with(LABEL_PREFIX))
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
    use super::{is_allowed_url, parse_web_url, view_label};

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
        assert_eq!(view_label("../evil/label").unwrap(), "niblit-browser-----evil-label");
        assert!(view_label("...").is_err());
        assert!(view_label(&"a".repeat(200)).unwrap().len() <= "niblit-browser-".len() + 64);
    }
}
