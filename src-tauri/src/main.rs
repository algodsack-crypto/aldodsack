#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_session;
mod chatgpt_auth;
mod chatgpt_inference;

use tauri::Manager;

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
        ])
        .run(tauri::generate_context!())
        .expect("Não foi possível iniciar o Gerenciador E-commerce");
}
