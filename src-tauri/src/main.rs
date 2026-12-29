#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_session;
mod chatgpt_auth;
mod chatgpt_inference;
mod dispatch_print;
mod managerial_export;
#[cfg(windows)]
mod tray;

use tauri::Manager;

#[tauri::command]
async fn save_managerial_export(
    app: tauri::AppHandle,
    filename: String,
    archive_base64: String,
) -> Result<String, String> {
    if !managerial_export::valid_filename(&filename) {
        return Err("Nome inválido para a exportação gerencial.".to_string());
    }
    let bytes = managerial_export::decode_archive(&archive_base64)
        .map_err(|_| "Conteúdo inválido para a exportação gerencial.".to_string())?;
    let directory = app
        .path()
        .download_dir()
        .map_err(|_| "Não foi possível localizar a pasta de downloads.".to_string())?;
    let path = tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&directory)?;
        managerial_export::save_atomically(&directory, &filename, &bytes)
    })
    .await
    .map_err(|_| "Não foi possível concluir a exportação gerencial.".to_string())?
    .map_err(|_| "Não foi possível salvar a exportação gerencial.".to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
async fn dispatch_validate(kind: String, pages: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || dispatch_print::validate(&kind, &pages).map(drop))
        .await
        .map_err(|_| "Não foi possível validar o lote de impressão.".to_string())?
}

#[tauri::command]
async fn dispatch_print(kind: String, pages: Vec<String>) -> Result<(), String> {
    static QUEUE: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());
    let _guard = QUEUE.lock().await;
    tauri::async_runtime::spawn_blocking(move || dispatch_print::send(&kind, &pages))
        .await
        .map_err(|_| "Não foi possível concluir o envio à fila de impressão.".to_string())?
}

#[tauri::command]
async fn dispatch_label_preview(page: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || dispatch_print::preview(&page))
        .await
        .map_err(|_| "Não foi possível gerar a prévia da etiqueta.".to_string())?
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = tray::configure(builder);
    builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(chatgpt_inference::Requests::default())
        .setup(|app| {
            #[cfg(windows)]
            tray::install(app);
            let lock = app
                .path()
                .app_local_data_dir()?
                .join("supabase-revocations.lock");
            app.manage(app_session::AppGate::with_store(
                chatgpt_auth::OsVault,
                lock,
            ));
            // A close request during WebView creation can precede registration of the tray.
            if let Some(window) = app.get_webview_window("main") {
                window.show()?;
                let _ = window.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_session::app_session_signed_out,
            chatgpt_auth::chatgpt_session,
            chatgpt_auth::chatgpt_sign_in,
            chatgpt_auth::chatgpt_disconnect,
            chatgpt_auth::chatgpt_list_models,
            chatgpt_inference::chatgpt_respond,
            chatgpt_inference::chatgpt_cancel,
            save_managerial_export,
            dispatch_validate,
            dispatch_print,
            dispatch_label_preview,
        ])
        .run(tauri::generate_context!())
        .expect("Não foi possível iniciar o Gerenciador E-commerce");
}
