# Building RPS5E for the browser (WebAssembly)

This file records what builds for `wasm32-unknown-unknown` today, what does
not, and why. It exists so that "port it to the web" starts from measurements
instead of hope.

Check command (the one these results come from):

```sh
rustup target add wasm32-unknown-unknown
cargo check -p <crate> --target wasm32-unknown-unknown
```

## Builds for the browser

| Crate | What it gives a web page |
|---|---|
| `ps5elf` | SELF/ELF headers, program headers, relocation rules |
| `ps5nid` | NID computation (`malloc` -> `gQX+4GDQjpM`) and the name database |
| `ps5shader` | the shader decoder/disassembler/translator (48 000 lines) |
| `ps5pkg` | package/PFS/disk-image layers over in-memory sources |
| `rps5e-wasm` | the API a page calls: `elf_info`, `nid`, `nid_name`, `disassemble` |

`rps5e-wasm` is plain Rust (no `wasm-bindgen` dependency, no globals), so a
binding layer can be added on top without touching it:

```rust
let info = rps5e_wasm::elf_info(&eboot_bytes)?;      // "container: SELF (decrypted dump)"
let name = rps5e_wasm::nid_name("gQX+4GDQjpM");     // Some("malloc")
let text = rps5e_wasm::disassemble(&blob, 0x1000)?; // the ps5shader-dis output
```

Two notes on the table:

- `ps5shader`'s `ash` (Vulkan) use is in device tests (`#[cfg(test)]`), not
  the library, which is why the library itself builds here.
- `ps5pkg` needed one portable fallback for hosts without positioned file
  reads (`ps5pkg/src/io.rs`, `not(any(unix, windows))` arm): seek + read
  on the handle's cursor. On Linux and Windows nothing changes.

## Does not build for the browser, and cannot be made to

| Crate | Blocker |
|---|---|
| `ps5cpu` | guest PS5 code is x86-64 and runs **natively** on the host CPU (`ps5cpu/src/lib.rs:7`); there is no interpreter. WebAssembly cannot execute guest x86-64. |
| `ps5vm` | guest memory is a 13.5 GiB shared mapping whose write tracking is driven by SIGSEGV/VEH and page protection (`ps5vm/src/os/windows.rs`, `ps5vm/src/os/unix.rs`). wasm32 linear memory is 4 GiB and has no protection faults. |
| `ps5gpu` | 133 745 lines against Vulkan (`ash`), 60 files: push descriptors, fragment-shader barycentrics, multiple queues, device-generated commands. WebGPU has none of these; this is a new backend, not a port. |
| `ps5hle` | 180 867 lines; `openssl` for `libSceSsl` (`ps5hle/src/ssl.rs`) and 45 files of `libc`/`windows_sys` (sockets, threads, signals). |
| `ps5core` / `ps5input` | build `ps5hle`, so they inherit its blockers; both also use the host OS layer. |
| `rps5e-cli` / `rps5e-gui` | the whole emulator plus `egui`/SDL3/FFmpeg. |

A stub of an HLE library or of the memory layer would compile and then
execute nothing, which this project does not do (see `AGENTS.md`: no faked
success). Making those six build for wasm means replacing their
foundations — an interpreter, a 64-bit wasm memory, a WebGPU backend — i.e.
another emulator, not this one.

## The two routes that do work

1. **Browser as a client** (plays games): the emulator keeps running
   natively; a web page shows the library, sends input and receives the
   video stream. `rps5e-wasm` is not needed for this; a new `rps5e-web`
   crate (axum + WebRTC/WebTransport) is.

   The one-way half of it exists today: `scripts/frame-stream.py` serves the
   images of a `--dump-frames` run as a multipart stream, so another machine
   on the network — a Chromebook, a phone — opens `http://<host>:3000/` and
   watches the emulator's frames. It carries no input and no audio, and it
   shows the rate the emulator actually produces; it does not make anything
   run where it cannot.

   ```sh
   rps5e-cli run "<game folder>" --dump-frames local/tmp/frames --dump-every 1
   scripts/frame-stream.py --dir local/tmp/frames --port 3000   # then open it from the other device
   ```
2. **Browser as a toolbox** (this crate): inspect a dump, list NIDs, read
   headers, disassemble shaders, browse package contents, all locally, with
   no upload.

## The page in `web/`

`web/index.html` is route 2 as something you can open: drag a dump's
`eboot.bin` onto it for the SELF headers, type a symbol name or a NID, or
drop a `RPS5E_DUMP_SHADERS` blob to disassemble it. Files are read by the
page and never leave the machine, so it works offline, from a USB drive, on
a machine far too small to run the emulator (measured here: the module is
8.4 MB and the page itself needs no network).

The page calls `crates/rps5e-wasm/src/abi.rs`, a plain C ABI (allocate,
call, read a NUL-terminated string, free) so it needs no `wasm-bindgen` and
no toolchain beyond cargo:

```sh
web/build.sh                                            # cargo + copy, writes web/rps5e_wasm.wasm
node web/smoke-test.js                                  # the C ABI in Node, no browser
python3 -m http.server 8000 --directory web             # then open http://localhost:8000/
```

`web/build.sh` builds the `dist` profile: the release profile keeps DWARF,
which made the module 34.9 MB instead of 8.4 MB.

## Running the checks

```sh
cargo check -p rps5e-wasm -p ps5elf -p ps5nid -p ps5shader -p ps5pkg --target wasm32-unknown-unknown
cargo test  -p rps5e-wasm            # the API and its parsing, on the host
```
