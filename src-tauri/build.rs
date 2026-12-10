fn main() {
  // Resolve the exe's DLL imports from System32 only, so a DLL sitting beside a
  // portable CipherLoom.exe (e.g. a game mod's d3d11.dll in Downloads) is never loaded.
  if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
    println!("cargo:rustc-link-arg-bins=/DEPENDENTLOADFLAG:0x800");
    // secur32.dll only forwards to sspicli.dll, and Windows resolves that forward with the
    // exe's folder first. Delay-loading it moves the load after main.rs locks the search path.
    println!("cargo:rustc-link-arg-bins=/DELAYLOAD:secur32.dll");
    println!("cargo:rustc-link-arg-bins=delayimp.lib");
  }
  tauri_build::build()
}
