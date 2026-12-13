//! Simplified Chinese application menu bar.
//!
//! macOS renders the standard menu bar (application / File / Edit / View / Window / Help)
//! in English by default. Every entry here keeps the native predefined behaviour
//! (undo, copy, hide, quit, fullscreen …) but replaces the visible title with Chinese.

use tauri::menu::{AboutMetadata, Menu, MenuBuilder, SubmenuBuilder};
use tauri::{AppHandle, Runtime};

/// Menu item id that reveals the active log file in Finder / Explorer.
pub const MENU_ID_OPEN_LOG_FOLDER: &str = "help.open_log_folder";

/// Display name shown in the application menu and the About panel.
pub const APP_DISPLAY_NAME: &str = "SlimClip";

/// Builds the localized menu bar (Chinese titles, native accelerators).
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let version = app.package_info().version.to_string();

    let about_metadata = AboutMetadata {
        name: Some(APP_DISPLAY_NAME.to_string()),
        version: Some(version),
        copyright: Some("MIT License".to_string()),
        credits: Some("100% 本地离线视频压缩，不上传任何文件".to_string()),
        ..Default::default()
    };

    let app_menu = SubmenuBuilder::new(app, APP_DISPLAY_NAME)
        .about_with_text(format!("关于 {APP_DISPLAY_NAME}"), Some(about_metadata))
        .separator()
        .services_with_text("服务")
        .separator()
        .hide_with_text(format!("隐藏 {APP_DISPLAY_NAME}"))
        .hide_others_with_text("隐藏其他")
        .show_all_with_text("全部显示")
        .separator()
        .quit_with_text(format!("退出 {APP_DISPLAY_NAME}"))
        .build()?;

    let file_menu = SubmenuBuilder::new(app, "文件")
        .close_window_with_text("关闭窗口")
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "编辑")
        .undo_with_text("撤销")
        .redo_with_text("重做")
        .separator()
        .cut_with_text("剪切")
        .copy_with_text("复制")
        .paste_with_text("粘贴")
        .select_all_with_text("全选")
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "显示")
        .fullscreen_with_text("进入全屏")
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "窗口")
        .minimize_with_text("最小化")
        .maximize_with_text("缩放")
        .separator()
        .bring_all_to_front_with_text("前置全部窗口")
        .build()?;

    let help_menu = SubmenuBuilder::new(app, "帮助")
        .text(MENU_ID_OPEN_LOG_FOLDER, "打开日志文件夹")
        .build()?;

    MenuBuilder::new(app)
        .items(&[
            &app_menu,
            &file_menu,
            &edit_menu,
            &view_menu,
            &window_menu,
            &help_menu,
        ])
        .build()
}
