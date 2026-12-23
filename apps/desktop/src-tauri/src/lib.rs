//! A desktop window around `apps/web`, with notifications and a companion browser window.

mod social_webview;

use social_webview::{LABEL as SOCIAL_LABEL, is_allowed_navigation_url};
use tauri::{
    Builder, Manager, Runtime, WebviewWindowBuilder, WindowEvent, webview::NewWindowResponse,
};

const MAIN_LABEL: &str = "main";

pub fn run() {
    configure(Builder::default())
        .run(tauri::generate_context!())
        .expect("the desktop app should start");
}

/// Everything except the runtime, so that tests can use a runtime without real windows.
fn configure<R: Runtime>(builder: Builder<R>) -> Builder<R> {
    builder
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            social_webview::open_social_webview,
            social_webview::close_social_webview,
        ])
        .setup(|app| Ok(open_main_window(app)?))
        .on_window_event(|window, event| {
            // Otherwise the companion would keep the app running without its main window.
            if window.label() == MAIN_LABEL
                && matches!(event, WindowEvent::Destroyed)
                && let Some(companion) = window.get_webview_window(SOCIAL_LABEL)
            {
                let _ = companion.close();
            }
        })
}

fn open_main_window<R: Runtime>(app: &impl Manager<R>) -> tauri::Result<()> {
    let config = &app.config().app.windows[0];
    WebviewWindowBuilder::from_config(app, config)?
        // Links to other sites go to the user's own browser. By default they would open in a
        // bare window without an address bar.
        .on_new_window(|url, _features| {
            if is_allowed_navigation_url(&url)
                && let Err(error) = tauri_plugin_opener::open_url(url.as_str(), None::<&str>)
            {
                eprintln!("Could not open the browser: {error}");
            }
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use tauri::{
        App, WebviewUrl, WebviewWindow,
        ipc::{CallbackFn, InvokeBody},
        test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder},
        webview::InvokeRequest,
    };

    const CRM: &str = "http://localhost:3000/contacts";
    const POST: &str = "https://www.instagram.com/p/abc/";

    /// The app with its real configuration and capabilities, but without real windows.
    fn app() -> App<MockRuntime> {
        let app = configure(mock_builder())
            .build(tauri::generate_context!())
            .unwrap();
        open_main_window(&app).unwrap();
        app
    }

    /// Calls a command as the page at `page` in that window would.
    fn invoke(
        window: &WebviewWindow<MockRuntime>,
        page: &str,
        command: &str,
        args: Value,
    ) -> Result<Value, Value> {
        let request = InvokeRequest {
            cmd: command.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: page.parse().unwrap(),
            body: InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        };
        get_ipc_response(window, request).map(|body| body.deserialize().unwrap())
    }

    fn assert_denied(result: Result<Value, Value>) {
        let error = result.unwrap_err().to_string();
        assert!(error.contains("not allowed"), "{error}");
    }

    const ALL_COMMANDS: [&str; 7] = [
        "open_social_webview",
        "close_social_webview",
        "plugin:notification|is_permission_granted",
        "plugin:notification|request_permission",
        "plugin:notification|notify",
        "plugin:window|create",
        "plugin:event|emit",
    ];

    #[test]
    fn the_crm_can_open_and_reuse_one_companion() {
        let app = app();
        let main = app.get_webview_window(MAIN_LABEL).unwrap();
        for url in [POST, "https://x.com/intent/tweet?in_reply_to=1"] {
            let args = json!({ "url": url, "title": "Post" });
            invoke(&main, CRM, "open_social_webview", args).unwrap();
            assert_eq!(app.webview_windows().len(), 2);
        }
        invoke(&main, CRM, "close_social_webview", json!({})).unwrap();
        // Also without a companion.
        invoke(&main, CRM, "close_social_webview", json!({})).unwrap();
    }

    #[test]
    fn the_companion_opens_no_other_sites() {
        let app = app();
        let main = app.get_webview_window(MAIN_LABEL).unwrap();
        let args = json!({ "url": "https://example.com/?secret" });
        let error = invoke(&main, CRM, "open_social_webview", args).unwrap_err();
        assert!(!error.to_string().contains("secret"), "{error}");
        assert!(app.get_webview_window(SOCIAL_LABEL).is_none());
    }

    #[test]
    fn the_companion_can_call_nothing() {
        let app = app();
        let companion = WebviewWindowBuilder::new(
            &app,
            SOCIAL_LABEL,
            WebviewUrl::External(POST.parse().unwrap()),
        )
        .build()
        .unwrap();
        for command in ALL_COMMANDS {
            for page in [POST, CRM] {
                assert_denied(invoke(&companion, page, command, json!({ "url": POST })));
            }
        }
    }

    #[test]
    fn another_site_in_the_main_window_can_call_nothing() {
        let app = app();
        let main = app.get_webview_window(MAIN_LABEL).unwrap();
        for command in ALL_COMMANDS {
            // A login leads there, for example, by way of the API.
            for page in [
                "https://www.facebook.com/login",
                "http://localhost:4000/api",
            ] {
                assert_denied(invoke(&main, page, command, json!({ "url": POST })));
            }
        }
    }

    #[test]
    fn the_crm_can_notify_and_do_nothing_else() {
        let app = app();
        let main = app.get_webview_window(MAIN_LABEL).unwrap();
        // Not `notify`, which would show a real notification.
        let command = "plugin:notification|is_permission_granted";
        assert_eq!(invoke(&main, CRM, command, json!({})), Ok(json!(true)));
        for command in [
            "plugin:window|create",
            "plugin:event|emit",
            "plugin:notification|cancel",
        ] {
            assert_denied(invoke(&main, CRM, command, json!({})));
        }
    }
}
