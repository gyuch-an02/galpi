//! Galpi on the phone. The screens are the same as on the PC; the phone talks to the paired PC's
//! engine over Tailscale, so this shell only opens the window, web links and the QR scanner.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    builder
        .run(tauri::generate_context!())
        .expect("error while running Galpi");
}
