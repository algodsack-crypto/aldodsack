#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_session;
mod chatgpt_auth;
mod chatgpt_inference;
mod managerial_export;

use tauri::Manager;

#[tauri::command]
async fn save_managerial_export(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let filename = request
        .headers()
        .get("x-file-name")
        .and_then(|value| value.to_str().ok())
        .filter(|value| managerial_export::valid_filename(value))
        .ok_or_else(|| "Nome inválido para a exportação gerencial.".to_string())?
        .to_string();
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Conteúdo inválido para a exportação gerencial.".to_string());
    };
    let bytes = bytes.clone();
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

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(chatgpt_inference::Requests::default())
        .setup(|app| {
            let lock = app
                .path()
                .app_local_data_dir()?
                .join("supabase-revocations.lock");
            app.manage(app_session::AppGate::with_store(
                chatgpt_auth::OsVault,
                lock,
            ));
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
        ])
        .run(tauri::generate_context!())
        .expect("Não foi possível iniciar o Gerenciador E-commerce");
}
