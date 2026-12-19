# node.exe aborts at exit with `!(handle->flags & UV_HANDLE_CLOSING)` on Windows

Reproduction of a race in Node.js environment cleanup. A script finishes and prints its
output, then node.exe prints

```text
Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 94
```

and exits with code 0xC0000409 (3221226505) instead of 0. It needs a native addon that
creates external ArrayBuffers or Buffers (Node-API, or `node::Buffer::New()` with a free
callback), and it aborts only on Windows, where libuv asserts in `uv_async_send()` on a
closing handle. Node.js 24 and 26 abort; 22.23.4 did not in our runs.

The fix is open as [nodejs/node#67417](https://github.com/nodejs/node/pull/67417)
("src: stop waking task_queues_async_ before closing it").

## Cause

`Environment::RunCleanup()` in
[`src/env.cc`](https://github.com/nodejs/node/blob/v26.12.1/src/env.cc#L1535-L1541) calls
`ClosePerEnvHandles()`, which closes `task_queues_async_`, and then `CleanupHandles()`,
which sets `task_queues_async_initialized_` to false under
`native_immediates_threadsafe_mutex_`. Between the two calls, the flag is still true for a
handle that libuv already marks as closing.

V8 frees the backing stores of external ArrayBuffers on its platform worker threads
(`ArrayBufferSweeper`). For a Node-API external buffer, the deleter is
`CallbackInfo::OnBackingStoreFree()`, which calls `Environment::SetImmediateThreadsafe()`.
That function takes the same mutex, sees the flag set, and calls
`uv_async_send(&task_queues_async_)`. If the worker gets there inside the window, libuv
aborts the process.

Crash dumps from the official release builds show both threads: three of the vite-plus
case on v26.12.1, three of the C addon on v24.24.0 and one on v26.15.1, all with the same
stacks. The full cdb output is in [`analysis/`](analysis/). In the vite-plus dump on
v26.12.1, the V8 worker thread holds the mutex and aborts:

```text
node!_wassert+0x72
node!uv_async_send+0x32 [deps\uv\src\win\async.c @ 94]
node!node::Environment::SetImmediateThreadsafe+0xab [src\env-inl.h @ 609]
node!node::Buffer::`anonymous namespace'::CallbackInfo::OnBackingStoreFree+0xd3 [src\node_buffer.cc @ 208]
node!v8::internal::BackingStore::~BackingStore+0x3b5 [deps\v8\src\objects\backing-store.cc @ 208]
node!v8::internal::ArrayBufferSweeper::FinalizeAndDelete+0xf2 [deps\v8\src\heap\array-buffer-sweeper.cc @ 442]
node!v8::internal::ArrayBufferSweeper::SweepingState::SweepingJob::SweepYoung+0x126 [deps\v8\src\heap\array-buffer-sweeper.cc @ 542]
node!v8::internal::ArrayBufferSweeper::SweepingState::SweepingJob::Run+0x692 [deps\v8\src\heap\array-buffer-sweeper.cc @ 237]
node!v8::platform::DefaultJobWorker::Run+0xdf
node!node::`anonymous namespace'::PlatformWorkerThread+0x2c6 [src\node_platform.cc @ 82]
```

The main thread has already closed the handle and waits for the mutex at the top of
`CleanupHandles()`:

```text
node!uv_mutex_lock+0x9 [deps\uv\src\win\thread.c @ 387]
node!node::Environment::CleanupHandles+0x10 [src\env.cc @ 1465]
node!node::Environment::RunCleanup+0x2b0 [src\env.cc @ 1541]
node!node::FreeEnvironment+0x16b [src\api\environment.cc @ 575]
node!node::NodeMainInstance::Run+0x544 [src\node_main_instance.cc @ 107]
```

Node.js itself does not create these tracked external buffers, so a script without an
addon cannot reach this path. [`addon/addon.c`](addon/addon.c) is a plain C Node-API addon
with one call, `napi_create_external_arraybuffer()`. napi-rs uses the same call when a Rust
function returns a `Uint8Array` built from a `String` or `Vec`. The vite-plus TypeScript
loader does that for every module it transforms: oxc-node's load hook returns the code as
`Uint8Array::from_string(...)`.

## Run

The workflows run on GitHub-hosted `windows-latest` runners, 4 vCPUs, with 12 children in
parallel. [`scripts/stress.mjs`](scripts/stress.mjs) starts a variant N times with
`process.execPath` and counts the children that exit with 0xC0000409 or print the
assertion.

- [`addon.yml`](.github/workflows/addon.yml): the minimal reproduction with the C addon.
  It runs on every push.
- [`vite-plus.yml`](.github/workflows/vite-plus.yml): the published `vite-plus@1.11.1`
  loader and the variants that narrow it down. Start it from the Actions tab.
- [`oxc-node.yml`](.github/workflows/oxc-node.yml): builds the oxc-node binding from two
  commits on the runner, one that returns each transformed module as a `Uint8Array` and one
  that returns it as a string, and stresses oxc-node's own loader with each build. Start it
  from the Actions tab.

To run it on your own Windows machine with Node.js and Visual Studio C++ build tools:

```sh
git clone https://github.com/why-reproductions-are-required/node-windows-exit-uv-async-closing.git
cd node-windows-exit-uv-async-closing
npm ci
npm run build:addon
node scripts/stress.mjs addon --runs 1000
```

The race needs a busy machine. On an idle desktop, raise `--concurrency` above the number
of CPU cores.

## Variants

| Variant | Command |
| --- | --- |
| `addon` | `node src/addon-exit.cjs` with `COUNT=20000`: make 20000 external ArrayBuffers of 64 bytes, drop them, return |
| `addon-100k` | the same with `COUNT=100000` |
| `addon-gc` | `node --expose-gc src/addon-exit.cjs` with `GC=minor`: `gc({ type: 'minor' })` before the script returns |
| `vite-plus` | `node --import=vite-plus/register ./src/config.ts` with `TSX_TSCONFIG_PATH="configs with spaces/compat.json"` (2 TypeScript modules) |
| `vite-plus-env` | the same with an empty `VP_SCRIPT_TSCONFIG`, the vite-plus CI step with the most hits |
| `vite-plus-many` | `node --import=vite-plus/register ./src/many.ts` (300 TypeScript modules from `scripts/gen-modules.mjs`) |
| `vite-plus-many-gc` | the same with `--expose-gc` and `gc({ type: 'minor' })` before the script returns |
| `oxc-node` | `node --import=./oxc-node-core/register.mjs ./src/config.ts` with `OXC_TSCONFIG_PATH="configs with spaces/compat.json"`: oxc-node's own loader, built by `oxc-node.yml` |
| `oxc-node-many` | the same with `./src/many.ts` (300 TypeScript modules) |
| `js-hooks` | `node --import=./loaders/js-hooks.mjs ./src/config.ts`: in-thread `module.registerHooks()` in plain JavaScript, no addon |
| `binding` | `node --require=./loaders/binding.cjs ./src/plain.mjs`: load the vite-plus native binding, register no hooks |
| `binding-js-hooks` | the vite-plus binding plus the plain JavaScript hooks |
| `node-only` | `node ./src/plain.mjs` |

## Results

Aborts / runs, summed over the runs listed below.

| Variant | 22.23.4 | 24.22.1 | 24.24.0 | 26.12.1 | 26.15.1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `vite-plus-env` | 0 / 3000 | 0 / 3000 | 0 / 3000 | 0 / 3000 | 0 / 3000 |
| `vite-plus` | 0 / 3000 | 0 / 3000 | 0 / 3000 | **9** / 4500 | 0 / 3000 |
| `vite-plus-many` | 0 / 1500 | **1** / 1500 | 0 / 1500 | 0 / 3000 | 0 / 1500 |
| `vite-plus-many-gc` | 0 / 1500 | 0 / 3000 | 0 / 1500 | 0 / 1500 | 0 / 1500 |
| `js-hooks` | 0 / 3000 | 0 / 3000 | 0 / 3000 | 0 / 3000 | 0 / 3000 |
| `binding` | 0 / 3000 | 0 / 3000 | 0 / 3000 | 0 / 3000 | 0 / 3000 |
| `binding-js-hooks` | 0 / 1500 | 0 / 1500 | 0 / 1500 | 0 / 1500 | 0 / 1500 |
| `node-only` | 0 / 3000 | 0 / 3000 | 0 / 3000 | 0 / 3000 | 0 / 3000 |
| `addon` | 0 / 2000 | 0 / 2300 | **61** / 6300 | **2** / 2300 | **47** / 7300 |
| `addon-100k` | 0 / 2000 | 0 / 2000 | 0 / 2000 | 0 / 2000 | 0 / 2000 |
| `addon-gc` | n/a | 0 / 600 | 0 / 300 | 0 / 300 | 0 / 300 |

- The abort needs external ArrayBuffers that V8 frees on a worker thread during exit.
  The variants without them (`js-hooks`, `binding`, `binding-js-hooks`, `node-only`) had
  no aborts. The `binding` variant loads the vite-plus binding with its tokio runtime and
  napi-rs thread-safe function, and creates no external buffers.
- Node.js 22.23.4 never aborted, which matches the table in nodejs/node#67417.
- `gc({ type: 'minor' })` right before exit never aborted on Node.js 24 and 26, and
  `addon-100k` never aborted: more buffers do not raise the rate.
- The rate changes with the workload and the Node.js version. Here the C addon aborted
  most on 24.24.0 and 26.15.1, and the vite-plus loader on 26.12.1. The vite-plus CI saw
  10 aborts between 2026-11-25 and 2026-12-19 on 24.22.1, 24.24.0 and 26.12.1.

Runs:

- [Run 1](https://github.com/why-reproductions-are-required/node-windows-exit-uv-async-closing/actions/runs/50473260074): `vite-plus.yml` (then named `repro.yml`), 1500 runs per job.
- [Run 2](https://github.com/why-reproductions-are-required/node-windows-exit-uv-async-closing/actions/runs/50474090448): `vite-plus.yml` with the 300-module, addon and ProcDump
  jobs. The [ProcDump job for `vite-plus` on 26.12.1](https://github.com/why-reproductions-are-required/node-windows-exit-uv-async-closing/actions/runs/50474090448/job/155741481212)
  captured the vite-plus dumps.
- [Run 3](https://github.com/why-reproductions-are-required/node-windows-exit-uv-async-closing/actions/runs/50475021610) and [run 4](https://github.com/why-reproductions-are-required/node-windows-exit-uv-async-closing/actions/runs/50475831577): `addon.yml`, 1000 runs per job.
- [Run 5](https://github.com/why-reproductions-are-required/node-windows-exit-uv-async-closing/actions/runs/50475839087): `addon.yml` under ProcDump, 4000 runs per job, on
  [24.24.0](https://github.com/why-reproductions-are-required/node-windows-exit-uv-async-closing/actions/runs/50475839087/job/155746920630) and
  [26.15.1](https://github.com/why-reproductions-are-required/node-windows-exit-uv-async-closing/actions/runs/50475839087/job/155746920235). These jobs captured the addon dumps.

### oxc-node: `Uint8Array` against string

[`oxc-node.yml`](.github/workflows/oxc-node.yml) builds oxc-node from
[91bcaae](https://github.com/fengmk2/oxc-node/commit/91bcaae3c5a7a89c634030db3ebe7ed3e7cddbca)
(before: the load hook returns a `Uint8Array`) and from
[bee056f](https://github.com/fengmk2/oxc-node/commit/bee056fd0d2960e4fc885afe2a338546371b3736)
(after: it returns a string, [fengmk2/oxc-node#3](https://github.com/fengmk2/oxc-node/pull/3)).
Aborts / runs, [run 6](https://github.com/why-reproductions-are-required/node-windows-exit-uv-async-closing/actions/runs/50480448124):

| Variant | Build | 24.24.0 | 26.12.1 | 26.15.1 |
| --- | --- | ---: | ---: | ---: |
| `oxc-node` | before | 0 / 4500 | 0 / 4500 | 0 / 4500 |
| `oxc-node` | after | 0 / 4500 | 0 / 4500 | 0 / 4500 |
| `oxc-node-many` | before | 0 / 4500 | **167** / 4500 | **154** / 4500 |
| `oxc-node-many` | after | 0 / 4500 | 0 / 4500 | 0 / 4500 |

On Node.js 24, oxc-node's `register.mjs` uses `module.register()` and runs the hook on a
separate thread; on 26.2 and later it uses `module.registerHooks()`, as the vite-plus loader
does. [`oxc-node-bench.yml`](.github/workflows/oxc-node-bench.yml) times both builds on one
runner, one process at a time ([run 7](https://github.com/why-reproductions-are-required/node-windows-exit-uv-async-closing/actions/runs/50482523065)):
the string build is 2.4 to 2.5 ms faster for `src/many.ts` (about 180 to 260 ms) and within
0.3 ms for `src/config.ts`. The before build also aborted in 6 (26.12.1) and 2 (26.15.1) of
those 200 sequential `src/many.ts` runs.

## Crash dumps

Windows Error Reporting LocalDumps (`HKLM\SOFTWARE\Microsoft\Windows\Windows Error
Reporting\LocalDumps\node.exe`) wrote no dumps for these aborts on the runners, also with
the WER service running. The `procdump` jobs start each child under
[ProcDump](https://learn.microsoft.com/sysinternals/downloads/procdump)
(`procdump -ma -e -x <dir> node.exe ...`) and keep the first three full dumps.
[`scripts/analyze-dumps.ps1`](scripts/analyze-dumps.ps1) reads them with cdb and the
`node_pdb.zip` of the same release.

## Expected behavior

The process exits with code 0 after the script finishes. On Linux and macOS, libuv's
`uv_async_send()` does not check for a closing handle, so the same race ends without an
abort.
