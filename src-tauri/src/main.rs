// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
  // Same System32-only rule as build.rs, for DLLs loaded later on demand
  // (the file dialog pulls in d3d11.dll when it opens).
  #[cfg(windows)]
  unsafe {
    extern "system" {
      fn SetDefaultDllDirectories(flags: u32) -> i32;
    }
    SetDefaultDllDirectories(0x800); // LOAD_LIBRARY_SEARCH_SYSTEM32
  }
  app_lib::run();
}
