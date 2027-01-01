fn main() {
    // Formulas are evaluated recursively; give the WebAssembly module a deep stack.
    if std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("wasm32") {
        println!("cargo:rustc-cdylib-link-arg=-zstack-size=16777216");
    }
}
