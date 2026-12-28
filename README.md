# cedar-blood

A pure-Blood, zero-capability (`caps: []`) [Cedar 4.x](https://www.cedarpolicy.com/) policy and authorization engine with an agent-first `--json` CLI, stdio MCP server, freestanding WebAssembly module, and native C-ABI library.

## For Coding Agents

| Resource | Purpose |
| --- | --- |
| [`llms.txt`](llms.txt) | Machine-readable index of packages, CLI commands, MCP tools, and public APIs |
| [`AGENTS.md`](AGENTS.md) | Repo build/test commands, capability invariants, and Blood v0.0.23 coding rules |
| [`skills/cedar-blood/SKILL.md`](skills/cedar-blood/SKILL.md) | Executable agent skill: safe policy-edit loop, CLI `--json` contract, MCP tools, Cedar gotchas |
| [`docs/agent-guide.md`](docs/agent-guide.md) | Step-by-step autonomous playbook: exit-code branching, MCP JSON-RPC, regression gates, embedding |
| [`docs/architecture.md`](docs/architecture.md) | Capability isolation model, M1–M6 pipeline, evaluation semantics, and WASM/C-ABI conventions |

**Copy-paste prompt for coding agents:**

> Read `skills/cedar-blood/SKILL.md` and `docs/agent-guide.md`. Use `cedar-cli --json` (or the `cedar-blood` MCP server via `cedar-mcp`) to schema-validate Cedar policies with `check --schema --json`, prove invariants with `verify --never-allow --json`, gate against privilege escalations with `diff --json`, and verify concrete requests with `eval --json` before finishing any policy edit.

---

## Capability Isolation

Every package declares its exact OS capabilities in `package.blood`, enforced statically by the Blood compiler across the dependency graph:

| Package | Path | Capabilities (`caps`) | Role & Trust Boundary |
| --- | --- | --- | --- |
| `cedar` | `pkg/cedar` | `[]` | Pure-Blood Cedar 4.x core: lexer, parser, AST, formatter, evaluator, `ipaddr`/`decimal`/`datetime`/`duration` extensions, entity `tags` (`hasTag`/`getTag`), template linking, schema-guided JSON loader, `.cedarschema` validator/linter, partial evaluator, finite-domain analyzer. Zero FFI, zero `unsafe`, zero external deps. |
| `cedar.wasm` | `apps/cedar-wasm` | `[]` | Freestanding `wasm32-unknown-unknown` `cdylib` with **zero host imports** (**87.5 KiB gzipped** / **231.9 KiB raw** with `--opt z --lto full`), live at [driftwright.github.io/cedar-blood](https://driftwright.github.io/cedar-blood/). |
| `cedar.ffi` | `pkg/cedar-ffi` | `[]` | Native C-ABI shared library (`.dll` / `.so` / `.dylib`) + auto-generated C11 header (`cedar_ffi.h`). |
| `cedar.mcp` | `apps/cedar-mcp` | `[.Stdio]` | Stdio JSON-RPC 2.0 MCP server (`cedar-blood-mcp`). Cannot access filesystem, network, or env vars. |
| `cedar.cli` | `apps/cedar-cli` | `[.Fs, .Env, .Stdio]` | Agent-first native CLI with universal `--json`, stdin (`-`), `fix_hint` diagnostics, and deterministic exit codes `0`–`4`. |

---

## Agent-First Interfaces

### 1. `cedar-mcp` — Stdio MCP Server (`caps: [.Stdio]`)

Line-delimited JSON-RPC 2.0 server (`protocolVersion: "2024-11-05"`, `serverInfo.name: "cedar-blood-mcp"`) exposing 5 tools:

| Tool | Required Args | Optional Args | Purpose |
| --- | --- | --- | --- |
| `cedar_fmt` | `policy` | — | Format a Cedar policy set into canonical Cedar syntax |
| `cedar_check` | `policy` | `schema` | Parse, statically lint, and optionally schema-validate policies |
| `cedar_eval` | `policy`, `entities`, `request` | `schema`, `links`, `format` (`"explain"` \| `"json"`) | Evaluate an authorization request (with optional schema-guided JSON & template links) |
| `cedar_partial_eval` | `policy`, `entities` | `principal`, `action`, `resource` | Partially evaluate with unknown request fields; emits decision or residual Cedar |
| `cedar_diff` | `old_policy`, `new_policy`, `entities`, `actions` | — | Exhaustively diff two policy sets for privilege escalations and revocations |

**Ready-to-paste MCP client configuration** (Claude Desktop, Cursor, Windsurf, etc. — build first with `blood build cedar.mcp.main -o target/cedar-mcp`):

```json
{
  "mcpServers": {
    "cedar-blood": {
      "command": "/absolute/path/to/cedar-blood/target/cedar-mcp",
      "args": []
    }
  }
}
```

See [`docs/agent-guide.md#2-mcp-server-integration-cedar-mcp`](docs/agent-guide.md#2-mcp-server-integration-cedar-mcp) for exact `initialize`, `tools/list`, and `tools/call` JSON-RPC 2.0 payloads.

### 2. `cedar-cli --json` — Agent-First Native CLI (`caps: [.Fs, .Env, .Stdio]`)

`--json` is accepted **before or after** any subcommand, emits compact single-line JSON (`"schema_version":1`) to `stdout` on both success and failure (no ANSI colors, never prompts), attaches actionable `fix_hint` strings to every parse/lint/CLI error, and accepts `-` to read policies or schemas from `stdin`.

| Command | Synopsis | Key `--json` Fields |
| --- | --- | --- |
| `check` | `cedar-cli check <file.cedar \| -> [--schema <file.cedarschema>] [--json]` | `policy_count`, `schema_validated`, `error_count`, `warning_count`, `findings[]` (`severity`, `code`, `policy_index`, `line`, `col`, `start`, `end`, `message`, `fix_hint`) |
| `eval` | `cedar-cli eval <file.cedar \| -> --entities <e.json> --request <r.json> [--schema <s.cedarschema>] [--links <links.json>] [--explain \| --json]` | `decision` (`"Allow"`\|`"Deny"`), `determining_policies`, `errors[]`, `traces[]` |
| `diff` | `cedar-cli diff <old.cedar> <new.cedar> --entities <e.json> --action <Uid> [--action ...] [--json]` | `status` (`"equivalent"`\|`"more_restrictive"`\|`"regression"`\|`"changed"`), `total_checked`, `unchanged_allow`, `unchanged_deny`, `newly_allowed_count`, `newly_denied_count`, `newly_allowed[]`, `newly_denied[]` |
| `partial` | `cedar-cli partial <file.cedar \| -> --entities <e.json> [--principal <Uid>] [--action <Uid>] [--resource <Uid>] [--json]` | `decision` (`"Allow"`\|`"Deny"`\|`"Residual"`), `satisfied_permits`, `satisfied_forbids`, `residual_count`, `residual_cedar`, `errors[]` |
| `verify` | `cedar-cli verify <file.cedar \| -> --entities <e.json> --action <Uid> [--action ...] (--never-allow \| --must-allow) [--principal-type <Path>] [--principal <Uid>] [--resource-type <Path>] [--resource <Uid>] [--json]` | `property` (`"never_allow"`\|`"must_allow"`), `verdict` (`"Proved"`\|`"Violated"`), `checked`, `counterexample`, `determining_policies` |
| `fmt` | `cedar-cli fmt <file.cedar \| -> [--check] [--json]` | `changed`, `formatted` |
| `schema` | `cedar-cli schema <file.cedarschema \| -> [--json]` | `namespaces`, `entity_types`, `actions`, `common_types` |
| `ast` | `cedar-cli ast <file.cedar \| -> [--json]` | `policy_count`, `ast` |

**Deterministic Exit Codes** (in `--json` mode, `ok` is always `exit_code == 0`):

| Exit Code | Meaning | Triggered By |
| --- | --- | --- |
| `0` | Success | `check` (0 errors), `eval` (`Allow`), `diff` (`newly_allowed_count == 0`), `partial`, `verify` (`Proved`), `fmt` (formatted or `--check` clean), `schema`, `ast`, `--help` |
| `1` | Input / validation error | Parse error, schema error, `check` (`error_count > 0`), invalid JSON input, file I/O or UTF-8 error |
| `2` | Invalid CLI usage | Unknown command/flag, missing required args, invalid EntityUid/Path arg, missing or conflicting `--never-allow`/`--must-allow` |
| `3` | Authorization `DENY` | `eval` returns `Deny` |
| `4` | Policy gate failure | `diff` detects privilege escalation (`newly_allowed_count > 0`), `verify` returns `Violated`, or `fmt --check` finds unformatted input (`changed == true`) |

### 3. `pkg/cedar` — Pure-Blood Library (`caps: []`)

Add directly to any Blood project:

```sh
blood pkg add github:driftwright/cedar-blood@v0.1.0 --path pkg/cedar
```

Import `Dep { name: "cedar", caps: [] }` in any Blood package for zero-capability parsing (`parse_policy_set`, `parse_schema`), formatting (`format_policy_set`), linting/validation (`lint_policies`, `validate_policies`), evaluation (`authorize`, `format_response_json`, `format_response_explain`), template linking (`link_policy_set`), partial evaluation (`partial_authorize`), and formal analysis (`verify_never_allow`, `verify_must_allow`, `find_shadowed_permits`, `diff_policy_sets`).

### 4. `cedar.wasm` — Freestanding WebAssembly (`caps: []`)

Zero-import `wasm32-unknown-unknown` `cdylib` exporting `memory`, `blood_alloc`, `blood_free`, and four UTF-8 slice entrypoints (`i32`: `>= 0` bytes written, `-1` buffer too small, `< -1` negative error byte length):

| Export | Signature `(ptr, len, ..., out_ptr, out_cap) -> i32` | Purpose |
| --- | --- | --- |
| `cedar_fmt` | `(src, out)` | Canonical Cedar formatter |
| `cedar_check` | `(pol, schema, out)` | Lint + optional schema validation |
| `cedar_ast` | `(src, out)` | Structured AST dump |
| `cedar_eval` | `(pol, entities, request, out)` | Request evaluation with explainable trace |

Powers the zero-dependency interactive browser playground in [`web/index.html`](web/index.html).

### 5. `cedar.ffi` — Native C-ABI Shared Library (`caps: []`)

Compiles to a standalone `.dll` / `.so` / `.dylib` with auto-generated C11 header (`cedar_ffi.h`) for C, C++, Python (`ctypes`/`cffi`), Go (`cgo`), Rust, and Node.js. See [`pkg/cedar-ffi/README.md`](pkg/cedar-ffi/README.md) for full ABI rules and examples.

| Symbol | Purpose |
| --- | --- |
| `cedar_ffi_version(out, out_len)` | Library version string (`cedar-blood 0.1.0`) |
| `cedar_ffi_fmt(src, src_len, out, out_len)` | Canonical Cedar formatting |
| `cedar_ffi_check(pol, pol_len, schema, schema_len, out, out_len)` | Linting + optional schema validation (`(NULL, 0)` for lint-only) |
| `cedar_ffi_eval_explain(pol, ..., entities, ..., req, ..., out, out_len)` | Human-readable decision + per-policy trace |
| `cedar_ffi_eval_json(pol, ..., entities, ..., req, ..., out, out_len)` | Structured JSON decision, determining policies, errors, and traces |

---

## Workspace Layout

- `pkg/cedar` — Pure-Blood Cedar 4.x library (`caps: []`) + unit, shrinking `std.Tape` property, partial-eval soundness, monotonicity, and 19-file official Cedar corpus test suites.
- `pkg/cedar-ffi` — Native C-ABI shared library (`caps: []`) + [`pkg/cedar-ffi/README.md`](pkg/cedar-ffi/README.md).
- `apps/cedar-cli` — Agent-first native CLI (`caps: [.Fs, .Env, .Stdio]`).
- `apps/cedar-mcp` — Stdio JSON-RPC 2.0 MCP server (`caps: [.Stdio]`).
- `apps/cedar-wasm` — Freestanding zero-import WASM module (`caps: []`).
- `web/` — Zero-dependency interactive Cedar WASM browser playground (`index.html`).
- `examples/` — PhotoFlash Cedar 4.x policy set, schema, entities JSON, and request JSON (`examples/photoflash.*`).
- `docs/` — [`docs/agent-guide.md`](docs/agent-guide.md) and [`docs/architecture.md`](docs/architecture.md).
- `skills/cedar-blood/` — Agent skill definition ([`SKILL.md`](skills/cedar-blood/SKILL.md)).

---

## Quick Start

```sh
# 1. Type-check, lint, and run all tests (unit + shrinking property tests + official corpus)
blood check
blood lint
blood test --engine vm

# 2. Build the CLI and run the agent-first --json workflow on PhotoFlash
blood build cedar.cli.main -o target/cedar-cli
./target/cedar-cli check examples/photoflash.cedar --schema examples/photoflash.cedarschema --json
./target/cedar-cli eval examples/photoflash.cedar --entities examples/photoflash.entities.json --request examples/photoflash.request.json --json
./target/cedar-cli verify examples/photoflash.cedar --entities examples/photoflash.entities.json --action 'PhotoFlash::Action::"viewPhoto"' --never-allow --principal 'PhotoFlash::User::"mallory"' --json
./target/cedar-cli diff examples/photoflash.cedar examples/photoflash.cedar --entities examples/photoflash.entities.json --action 'PhotoFlash::Action::"viewPhoto"' --json
./target/cedar-cli partial examples/photoflash.cedar --entities examples/photoflash.entities.json --principal 'PhotoFlash::User::"alice"' --action 'PhotoFlash::Action::"viewPhoto"' --json

# 3. Build the stdio MCP server
blood build cedar.mcp.main -o target/cedar-mcp

# 4. Build the freestanding WebAssembly module and launch the browser playground
blood build cedar.wasm --target wasm32-unknown-unknown --emit cdylib --opt z --lto full -o web/cedar.wasm
python -m http.server 8080 --directory web

# 5. Build the native C-ABI shared library + C11 header (use .dll / .dylib on Windows / macOS)
blood build cedar.ffi --emit cdylib --emit-header target/cedar_ffi.h -o target/libcedar_ffi.so
```

---

## Roadmap

- [x] **M1 — Syntax, AST & Formatter (`caps: []`):** Full Cedar 4.x lexer, recursive-descent parser with spans & diagnostics, canonical formatter, unit + shrinking `std.Tape` property tests, and official Cedar corpus round-trip tests.
- [x] **M2 — Evaluator, Extensions, JSON & Explainable Traces (`caps: []`):** Full Cedar evaluation engine, cycle-safe `EntityStore`, pure-Blood `ipaddr` & `decimal` extensions, official Cedar JSON entity/request loader, and `PolicyTrace` / `--explain` / `--json` diagnostics.
- [x] **M3 — Schema Parser & Static Validator/Linter (`caps: []`):** Human-readable `.cedarschema` parser, schema-aware policy validator, static lints (all 9 `LintCode` diagnostics), and CLI integration (`check --schema`, `schema`).
- [x] **M4 — Partial Evaluation & Formal Policy Analyzer (`caps: []`):** Error-sound partial evaluator emitting simplified residual Cedar policies, exhaustive finite-domain invariant prover (`verify_never_allow`, `verify_must_allow`), shadowed-permit detector, and `diff_policy_sets` regression checker.
- [x] **M5 — Tiny WebAssembly & Interactive Playground (`caps: []`):** Freestanding `wasm32-unknown-unknown` cdylib (`cedar_fmt`, `cedar_check`, `cedar_ast`, `cedar_eval`) with zero host imports + zero-dependency browser playground (`web/index.html`).
- [x] **M6 — Runtime & Agent Ecosystem:** Stdio JSON-RPC 2.0 MCP server (`cedar.mcp`, `caps: [.Stdio]`), native C-ABI shared library + C11 header (`cedar.ffi`, `caps: []`), and agent-first `cedar-cli --json` (`check`, `eval`, `diff`, `partial`, `verify`, `fmt`, `schema`, `ast`) with `fix_hint` diagnostics, stdin support, and deterministic exit codes `0`–`4`.

## License

MIT
