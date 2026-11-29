# Running RPS5E on an ARM64 phone (Termux)

This is the one technique that puts the emulator's x86-64 code on an ARM64
device, and the two walls it hits. Read the verdict first.

**Verdict.** `rps5e-cli` is an x86-64 Linux binary; `ps5cpu` cannot be
*compiled* for aarch64 (it uses `libc::greg_t`, the `REG_RAX …` signal-frame
indices and `std::arch::x86_64`, and guest code is x86-64 executed natively).
What does exist is **runtime translation**: box64 or FEX-Emu translate the
x86-64 instructions to ARM64 as they run. That is translation, not a port, and
it needs two things an ARM64 phone usually cannot give it:

| Wall | Consequence |
|---|---|
| **Vulkan** | `ps5gpu` needs a Vulkan 1.3 device. Termux's only usable ICD is Turnip (`mesa-vulkan-icd-freedreno`), which targets **Adreno 6xx/7xx**. A phone with a PowerVR, Mali or Xclipse GPU has no Termux-loadable driver and the emulator stops at device creation. |
| **Memory** | The guest is a 13.5 GiB mapping (`ps5hle::memory::TOTAL_BYTES`). Android has no page file, only zram; a 16 GB phone with the emulator, the translated guest and Android itself is at the edge before the game touches memory. |

**Third wall, specific to this emulator.** Translators work on code the
loader maps: box64 and FEX-Emu translate ELF segments and the calls into them.
RPS5E does something else on purpose — the eboot is mapped at `0x8_0000_0000`
and entered through `enter_guest` (`sigsetjmp`, a direct call into the mapped
image, return address `HOST_RETURN_SENTINEL`). That code arrives as data the
emulator placed, not as an ELF segment the translator saw, so a translator may
run it untranslated and die on the first ARM-invalid instruction. Symptom: the
loader finishes, `[pm4]` never appears, and the process dies with `SIGILL`
inside `enter_guest`. That is a translator limitation to confirm on the device,
not something this document can work around; a translator that handles
self-modifying/JIT-style code paths may cope, and FEX has the more complete
handling of the two as of 2026.

Measured baseline for the CPU side: translation costs roughly 2–10x on top of
a native run that is already 1–5 fps. Expect **seconds per frame**, not a
frame rate, even when everything below works.

## Making the phone's own GPU answer (PowerVR, Mali — not Adreno)

Turnip covers Adreno only, but the vendor driver is on every Android device:
`/vendor/lib64/hw/vulkan.<ro.hardware.vulkan>.so`, loaded by Android's own
loader at `/system/lib64/libvulkan.so`. Termux programs resolve `libvulkan.so`
to Termux's Mesa loader first, which is why they see no hardware device. Put
the system loader ahead of it and the vendor driver is enumerated:

```sh
pkg install vulkan-tools
LD_LIBRARY_PATH=/system/lib64:$LD_LIBRARY_PATH vulkaninfo --summary
```

(A direct probe of a Pixel 9 Pro, Mali-G715, reports `name=Mali-G715`,
`api=1.4.305` this way; the path ordering is the whole trick. Community
`vulkan-wrapper-android` ICD packages do the same thing through
`VK_DRIVER_FILES`.)

Then ask what the driver can actually do, because a device that enumerates is
not a device that can render this emulator:

```sh
vulkaninfo | grep -E "apiVersion|textureCompressionBC|multiViewport|fragment_shader_barycentric|push_descriptor|descriptorIndexing|shaderStorageImageWriteWithoutFormat"
```

`ps5gpu` needs Vulkan 1.3, BC-compressed textures for guest formats, multiple
viewports, and its descriptor layout. A published probe of a Tensor-era Mali
driver reports `textureCompressionBC`, `multiViewport` and
`vertexPipelineStoresAndAtomics` **disabled** and no
`VK_KHR_fragment_shader_barycentric`; if a feature in that list is missing, no
wrapper adds it — it is the vendor driver's feature set, and the emulator stops
where it needs the feature.

## Setup (Adreno phone, for the record)

```sh
# 1. Termux (F-Droid), then:
uname -m                      # aarch64 = expected host
pkg install proot-distro vulkan-tools
vulkaninfo --summary          # does any ICD answer? Turnip shows as "Vulkan 1.3 (Turnip)"

# 2. The x86-64 binary, built on a PC:
#    cargo build --release --target x86_64-unknown-linux-gnu
#    copy target/x86_64-unknown-linux-gnu/release/rps5e-cli to the phone

# 3. A translator. box64 from Termux if packaged, otherwise FEX-Emu:
pkg install box64 2>/dev/null || echo "use FEX-Emu (fex-emu Ubuntu arm64 PPA)"
box64 --version

# 4. First contact: no guest code yet, just the binary running translated.
box64 ./rps5e-cli --help
box64 ./rps5e-cli info-pkg "<game>.pkg"     # needs the package layer only

# 5. A real run, headless (no window, no display server):
RPS5E_HEADLESS=1 VK_ICD_FILENAMES="$PREFIX/share/vulkan/icd.d/freedreno_icd.aarch64.json" \
  box64 ./rps5e-cli run "<game folder>" --data-dir ~/rps5e-data \
  --dump-frames ~/frames --dump-every 600
```

`--dump-every 600` writes a frame every ten minutes of game time; if the files
appear at all, the number in `[pm4] flips=` is the only thing worth reading.

## What each step proves

- `box64 ./rps5e-cli --help` **works** → the x86-64 binary runs on the phone.
- `vulkaninfo --summary` **fails** → stop; there is no renderer, and
  `RPS5E_GPU_DEVICE` cannot invent one. Software Vulkan (lavapipe) exists in
  Mesa but is another 50x on a workload that is already far from real time.
- `[pm4] flips=` **rising** → the guest is executing; compare its rate with the
  same run on an x86-64 host. Nothing here makes it faster than that host.

## Why not "convert the game to ARM64"

A shipped PS5 title is compiled x86-64 machine code with no source. Retargeting
it to ARM64 is a rebuild by the studio. Static recompilation of a commercial
game is a multi-year reverse-engineering effort even for simple titles; for a
modern open-world game it does not exist as an available method. Translation
(runtime) is the only thing a user can do, and it is what this file documents.
