# AGENTS.md — `cedar-blood`

Instructions for AI coding agents working in this repository (`cedar-blood`, a pure-Blood implementation of Cedar 4.x).

## Workspace & Capability Ceilings

`blood` enforces `caps` statically across the dependency graph. **Never add host capabilities, FFI, `unsafe`, or external dependencies to `pkg/cedar`.**

| Package | Path | `caps` | Role |
|---|---|---|---|
| `cedar` | `pkg/cedar` | `[]` | Pure-Blood core: lexer, parser, AST, formatter, evaluator, `IpAddr`/`Decimal` extensions, JSON loader, `.cedarschema` validator/linter, partial evaluator, finite-domain analyzer. |
| `cedar.wasm` | `apps/cedar-wasm` | `[]` | Freestanding `wasm32-unknown-unknown` `cdylib` (`--export-memory`, 0 host imports) backing `web/index.html`. |
| `cedar.ffi` | `pkg/cedar-ffi` | `[]` | Native C-ABI `cdylib` + auto-generated `cedar_ffi.h`. |
| `cedar.mcp` | `apps/cedar-mcp` | `[.Stdio]` | Stdio JSON-RPC 2.0 / MCP server (`cedar-blood-mcp`). No Fs/Net/Env. |
| `cedar.cli` | `apps/cedar-cli` | `[.Fs, .Env, .Stdio]` | Standalone CLI (`check`, `eval`, `partial`, `diff`, `verify`, `fmt`, `ast`, `schema`). |

Hard capability rules:
- `pkg/cedar`, `apps/cedar-wasm`, and `pkg/cedar-ffi` **must stay `caps: []`**.
- `apps/cedar-mcp` **must stay `caps: [.Stdio]`** (all inputs arrive over JSON-RPC stdin; never read files or env vars).
- Every `Dep { name: "cedar", caps: [] }` must keep `caps: []`.

## Commands (Inner Loop & Finish Gate)

Toolchain: Blood `0.0.30` (`workspace.blood`). Use `--db <dir>` if running multiple Blood commands concurrently to avoid store lock contention.

- **Inner loop** (fast, runs only targeted test file + reachable code):
  ```sh
  blood test --engine vm pkg/cedar/<module>_tests.blood
  blood test --engine vm pkg/cedar/<module>_tests.blood -k <substring>
  ```
- **Finish gate** (run once before finalizing any change):
  ```sh
  blood check
  blood lint
  blood test
  ```
- **Build targets** (verify when touching apps, FFI, or public APIs):
  ```sh
  blood build cedar.cli.main -o target/cedar-cli
  blood build cedar.mcp.main -o target/cedar-mcp
  blood build cedar.wasm --target wasm32-unknown-unknown --emit cdylib -o web/cedar.wasm
  blood build cedar.ffi --emit cdylib --emit-header target/cedar_ffi.h -o target/libcedar_ffi.so
  ```
  (On Windows, native `blood build` requires a Visual Studio x64 environment / `vcvars64.bat`, outputting `.exe`/`.dll`; `blood check`, `blood lint`, and `blood test --engine vm` work directly.)
- **Inspect public API** (never guess signatures):
  ```sh
  blood map --sig pkg/cedar
  blood show --docs cedar.<Symbol>
  ```

## Blood v0.0.30 Coding Conventions

