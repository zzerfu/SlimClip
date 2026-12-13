// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(any(target_os = "windows", test))]
fn is_valid_webview2_version(version: &str) -> bool {
    let trimmed = version.trim();
    !trimmed.is_empty() && trimmed != "0.0.0.0"
}

#[cfg(target_os = "windows")]
mod webview2_check {
    use core::ffi::c_void;
    use std::path::Path;

    use super::is_valid_webview2_version;

    type Hkey = *mut c_void;
    type Hwnd = *mut c_void;

    const HKEY_CURRENT_USER: Hkey = 0x8000_0001_usize as Hkey;
    const HKEY_LOCAL_MACHINE: Hkey = 0x8000_0002_usize as Hkey;
    const KEY_READ: u32 = 0x0002_0019;
    const KEY_WOW64_32KEY: u32 = 0x0200;
    const REG_SZ: u32 = 1;
    const MB_OK: u32 = 0x0000_0000;
    const MB_ICONERROR: u32 = 0x0000_0010;

    const WEBVIEW2_CLIENT_GUID: &str =
        r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    const WEBVIEW2_CLIENT_GUID_WOW64: &str =
        r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegOpenKeyExW(
            h_key: Hkey,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut Hkey,
        ) -> i32;
        fn RegQueryValueExW(
            h_key: Hkey,
            lp_value_name: *const u16,
            lp_reserved: *mut u32,
            lp_type: *mut u32,
            lp_data: *mut u8,
            lpcb_data: *mut u32,
        ) -> i32;
        fn RegCloseKey(h_key: Hkey) -> i32;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(
            h_wnd: Hwnd,
            lp_text: *const u16,
            lp_caption: *const u16,
            u_type: u32,
        ) -> i32;
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn read_registry_pv(root: Hkey, subkey: &str, access: u32) -> Option<String> {
        let wide_subkey = to_wide_null(subkey);
        let wide_value = to_wide_null("pv");
        let mut hkey: Hkey = core::ptr::null_mut();

        // SAFETY: Registry handle is opened, queried cleanly into stack buffer, and closed before return.
        unsafe {
            if RegOpenKeyExW(root, wide_subkey.as_ptr(), 0, access, &mut hkey) != 0
                || hkey.is_null()
            {
                return None;
            }

            let mut buf = [0u16; 128];
            let mut value_type: u32 = 0;
            let mut byte_len: u32 = (buf.len() * core::mem::size_of::<u16>()) as u32;
            let status = RegQueryValueExW(
                hkey,
                wide_value.as_ptr(),
                core::ptr::null_mut(),
                &mut value_type,
                buf.as_mut_ptr().cast::<u8>(),
                &mut byte_len,
            );
            let _ = RegCloseKey(hkey);

            if status != 0 || value_type != REG_SZ || byte_len < 2 {
                return None;
            }

            let u16_len = (byte_len as usize / 2).min(buf.len());
            let slice = &buf[..u16_len];
            let trimmed = match slice.iter().position(|&c| c == 0) {
                Some(pos) => &slice[..pos],
                None => slice,
            };
            String::from_utf16(trimmed).ok()
        }
    }

    fn has_webview2_runtime() -> bool {
        if let Ok(folder) = std::env::var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER") {
            let trimmed = folder.trim();
            if !trimmed.is_empty() && Path::new(trimmed).is_dir() {
                return true;
            }
        }

        let candidates = [
            (HKEY_LOCAL_MACHINE, WEBVIEW2_CLIENT_GUID_WOW64, KEY_READ),
            (
                HKEY_LOCAL_MACHINE,
                WEBVIEW2_CLIENT_GUID,
                KEY_READ | KEY_WOW64_32KEY,
            ),
            (HKEY_LOCAL_MACHINE, WEBVIEW2_CLIENT_GUID, KEY_READ),
            (HKEY_CURRENT_USER, WEBVIEW2_CLIENT_GUID, KEY_READ),
        ];

        for (root, subkey, access) in candidates {
            if read_registry_pv(root, subkey, access)
                .is_some_and(|pv| is_valid_webview2_version(&pv))
            {
                return true;
            }
        }

        false
    }

    pub fn ensure_webview2_or_alert() -> bool {
        if has_webview2_runtime() {
            return true;
        }

        let title = to_wide_null("SlimClip 缺少运行环境");
        let message = to_wide_null(
            "未检测到 Microsoft Edge WebView2 运行时。\n\n\
             Windows 11 及多数 Windows 10 系统已内置该组件；如当前系统缺失，\n\
             请先安装 Microsoft Edge WebView2 运行时后再重新启动本程序。",
        );

        // SAFETY: Null-terminated UTF-16 pointers stay valid for the synchronous MessageBoxW call.
        unsafe {
            let _ = MessageBoxW(
                core::ptr::null_mut(),
                message.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }

        false
    }
}

fn main() {
    #[cfg(target_os = "windows")]
    if !webview2_check::ensure_webview2_or_alert() {
        std::process::exit(1);
    }

    slimclip_lib::run()
}

#[cfg(test)]
mod tests {
    use super::is_valid_webview2_version;

    #[test]
    fn validates_webview2_registry_version_strings() {
        assert!(!is_valid_webview2_version(""));
        assert!(!is_valid_webview2_version("   "));
        assert!(!is_valid_webview2_version("0.0.0.0"));
        assert!(is_valid_webview2_version("129.0.2792.89"));
    }
}
