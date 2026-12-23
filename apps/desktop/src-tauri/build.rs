fn main() {
    // Without this list, every window could call these commands, not only those that a
    // capability allows it to.
    let commands = &["open_social_webview", "close_social_webview"];
    let manifest = tauri_build::AppManifest::new().commands(commands);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("the Tauri configuration should be valid");
}
