#[cfg(windows)]
static SHORTCUT: std::sync::Mutex<windows::Shortcut> =
    std::sync::Mutex::new(windows::Shortcut(None));

#[tauri::command]
pub async fn set_shortcut(app: tauri::AppHandle, binding: Option<String>) -> Result<(), String> {
    #[cfg(windows)]
    {
        use tauri::{Emitter, Manager};
        SHORTCUT
            .lock()
            .map_err(|_| "Shortcut unavailable.")?
            .set(binding.as_deref(), move || {
                // The registration thread must not wait on the UI thread during shutdown.
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Some(window) = handle.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                        let _ = window.emit("quick-actions", ());
                    }
                });
            })
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        if binding.is_none() {
            Ok(())
        } else {
            Err("Global shortcuts require Windows.".into())
        }
    }
}

pub fn shutdown() {
    #[cfg(windows)]
    if let Ok(mut shortcut) = SHORTCUT.lock() {
        let _ = shortcut.set(None, || {});
    }
}

#[cfg(windows)]
mod windows {
    use std::{ptr::null_mut, sync::mpsc, thread};
    use windows_sys::Win32::{
        System::Threading::GetCurrentThreadId,
        UI::{
            Input::KeyboardAndMouse::{
                RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT,
            },
            WindowsAndMessaging::{
                GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_HOTKEY, WM_QUIT,
            },
        },
    };

    const ID: i32 = 1;
    const INVALID: &str = "Use Ctrl+Alt or Ctrl+Shift with a letter A to X.";
    pub fn parse(binding: &str) -> Result<(u32, u32), String> {
        let (prefix, key) = binding.rsplit_once('+').ok_or(INVALID)?;
        let extra = match prefix {
            "Ctrl+Alt" => MOD_ALT,
            "Ctrl+Shift" => MOD_SHIFT,
            _ => return Err(INVALID.into()),
        };
        match key.as_bytes() {
            // Screenshot Editor handles Ctrl+Y/Z with either extra modifier.
            [b'Y' | b'Z'] => Err("Y and Z are reserved for undo and redo.".into()),
            [ch @ b'A'..=b'X'] => Ok((MOD_CONTROL | extra, u32::from(*ch))),
            _ => Err(INVALID.into()),
        }
    }

    pub struct Registration {
        binding: String,
        id: u32,
        thread: Option<thread::JoinHandle<()>>,
    }

    impl Drop for Registration {
        fn drop(&mut self) {
            // RegisterHotKey(NULL, ...) and UnregisterHotKey must share an owner thread.
            unsafe {
                PostThreadMessageW(self.id, WM_QUIT, 0, 0);
            }
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    #[derive(Default)]
    pub struct Shortcut(pub Option<Registration>);

    impl Shortcut {
        #[cfg(test)]
        pub fn thread_id(&self) -> u32 {
            self.0.as_ref().unwrap().id
        }

        pub fn set(
            &mut self,
            binding: Option<&str>,
            activate: impl Fn() + Send + 'static,
        ) -> Result<(), String> {
            if self.0.as_ref().map(|r| r.binding.as_str()) == binding {
                return Ok(());
            }
            let Some(binding) = binding else {
                self.0 = None;
                return Ok(());
            };
            let (mods, key) = parse(binding)?;
            let (ready, status) = mpsc::channel();
            let thread = thread::Builder::new()
                .name("cipherloom-shortcut".into())
                .spawn(move || unsafe {
                    let mut msg = MSG::default();
                    // Ensure a message queue exists before the registration is visible to its owner.
                    PeekMessageW(&mut msg, null_mut(), 0, 0, PM_NOREMOVE);
                    if RegisterHotKey(null_mut(), ID, mods | MOD_NOREPEAT, key) == 0 {
                        let _ = ready.send(Err(
                            "Shortcut already in use or unavailable. Try another combination.",
                        ));
                        return;
                    }
                    if ready.send(Ok(GetCurrentThreadId())).is_ok() {
                        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                            if msg.message == WM_HOTKEY
                                && msg.wParam == ID as usize
                                && msg.lParam as u32 == (key << 16) | mods
                            {
                                activate();
                            }
                        }
                    }
                    UnregisterHotKey(null_mut(), ID);
                })
                .map_err(|e| e.to_string())?;
            // Only replace (and drop) the old listener once the new key is ours.
            let id = status
                .recv()
                .map_err(|_| "Shortcut registration failed.")??;
            self.0 = Some(Registration {
                binding: binding.into(),
                id,
                thread: Some(thread),
            });
            Ok(())
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::windows::*;
    use std::{sync::mpsc, time::Duration};
    use windows_sys::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_HOTKEY};

    #[test]
    fn shortcut_rejects_bare_keys_and_app_shortcuts() {
        for invalid in [
            "",
            "K",
            "Ctrl+K",
            "Cmd+K",
            "Ctrl+Alt+",
            "Ctrl+Alt+KK",
            "Ctrl+Shift+7",
        ] {
            assert!(parse(invalid).is_err(), "{invalid}");
        }
        assert_eq!(parse("Ctrl+Alt+K").unwrap(), (3, 75));
        assert_eq!(parse("Ctrl+Shift+X").unwrap(), (6, 88));
        for key in ["Ctrl+Shift+Z", "Ctrl+Alt+Z", "Ctrl+Shift+Y", "Ctrl+Alt+Y"] {
            assert!(parse(key).unwrap_err().contains("undo and redo"));
        }
    }

    #[test]
    fn shortcut_conflict_keeps_old_activation_and_disable_and_drop_release_bindings() {
        let mut current = Shortcut::default();
        let mut other = Shortcut::default();
        let (send, receive) = mpsc::channel();
        let mut candidates = ('A'..='X').rev().map(|key| format!("Ctrl+Alt+{key}"));
        let old = candidates
            .find(|s| {
                let send = send.clone();
                current
                    .set(Some(s), move || {
                        let _ = send.send(());
                    })
                    .is_ok()
            })
            .unwrap();
        let new = candidates
            .find(|s| other.set(Some(s), || {}).is_ok())
            .unwrap();
        let owner = current.thread_id();
        assert!(current.set(Some("Ctrl+Shift+Z"), || {}).is_err());
        assert_eq!(current.thread_id(), owner);
        assert!(current.set(Some(&new), || {}).is_err());
        assert!(other.set(Some(&old), || {}).is_err());
        current.set(Some(&old), || {}).unwrap();
        let (mods, key) = parse(&old).unwrap();
        unsafe {
            assert_ne!(
                PostThreadMessageW(
                    current.thread_id(),
                    WM_HOTKEY,
                    1,
                    ((key << 16) | mods) as isize
                ),
                0
            );
        }
        receive.recv_timeout(Duration::from_secs(2)).unwrap();
        drop(other);
        current.set(Some(&new), || {}).unwrap();
        let mut retry = Shortcut::default();
        retry.set(Some(&old), || {}).unwrap();
        current.set(None, || {}).unwrap();
        retry.set(Some(&new), || {}).unwrap();
    }
}
