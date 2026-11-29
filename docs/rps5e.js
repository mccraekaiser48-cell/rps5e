// RustPS5Emu (RPS5E)
// Copyright (C) 2025-2026 Vladislav Tislenko aka keklick1337
// SPDX-License-Identifier: GPL-2.0-only

// The page's side of the C ABI in `crates/rps5e-wasm/src/abi.rs`: put bytes in
// WebAssembly memory, call one function, read the string it returns. Every
// file is read in the browser and never uploaded, so this works offline and
// on a machine far too small to run the emulator itself.

const WASM = "rps5e_wasm.wasm";
let wasm = null;

const utf8 = new TextEncoder();

/// Load the module. `WebAssembly.instantiate` on bytes instead of
/// `instantiateStreaming`, so a server that sends the wrong Content-Type for
/// `.wasm` (a plain `python3 -m http.server`, for one) still works.
export async function load() {
  const reply = await fetch(WASM);
  if (!reply.ok) throw new Error(`${WASM}: HTTP ${reply.status}`);
  const bytes = await reply.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  wasm = instance.exports;
  if (!wasm.memory || !wasm.rps5e_alloc) throw new Error(`${WASM}: not an RPS5E module`);
  return wasm;
}

/// The NUL-terminated string at `ptr`, read out of the module's memory.
function takeString(ptr) {
  if (!ptr) return "";
  const mem = new Uint8Array(wasm.memory.buffer);
  let end = ptr;
  while (end < mem.length && mem[end] !== 0) end++;
  const text = new TextDecoder().decode(mem.subarray(ptr, end));
  wasm.rps5e_free_string(ptr);
  return text;
}

/// `fn(bytes, ...rest)` with the bytes copied into the module's memory. The
/// memory view is taken after the allocation, because the allocation may grow
/// the memory and detach an earlier view.
function call(fn, bytes, ...rest) {
  const len = bytes.length;
  const ptr = wasm.rps5e_alloc(Math.max(len, 1));
  new Uint8Array(wasm.memory.buffer, ptr, len).set(bytes);
  try {
    return takeString(fn(ptr, len, ...rest));
  } finally {
    wasm.rps5e_free(ptr, Math.max(len, 1));
  }
}

export const elfInfo = (bytes) => call(wasm.rps5e_elf_info, bytes);
export const nidOf = (name) => call(wasm.rps5e_nid, utf8.encode(name));
export const nameOf = (nid) => call(wasm.rps5e_nid_name, utf8.encode(nid));
export const disassemble = (bytes, base) => call(wasm.rps5e_disassemble, bytes, base);
