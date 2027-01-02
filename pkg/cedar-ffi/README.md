# `cedar.ffi` — Native C-ABI Shared Library for `cedar-blood`

`cedar.ffi` compiles the pure-Blood `cedar` policy engine into a standalone native C-ABI shared library (`.dll` / `.so` / `.dylib`) with an auto-generated C11 header (`cedar_ffi.h`). Any language with a C FFI — C, C++, Python (`ctypes` / `cffi`), Go (`cgo`), Rust (`extern "C"`), or Node.js (`ffi-napi` / `koffi`) — can embed Cedar formatting, linting, schema validation, and request evaluation directly in-process.

- **Zero host capabilities (`caps: []`):** no filesystem, network, environment, or process access.
- **No external runtime dependencies:** self-contained `cdylib` with hidden Blood runtime symbols.
- **Auto-generated C11 header:** `--emit-header` emits exact ABI prototypes and aliasing notes.

---

## Building

From the `cedar-blood` workspace root:

**Windows (x64, inside a Visual Studio Developer Command Prompt / after `vcvars64.bat`):**

```powershell
blood build cedar.ffi --emit cdylib --emit-header cedar_ffi.h -o cedar_ffi.dll
```

**Linux:**

```sh
blood build cedar.ffi --emit cdylib --emit-header cedar_ffi.h -o libcedar_ffi.so
```

**macOS:**

```sh
blood build cedar.ffi --emit cdylib --emit-header cedar_ffi.h -o libcedar_ffi.dylib
```

---

## C11 Header API (`cedar_ffi.h`)

`blood build cedar.ffi --emit cdylib --emit-header cedar_ffi.h` generates:

```c
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

extern int32_t cedar_ffi_version(
    uint8_t *out_ptr, size_t out_len);

extern int32_t cedar_ffi_fmt(
    const uint8_t *src_ptr, size_t src_len,
    uint8_t *out_ptr, size_t out_len);

extern int32_t cedar_ffi_check(
    const uint8_t *pol_ptr, size_t pol_len,
    const uint8_t *schema_ptr, size_t schema_len,
    uint8_t *out_ptr, size_t out_len);

extern int32_t cedar_ffi_eval_explain(
    const uint8_t *pol_ptr, size_t pol_len,
    const uint8_t *entities_ptr, size_t entities_len,
    const uint8_t *request_ptr, size_t request_len,
    uint8_t *out_ptr, size_t out_len);

extern int32_t cedar_ffi_eval_json(
    const uint8_t *pol_ptr, size_t pol_len,
    const uint8_t *entities_ptr, size_t entities_len,
    const uint8_t *request_ptr, size_t request_len,
    uint8_t *out_ptr, size_t out_len);

extern int32_t cedar_ffi_eval_strict_json(
    const uint8_t *pol_ptr, size_t pol_len,
    const uint8_t *schema_ptr, size_t schema_len,
    const uint8_t *entities_ptr, size_t entities_len,
    const uint8_t *request_ptr, size_t request_len,
    uint8_t *out_ptr, size_t out_len);

/* Blood embedding runtime helpers */
extern int32_t blood_thread_enter(void);
extern void blood_thread_leave(void);
extern int32_t blood_last_trap_code(void);
extern const char *blood_last_trap_msg(void);
extern int32_t blood_cdylib_last_trap(void);

#ifdef __cplusplus
}
#endif
```

### Functions

| Symbol | Description |
|---|---|
| `cedar_ffi_version(out)` | Writes the library version string (e.g. `cedar-blood 0.1.0`) to `out`. |
| `cedar_ffi_fmt(src, out)` | Parses and formats a Cedar policy set into canonical Cedar syntax. |
| `cedar_ffi_check(pol, schema, out)` | Parses, lints, and (when `schema_len > 0` and non-blank) validates policies against a `.cedarschema`. Pass `(NULL, 0)` for `schema` to run lint-only mode. |
| `cedar_ffi_eval_explain(pol, entities, request, out)` | Evaluates a Cedar request JSON against policies and entities JSON, returning a human-readable decision, determining policies, advice, errors, and per-policy trace. |
| `cedar_ffi_eval_json(pol, entities, request, out)` | Evaluates a Cedar request JSON against policies and entities JSON, returning a structured JSON object (`decision`, `determining_policies`, `errors`, `traces`). |
| `cedar_ffi_eval_strict_json(pol, schema, entities, request, out)` | Strictly validates entities and request JSON against a `.cedarschema` before evaluating, returning decision JSON (`rc >= 0`) on success or structured `ValidationError` JSON (`rc < -1`, with `error.kind == "ValidationError"` and `error.findings[]`) on schema validation failure. |

---

## Return-Code & Buffer Contract

Every `cedar_ffi_*` function writes raw UTF-8 bytes (not NUL-terminated) into caller-owned `[out_ptr, out_ptr + out_len)` and returns an `int32_t`:

| Return value (`rc`) | Meaning |
|---|---|
| `rc >= 0` | **Success.** `rc` UTF-8 bytes were written to `out_ptr[0..rc]`. (Note: if `rc == 0`, check `blood_last_trap_code() == 0` to distinguish an empty output from a runtime trap.) |
| `rc == -1` | **Buffer too small** (or empty error). Reallocate a larger `out` buffer and retry. |
| `rc < -1` (`-len`) | **Error / validation failure.** `len = -rc` UTF-8 bytes of a human-readable diagnostic message were written to `out_ptr[0..len]`. |