- **Visibility:** Mark every top-level declaration and struct field `pub` or `priv` (never bare).
- **Mutability:** Write `let x: u64 = 0`; `x += 1` — **no `let mut`**. Pass `mut x` or `move x` explicitly at function call sites (method receiver `mut` is automatic). Do not rebind a borrowed local while an inline slot borrow derived from it is still live, and `.clone()` values taken from borrows when an owned value is required.
- **Comments:** `//` and `///` only — **`/* */` block comments are rejected by the parser**.
- **Derives:** **Never put `Clone` in `@derive(...)`** (`.clone()` is built in for cloneable types). Use `@derive(Copy, Eq, Ord, Hash, Show)` for copy enums/small structs and `@derive(Eq, Show)` for owning structs/enums.
- **Unique `priv fn` names in `namespace cedar`:** All files in `pkg/cedar/` share `namespace cedar`, so `priv fn` names collide across files. Prefix file-private helpers by module (`ev_*` in `eval.blood`, `pe_*` in `partial.blood`, `lnt_*` in `lint.blood`, `jsn_*` in `json.blood`, `an_*` in `analyze.blood`, `ent_*` in `entity.blood`).
- **Lexicon & style lint (`blood-lint.json`):** `{"lexicon": true}` is enabled. Follow Blood naming rules (no package-name stutter, `Error`/`*Error`, `as_`/`to_`/`into_`/`from_*`), avoid multiple `bool` parameters on a function (group into a named enum or struct to satisfy `lint[bool_param_flag]`), and pass `blood lint` with zero findings.
- **Error & option handling:** Use `fails { E }` after `-> T`, propagate with `?`, handle with `catch { E { .. } => ... }` or `??`, and use `.Some(v)` / `.None` / `if x is .Some(v)` / `let .Some(v) = x else { ... }`.
- **No trailing semicolons** on statements. Use `s.len()` / `v.len()` (methods, not fields).

## Architectural Invariants

Do not break any of these invariants — all are enforced by unit, corpus, and shrinking `std.Tape` property tests:

1. **Default-deny & forbid-overrides-permit (`eval.blood`):** `authorize` returns `Decision.Allow` iff at least one `permit` is `Satisfied` and zero `forbid` policies are `Satisfied`.
2. **Policy-level error isolation (`eval.blood`):** A runtime `EvalError` in one policy sets only that policy's `PolicyTrace.outcome = .Errored`, records the error, and treats that policy as not satisfied without aborting sibling policies.
3. **Checked `i64` arithmetic (`eval.blood`, `partial.blood`):** `+`, `-`, `*`, and unary `-` (including `-i64.MIN`) check overflow explicitly and fail with `EvalErrorKind.IntegerOverflow` instead of wrapping or trapping.
4. **Cycle-safe entity hierarchy (`entity.blood`):** `EntityStore.is_in` is reflexive (`child == ancestor` -> `true`) and transitive with visited tracking so cyclic parent graphs always terminate.
5. **Polynomial-time `like` matching (`value.blood`):** `match_like` must avoid catastrophic exponential backtracking on repeated `*` wildcards.
6. **Error-sound partial evaluation (`partial.blood`):** `partial_eval_expr` and `partial_authorize` must never discard a subexpression that could raise an `EvalError` at concrete evaluation time (e.g. `<unknown> && false` must NOT fold to `false`). Formatting and reparsing `residual_policies` must preserve the exact concrete `Decision`.
7. **Monotonicity & analyzer laws (`analyze.blood`):** Adding a `forbid` never creates `newly_allowed`; adding a `permit` never creates `newly_denied`; `diff_policy_sets` is symmetric and reflexive.
8. **Zero-import freestanding WASM (`apps/cedar-wasm`):** `WebAssembly.Module.imports(mod).length === 0`. Every exported `cedar_*` / `cedar_ffi_*` function obeys the `i32` return contract (`>= 0` bytes written, `-1` buffer too small, `<-1` `-len` diagnostic bytes written).

## Verification & Safety Checklist

- Adding/changing syntax or formatting -> verify `pkg/cedar/corpus_tests.blood` (19 official Cedar policy sets) and `pkg/cedar/prop_tests.blood` (`parse(format(x)) == x`, fuzzers never trap).
- Changing evaluator or partial evaluator -> verify `pkg/cedar/eval_tests.blood` and `pkg/cedar/partial_tests.blood` (soundness property tests).
- Changing analyzer or linter -> verify `pkg/cedar/analyze_tests.blood` and `pkg/cedar/schema_tests.blood`.
- Changing CLI or MCP -> verify `apps/cedar-cli/cli_tests.blood` / `apps/cedar-mcp/mcp_tests.blood` and keep `skills/cedar-blood/SKILL.md`, `llms.txt`, `README.md`, and `docs/agent-guide.md` in sync.
