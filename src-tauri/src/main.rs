// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "linux")]
    {
        // On NVIDIA + Wayland, disabling explicit sync avoids WebKitGTK protocol errors
        // without disabling GPU hardware acceleration (unlike WEBKIT_DISABLE_DMABUF_RENDERER=1).
        if std::path::Path::new("/dev/nvidiactl").exists()
            && std::env::var_os("__NV_DISABLE_EXPLICIT_SYNC").is_none()
        {
            // SAFETY: Called at the very start of main() before any threads are spawned.
            unsafe {
                std::env::set_var("__NV_DISABLE_EXPLICIT_SYNC", "1");
            }
        }
    }

    petbottle_lib::run()
}