### Slice & Threading Rules

- **Empty slices:** `(NULL, 0)` is a valid empty input slice (for example, omitting `schema` in `cedar_ffi_check`). Passing `(NULL, n)` with `n > 0` traps on entry.
- **Disjoint output buffer:** `out_ptr` must not overlap any input buffer (`pol_ptr`, `schema_ptr`, `entities_ptr`, `request_ptr`, `src_ptr`).
- **Trap inspection:** On an unexpected trap (e.g. invalid `(NULL, n > 0)` or overlapping writable buffer), `cdylib` entry points return `0` and record the fault on the calling thread; inspect `blood_last_trap_code()` (0 = no trap) and `blood_last_trap_msg()`.
- **Multi-threaded hosts:** Foreign threads may call `blood_thread_enter()` / `blood_thread_leave()` to manage per-thread Blood runtime teardown cleanly.

---

## Python (`ctypes`) Example

This example loads `cedar_ffi.dll` (or `libcedar_ffi.so` / `libcedar_ffi.dylib`) and exercises all six exported functions against `examples/photoflash.*`:

```python
import ctypes
import json
import pathlib

# Adjust path to libcedar_ffi.so (Linux) or libcedar_ffi.dylib (macOS)
lib = ctypes.CDLL("./cedar_ffi.dll")

c_in = ctypes.c_char_p
c_out = ctypes.c_void_p

lib.cedar_ffi_version.argtypes = [c_out, ctypes.c_size_t]
lib.cedar_ffi_version.restype = ctypes.c_int32

lib.cedar_ffi_fmt.argtypes = [c_in, ctypes.c_size_t, c_out, ctypes.c_size_t]
lib.cedar_ffi_fmt.restype = ctypes.c_int32

lib.cedar_ffi_check.argtypes = [
    c_in, ctypes.c_size_t,
    c_in, ctypes.c_size_t,
    c_out, ctypes.c_size_t,
]
lib.cedar_ffi_check.restype = ctypes.c_int32

lib.cedar_ffi_eval_explain.argtypes = [
    c_in, ctypes.c_size_t,
    c_in, ctypes.c_size_t,
    c_in, ctypes.c_size_t,
    c_out, ctypes.c_size_t,
]
lib.cedar_ffi_eval_explain.restype = ctypes.c_int32

lib.cedar_ffi_eval_json.argtypes = [
    c_in, ctypes.c_size_t,
    c_in, ctypes.c_size_t,
    c_in, ctypes.c_size_t,
    c_out, ctypes.c_size_t,
]
lib.cedar_ffi_eval_json.restype = ctypes.c_int32

lib.cedar_ffi_eval_strict_json.argtypes = [
    c_in, ctypes.c_size_t,
    c_in, ctypes.c_size_t,
    c_in, ctypes.c_size_t,
    c_in, ctypes.c_size_t,
    c_out, ctypes.c_size_t,
]
lib.cedar_ffi_eval_strict_json.restype = ctypes.c_int32

lib.blood_last_trap_code.argtypes = []
lib.blood_last_trap_code.restype = ctypes.c_int32

buf = ctypes.create_string_buffer(65536)


def decode(rc: int) -> tuple[bool, str]:
    trap = lib.blood_last_trap_code()
    if trap != 0:
        raise RuntimeError(f"cedar_ffi trapped with code {trap}")
    if rc >= 0:
        return True, buf.raw[:rc].decode("utf-8")
    if rc == -1:
        raise BufferError("output buffer too small")
    return False, buf.raw[:-rc].decode("utf-8")


# 1. Version
ok, version = decode(lib.cedar_ffi_version(buf, len(buf)))
print("Version:", version)  # cedar-blood 0.1.0

# Load example inputs
ex = pathlib.Path("examples")
pol = (ex / "photoflash.cedar").read_bytes()
schema = (ex / "photoflash.cedarschema").read_bytes()
entities = (ex / "photoflash.entities.json").read_bytes()
request = (ex / "photoflash.request.json").read_bytes()

# 2. Format policies
ok, formatted = decode(lib.cedar_ffi_fmt(pol, len(pol), buf, len(buf)))
print(f"Formatted ({len(formatted)} bytes):", formatted.splitlines()[0])

# 3. Check & validate against schema (pass None, 0 for lint-only mode)
ok, report = decode(
    lib.cedar_ffi_check(pol, len(pol), schema, len(schema), buf, len(buf))
)
print("Check:", report.strip())

# 4. Evaluate with human-readable explanation
ok, explanation = decode(
    lib.cedar_ffi_eval_explain(
        pol, len(pol), entities, len(entities), request, len(request), buf, len(buf)
    )
)
print(explanation)

# 5. Evaluate with structured JSON output
ok, json_out = decode(
    lib.cedar_ffi_eval_json(
        pol, len(pol), entities, len(entities), request, len(request), buf, len(buf)
    )
)
result = json.loads(json_out)
print("JSON decision:", result["decision"], "determining:", result["determining_policies"])

# 6. Strictly validate against schema before evaluating (returns ValidationError JSON on failure)
ok, strict_out = decode(
    lib.cedar_ffi_eval_strict_json(
        pol, len(pol), schema, len(schema), entities, len(entities), request, len(request), buf, len(buf)
    )
)
strict_result = json.loads(strict_out)
if ok:
    print("Strict JSON decision:", strict_result["decision"])
else:
    print("Strict validation failed:", strict_result["error"]["kind"], strict_result["error"]["findings"])
```
