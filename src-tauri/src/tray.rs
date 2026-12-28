//! Keep the main WebView (including in-flight work) alive on Windows.
use tauri::{
    App, AppHandle, Builder, Manager, WindowEvent, Wry,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

const TRAY_ID: &str = "algod";
const MAIN: &str = "main";

fn restore(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn configure(builder: Builder<Wry>) -> Builder<Wry> {
    // Register first so a second shortcut invocation only restores the existing window.
    builder
        .plugin(tauri_plugin_single_instance::init(|app, _, _| restore(app)))
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.label() == MAIN
                && window.app_handle().tray_by_id(TRAY_ID).is_some()
                && window.hide().is_ok()
            {
                api.prevent_close();
            }
        })
}

pub fn install(app: &App) {
    // If Windows cannot create the tray, leave normal close behavior available.
    if let Err(error) = create_tray(app) {
        eprintln!("Falha ao criar o ícone da bandeja: {error}");
    }
}

fn create_tray(app: &App) -> tauri::Result<()> {
    let Some(icon) = app.default_window_icon() else {
        return Ok(());
    };
    let open = MenuItem::with_id(app, "open", "Abrir Gerenciador", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Encerrar Gerenciador", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon.clone())
        .tooltip("AlgoD • Gerenciador E-commerce")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => restore(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                restore(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}
