//! The companion: an ordinary browser window for social networks, where the user signs in,
//! reads and comments by hand. The app never reads or changes what it shows, and gives it no
//! way to call back: no capability may list its label.

use std::sync::{Mutex, PoisonError};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, webview::NewWindowResponse,
};

pub const LABEL: &str = "social-browser";
const WIDTH: f64 = 520.0;
const HEIGHT: f64 = 820.0;
/// About the height of a title bar.
const TITLE_BAR: f64 = 40.0;

/// `apps/web/src/lib/desktop-bridge.ts` has the same list, and a test compares them.
const SOCIAL_HOSTS: &[&str] = &[
    "instagram.com",
    "www.instagram.com",
    "m.instagram.com",
    "x.com",
    "www.x.com",
    "mobile.x.com",
    "twitter.com",
    "www.twitter.com",
    "threads.net",
    "www.threads.net",
    "threads.com",
    "www.threads.com",
    "facebook.com",
    "www.facebook.com",
    "m.facebook.com",
    "linkedin.com",
    "www.linkedin.com",
    "m.linkedin.com",
];

/// Where the companion may be sent. Errors leave out the URL, which can hold a draft.
pub fn validate_social_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| "This is not a valid link.")?;
    if url.scheme() != "https" {
        return Err("Only https links can be opened in the companion window.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Links with a user name or password can't be opened.".into());
    }
    // `None` stands for the usual port of https, even if the link names it.
    if url.port().is_some() {
        return Err("Links with a port can't be opened.".into());
    }
    // Parsing made it lowercase.
    if !url
        .host_str()
        .is_some_and(|host| SOCIAL_HOSTS.contains(&host))
    {
        return Err("Only supported social networks can be opened in the companion window.".into());
    }
    Ok(url)
}

/// Where the user may go from there. Logins lead through many other sites, so any https will do.
pub fn is_allowed_navigation_url(url: &Url) -> bool {
    url.scheme() == "https"
}

/// `async`, because creating a window in a synchronous command blocks forever on Windows.
#[tauri::command]
pub async fn open_social_webview<R: Runtime>(
    app: AppHandle<R>,
    url: String,
    title: Option<String>,
) -> Result<(), String> {
    let url = validate_social_url(&url)?;
    let title = title.unwrap_or_else(|| url.host_str().unwrap_or_default().into());
    show(&app, url, &title).map_err(|error| format!("Couldn't open the companion window: {error}"))
}

#[tauri::command]
pub async fn close_social_webview<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    match app.get_webview_window(LABEL) {
        Some(window) => window.close().map_err(|error| error.to_string()),
        None => Ok(()),
    }
}

fn show<R: Runtime>(app: &AppHandle<R>, url: Url, title: &str) -> tauri::Result<()> {
    // A double click would otherwise try to create the window twice.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _guard = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);

    if let Some(window) = app.get_webview_window(LABEL) {
        window.navigate(url)?;
        window.set_title(title)?;
        window.unminimize()?;
        window.show()?;
        return window.set_focus();
    }

    let mut builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url))
        .title(title)
        .inner_size(WIDTH, HEIGHT)
        .on_navigation(is_allowed_navigation_url)
        // "Continue with Google" and the like need a real popup. It is no window of this app.
        .on_new_window(|url, _features| {
            if is_allowed_navigation_url(&url) {
                NewWindowResponse::Allow
            } else {
                NewWindowResponse::Deny
            }
        });
    if let Some((position, size)) = app.get_webview_window("main").as_ref().and_then(beside) {
        builder = builder
            .position(position.x, position.y)
            .inner_size(size.width, size.height);
    }
    builder.build()?;
    Ok(())
}

/// To the right of a window, as far as there is room on its screen.
fn beside<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Option<(LogicalPosition<f64>, LogicalSize<f64>)> {
    let scale = window.scale_factor().ok()?;
    let monitor = window.current_monitor().ok()??;
    let screen = monitor.work_area();
    let screen_start = screen.position.to_logical::<f64>(scale);
    let screen_size = screen.size.to_logical::<f64>(scale);
    let start = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.outer_size().ok()?.to_logical::<f64>(scale);

    let height = HEIGHT.min(screen_size.height - TITLE_BAR);
    let last_x = screen_start.x + screen_size.width - WIDTH;
    let last_y = screen_start.y + screen_size.height - TITLE_BAR - height;
    let position = LogicalPosition::new(
        (start.x + size.width).min(last_x).max(screen_start.x),
        start.y.min(last_y).max(screen_start.y),
    );
    Some((position, LogicalSize::new(WIDTH, height)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_social_networks() {
        for host in SOCIAL_HOSTS {
            for url in [
                format!("https://{host}"),
                format!("https://{host}:443/a/b?c=d#e"),
                format!("HTTPS://{}/", host.to_uppercase()),
            ] {
                assert_eq!(validate_social_url(&url).unwrap().host_str(), Some(*host));
            }
        }
        for url in [
            "https://www.instagram.com/p/abc/",
            "https://x.com/intent/tweet?in_reply_to=123&text=hi",
            "https://www.threads.net/@user",
            "https://www.facebook.com/page/posts/1",
            "https://www.linkedin.com/in/someone",
        ] {
            assert_eq!(validate_social_url(url).unwrap().as_str(), url);
        }
    }

    #[test]
    fn rejects_everything_else() {
        for url in [
            "",
            "instagram.com",
            "//instagram.com",
            "http://instagram.com",
            "javascript:alert(1)",
            "javascript://instagram.com/%0Aalert(1)",
            "file:///etc/passwd",
            "file://instagram.com/x",
            "data:text/html,hi",
            "blob:https://instagram.com/1",
            "tauri://localhost",
            "ftp://instagram.com",
            "https://instagram.com.evil.com",
            "https://evil.com/instagram.com",
            "https://evil.com?https://instagram.com",
            "https://evil.com#instagram.com",
            "https://evil.com\\@instagram.com",
            "https://evilinstagram.com",
            "https://evil.instagram.com",
            "https://instagram.com.",
            "https://instagram.com%2eevil.com",
            // With a Cyrillic letter.
            "https://inst\u{0430}gram.com",
            "https://evil@instagram.com",
            "https://evil:pw@instagram.com",
            "https://:pw@instagram.com",
            "https://instagram.com@evil.com",
            "https://instagram.com:8443",
            "https://instagram.com:80",
            "https://localhost:3000",
            "https://localhost",
            "https://127.0.0.1",
            "https://[::1]",
            "https://example.com",
        ] {
            assert!(validate_social_url(url).is_err(), "{url}");
        }
    }

    #[test]
    fn only_https_can_be_navigated_to() {
        let is_allowed = |url: &str| is_allowed_navigation_url(&Url::parse(url).unwrap());
        // Such as a login or a CDN.
        assert!(is_allowed("https://accounts.google.com/signin"));
        assert!(is_allowed("https://static.cdninstagram.com/x.js"));
        for url in [
            "http://instagram.com",
            "file:///C:/Windows/win.ini",
            "tauri://localhost",
            "http://tauri.localhost",
            "http://localhost:3000",
            "javascript:alert(1)",
            "data:text/html,hi",
            "blob:https://instagram.com/1",
            "about:blank",
            "ms-settings:privacy",
        ] {
            assert!(!is_allowed(url), "{url}");
        }
    }
}
