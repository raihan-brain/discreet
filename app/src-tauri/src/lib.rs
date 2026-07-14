// The Rust core is intentionally thin for v1 — the frontend talks to the
// backend directly over HTTPS/WSS. This is where OS keychain storage and
// client-side crypto (E2EE, ADR phase 4) will live later.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
