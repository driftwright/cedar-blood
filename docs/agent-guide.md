# cedar-blood Agent Guide

A practical, machine-friendly playbook for autonomous AI coding agents authoring, reviewing, verifying, and embedding [Cedar 4.x](https://www.cedarpolicy.com/) authorization policies with `cedar-blood`.

> **Quick navigation:** [`README.md`](../README.md) · [`llms.txt`](../llms.txt) · [`AGENTS.md`](../AGENTS.md) · [`skills/cedar-blood/SKILL.md`](../skills/cedar-blood/SKILL.md) · [`docs/architecture.md`](architecture.md) · [`pkg/cedar-ffi/README.md`](../pkg/cedar-ffi/README.md)

---

## 1. Safe Policy-Edit Verification Loop

Always run `cedar-cli` with `--json` (accepted **before or after** any subcommand). Every `--json` response is compact, single-line JSON on `stdout` with a stable envelope:

```json
{"schema_version":1,"ok":true,"command":"<cmd>","exit_code":0,...}
```

**Core invariants for agents:**
- `ok` is always equal to `(exit_code == 0)`.
- `cedar-cli --json` never emits ANSI colors and never prompts interactively.
- Pass `-` in place of `<file.cedar>` (on `check`, `eval`, `partial`, `verify`, `fmt`, `ast`) or `<file.cedarschema>` (on `schema`) to validate in-memory drafts over `stdin` without touching disk.
- Every parse error, lint finding, and CLI error includes an actionable `fix_hint` string so you can self-correct in one iteration.

### Deterministic Exit-Code Branching

| Exit Code | Meaning | Agent Action |
| --- | --- | --- |
| `0` | Success (`ok: true`) | Proceed to next gate in the verification loop. |
| `1` | Syntax, schema, lint-error, JSON, or I/O error | Read `findings[].fix_hint` or `error.fix_hint`, patch the policy/input, and re-run from Step 1. |
| `2` | Invalid CLI usage | Fix command flags/arguments using `error.fix_hint` and retry (do not edit the policy). |
| `3` | Concrete `eval` returned `Deny` | Inspect `determining_policies` and `traces[]` to confirm whether `Deny` was intended; if not, adjust policy or test fixture. |
| `4` | Security regression, violated invariant, or unformatted policy | **Hard stop on merge:** for `diff`, inspect `newly_allowed[]`; for `verify`, inspect `counterexample`; for `fmt --check`, write `formatted` back to disk. |

### Step-by-Step Verification Loop

#### Step 1 — Parse, Lint, and Schema-Validate (`check --schema --json`)

```sh
./target/cedar-cli check examples/photoflash.cedar \
  --schema examples/photoflash.cedarschema \
  --json
```

Expected `--json` output (exit `0`):

```json
{"schema_version":1,"ok":true,"command":"check","exit_code":0,"policy_count":6,"schema_validated":true,"error_count":0,"warning_count":0,"findings":[]}
```

On a schema or lint failure (exit `1`), inspect `findings[]` and apply `fix_hint`:

```json
{"schema_version":1,"ok":false,"command":"check","exit_code":1,"policy_count":1,"schema_validated":true,"error_count":1,"warning_count":0,"findings":[{"severity":"error","code":"UnknownEntityType","policy_index":0,"line":1,"col":18,"start":17,"end":36,"message":"unknown entity type `PhotoFlash::Admin`","fix_hint":"Declare this entity type in your `.cedarschema` file or fix the entity type name/namespace typo."}]}
```

On a syntax parse error (exit `1`), inspect `error.line`, `error.col`, `error.kind`, and `error.fix_hint`:

```json
{"schema_version":1,"ok":false,"command":"check","exit_code":1,"error":{"kind":"UnexpectedEof","line":2,"col":1,"start":12,"end":12,"message":"expected `;` after policy","fix_hint":"Complete the truncated declaration (check for unclosed `(`, `{`, or missing `;`)."}}
```

To test a draft policy from `stdin` before writing to disk:

```sh
printf 'permit (principal, action, resource);' | ./target/cedar-cli check - --schema examples/photoflash.cedarschema --json
```

#### Step 2 — Prove Security Invariants (`verify --never-allow` / `--must-allow`)

```sh
# Prove suspended user mallory can NEVER view any photo
./target/cedar-cli verify examples/photoflash.cedar \
  --entities examples/photoflash.entities.json \
  --action 'PhotoFlash::Action::"viewPhoto"' \
  --never-allow \
  --principal 'PhotoFlash::User::"mallory"' \
  --json
```

Expected `--json` output when proved (exit `0`):

```json
{"schema_version":1,"ok":true,"command":"verify","exit_code":0,"property":"never_allow","verdict":"Proved","checked":11,"counterexample":null,"determining_policies":[]}
```

If violated (exit `4`), `counterexample` gives the exact failing `(principal, action, resource)` triple and `determining_policies` pinpoints the offending policy index(es):

```json
{"schema_version":1,"ok":false,"command":"verify","exit_code":4,"property":"never_allow","verdict":"Violated","checked":1,"counterexample":{"principal":"PhotoFlash::User::\"mallory\"","action":"PhotoFlash::Action::\"viewPhoto\"","resource":"PhotoFlash::Photo::\"sunset.jpg\""},"determining_policies":[0]}
```

#### Step 3 — Diff Against Baseline Policies (`diff --json`)

```sh
./target/cedar-cli diff baseline.cedar candidate.cedar \
  --entities examples/photoflash.entities.json \
  --action 'PhotoFlash::Action::"viewPhoto"' \
  --action 'PhotoFlash::Action::"editPhoto"' \
  --action 'PhotoFlash::Action::"deletePhoto"' \
  --json
```

Exit `0` means zero privilege escalations (`newly_allowed_count == 0`, status `"equivalent"` or `"more_restrictive"`). Exit `4` means at least one previously denied request is now allowed (`newly_allowed_count > 0`, status `"regression"` or `"changed"`). See [Section 3](#3-formal-security-regression-gate) for the full JSON shape.

#### Step 4 — Evaluate Concrete Allow & Deny Fixtures (`eval --json`)

```sh
./target/cedar-cli eval examples/photoflash.cedar \
  --entities examples/photoflash.entities.json \
  --request examples/photoflash.request.json \
  --schema examples/photoflash.cedarschema \
  --strict \
  --json
```

> **Schema semantics in `eval`, `partial`, `diff`, and `verify` (`.cedarschema` & `.cedarschema.json`):** Every schema-accepting command auto-detects both human-readable `.cedarschema` and Cedar 4.x JSON Schema Format (`.cedarschema.json`). Passing `--schema` alone guides Cedar JSON decoding (implicit entity refs, extension strings) and injects schema action hierarchies, without rejecting omitted or unexpected attributes. Add `--strict` (which requires `--schema`) to enforce full pre-evaluation validation of required entity/record/context fields, closed shapes, recursive attribute/tag types, entity parent types (`memberOf`), `enum` entity IDs, and action/filter applicability (`appliesTo`). On strict validation failure, the command exits with code `1` and returns `{"schema_version":1,"ok":false,"command":"<cmd>","exit_code":1,"error":{"kind":"ValidationError","message":"...","fix_hint":"...","findings":[{"code":"...","target":"request"|"entities","path":"...","message":"...","fix_hint":"..."}]}}` with no policy result (distinct from `Allow` exit `0`, `Deny` exit `3`, and gate failure exit `4`).

Expected `--json` output on `Allow` (exit `0`; `Deny` returns exit `3` with `"ok":false`):

```json
{"schema_version":1,"ok":true,"command":"eval","exit_code":0,"decision":"Allow","determining_policies":[1],"errors":[],"traces":[{"index":0,"id":"owner-full-access","effect":"permit","scope_matched":true,"outcome":"NotApplicable","error":null},{"index":1,"id":"public-showcase-view","effect":"permit","scope_matched":true,"outcome":"Satisfied","error":null},{"index":2,"id":"shared-photo-view","effect":"permit","scope_matched":true,"outcome":"NotApplicable","error":null},{"index":3,"id":"corporate-upload","effect":"permit","scope_matched":false,"outcome":"NotApplicable","error":null},{"index":4,"id":"private-photo-forbid","effect":"forbid","scope_matched":true,"outcome":"NotApplicable","error":null},{"index":5,"id":"require-auth-and-valid-source","effect":"forbid","scope_matched":true,"outcome":"NotApplicable","error":null}]}
```

Always inspect `errors[]`: because Cedar isolates per-policy evaluation errors, a policy can error without aborting sibling policies. An unexpected `AttrNotFound`, `TypeError`, or `IntegerOverflow` in `errors[]` usually signals a bug in a `when`/`unless` guard.

#### Step 5 — Enforce Canonical Formatting (`fmt --check --json`)

```sh
./target/cedar-cli fmt examples/photoflash.cedar --check --json
```

- Exit `0` (`"changed":false`): already canonical.
- Exit `4` (`"changed":true`): write the returned `"formatted"` string back to the `.cedar` file (or run `./target/cedar-cli fmt <file.cedar> > <file.cedar>.tmp && mv <file.cedar>.tmp <file.cedar>`).

---

## 2. MCP Server Integration (`cedar-mcp`)

`cedar-mcp` (`apps/cedar-mcp`, `caps: [.Stdio]`) is a pure-Blood, line-delimited JSON-RPC 2.0 MCP server. Because it declares only `[.Stdio]`, it cannot read files, access environment variables, or open sockets — every input is passed explicitly in tool arguments.

### Build & Client Config

```sh
blood build cedar.mcp.main -o target/cedar-mcp
```

Add to your MCP client configuration (e.g., Claude Desktop, Cursor, Windsurf):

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

### Protocol Handshake (`initialize` + `notifications/initialized`)

Send one compact JSON-RPC 2.0 object per newline on `stdin`; read one JSON-RPC 2.0 response per newline on `stdout`.

**Request (`initialize`):**
```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"coding-agent","version":"1.0.0"}}}
```

**Response:**
```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"cedar-blood-mcp","version":"0.3.0"}}}
```

**Notification (produces no response line):**
```json
{"jsonrpc":"2.0","method":"notifications/initialized"}
```

### Discovering Tools (`tools/list`)

**Request:**
```json
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
```

Returns the JSON Schema definitions for all 5 tools: `cedar_fmt`, `cedar_check`, `cedar_eval`, `cedar_partial_eval`, and `cedar_diff`.

### Calling All 5 Tools (`tools/call`)

Every `tools/call` response wraps the tool output in `result.content[0].text` alongside `result.isError` (`false` on success, `true` on parse/validation/argument errors). Protocol-level errors return standard JSON-RPC error codes (`-32700` Parse error, `-32600` Invalid Request, `-32601` Method not found, `-32602` Invalid params / unknown tool).

#### 1. `cedar_check` (lint + optional schema validation)

```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"cedar_check","arguments":{"policy":"permit (principal is PhotoFlash::User, action == PhotoFlash::Action::\"viewPhoto\", resource is PhotoFlash::Photo);","schema":"namespace PhotoFlash { entity User; entity Photo; action viewPhoto appliesTo { principal: [User], resource: [Photo] }; }"}}}
```

Response (`isError: false`):
```json
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"ok: 1 policy(s) checked (0 warning(s))"}],"isError":false}}
```

#### 2. `cedar_eval` (`schema`, `strict`, `links`, `format`: `"explain"` default or `"json"`)

```json
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"cedar_eval","arguments":{"policy":"@id(\"allow-alice\") permit (principal == User::\"alice\", action == Action::\"view\", resource == Photo::\"p1\");","entities":"[{\"uid\":{\"type\":\"User\",\"id\":\"alice\"},\"attrs\":{},\"parents\":[]},{\"uid\":{\"type\":\"Photo\",\"id\":\"p1\"},\"attrs\":{},\"parents\":[]}]","request":"{\"principal\":{\"type\":\"User\",\"id\":\"alice\"},\"action\":{\"type\":\"Action\",\"id\":\"view\"},\"resource\":{\"type\":\"Photo\",\"id\":\"p1\"},\"context\":{}}","format":"json"}}}
```

Response (`result.content[0].text` is a JSON string with `decision`, `determining_policies`, `errors`, `traces`):
```json
{"jsonrpc":"2.0","id":4,"result":{"content":[{"type":"text","text":"{\"decision\":\"Allow\",\"determining_policies\":[0],\"errors\":[],\"traces\":[{\"index\":0,\"id\":\"allow-alice\",\"effect\":\"permit\",\"scope_matched\":true,\"outcome\":\"Satisfied\",\"error\":null}]}"}],"isError":false}}
```

Pass `"format": "explain"` (or omit `format`) for a multi-line human-readable trace including `@advice` annotations. Pass `"schema"` (`.cedarschema` or `.cedarschema.json`) for schema-guided JSON coercion and action hierarchies, and set `"strict": true` (requires `"schema"`) to enforce strict pre-evaluation schema validation (returning `isError: true` with structured `ValidationError` JSON on failure).

#### 3. `cedar_partial_eval` (unknown request fields -> residual Cedar)

```json
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"cedar_partial_eval","arguments":{"policy":"permit (principal == User::\"alice\", action == Action::\"view\", resource) when { resource.public };","entities":"[{\"uid\":{\"type\":\"User\",\"id\":\"alice\"},\"attrs\":{},\"parents\":[]}]","principal":"User::\"alice\"","action":"Action::\"view\""}}}
```

Response (`Decision: RESIDUAL` with simplified residual policy text):
```json
{"jsonrpc":"2.0","id":5,"result":{"content":[{"type":"text","text":"Decision: RESIDUAL\nSatisfied permits: none\nSatisfied forbids: none\nResidual policies (1):\npermit (\n    principal == User::\"alice\",\n    action == Action::\"view\",\n    resource\n)\nwhen {\n    resource.public\n};\n"}],"isError":false}}
```

#### 4. `cedar_diff` (exhaustive finite-domain regression diff)

```json
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"cedar_diff","arguments":{"old_policy":"permit (principal == User::\"alice\", action == Action::\"view\", resource == Photo::\"p1\");","new_policy":"permit (principal, action == Action::\"view\", resource == Photo::\"p1\");","entities":"[{\"uid\":{\"type\":\"User\",\"id\":\"alice\"},\"attrs\":{},\"parents\":[]},{\"uid\":{\"type\":\"User\",\"id\":\"bob\"},\"attrs\":{},\"parents\":[]},{\"uid\":{\"type\":\"Photo\",\"id\":\"p1\"},\"attrs\":{},\"parents\":[]}]","actions":["Action::\"view\""]}}}
```

Response reports `Policy Diff Report (MORE PERMISSIVE / REGRESSION)`, counts (`Total checked`, `Unchanged allow`, `Unchanged deny`, `Newly allowed (regressions)`, `Newly denied (revocations)`), and lists each counterexample.

#### 5. `cedar_fmt` (canonical formatting)

```json
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"cedar_fmt","arguments":{"policy":"permit(principal,action,resource)when{true};"}}}
```

Response returns canonically indented Cedar text in `result.content[0].text` with `isError: false`.

---

## 3. Formal Security Regression Gate

Before committing or opening a PR that modifies `.cedar` policies, run both **differential analysis** (`diff --json`) and **invariant verification** (`verify --json`). Both exhaustively check the finite domain formed by all entities in `--entities` and all `--action` UIDs.

### Regression Diff (`cedar-cli diff --json`)

```sh
./target/cedar-cli diff baseline.cedar candidate.cedar \
  --entities examples/photoflash.entities.json \
  --action 'PhotoFlash::Action::"viewPhoto"' \
  --action 'PhotoFlash::Action::"editPhoto"' \
  --action 'PhotoFlash::Action::"deletePhoto"' \
  --json
```

**`--json` shape:**

```json
{
  "schema_version": 1,
  "ok": false,
  "command": "diff",
  "exit_code": 4,
  "status": "regression",
  "total_checked": 363,
  "unchanged_allow": 18,
  "unchanged_deny": 344,
  "newly_allowed_count": 1,
  "newly_denied_count": 0,
  "newly_allowed": [
    {
      "principal": "PhotoFlash::User::\"alice\"",
      "action": "PhotoFlash::Action::\"deletePhoto\"",
      "resource": "PhotoFlash::Photo::\"sunset.jpg\"",
      "old_decision": "Deny",
      "new_decision": "Allow",
      "old_determining_policies": [],
      "new_determining_policies": [0]
    }
  ],
  "newly_denied": []
}
```

- `status` values:
  - `"equivalent"` (`exit_code: 0`) — `newly_allowed_count == 0 && newly_denied_count == 0`
  - `"more_restrictive"` (`exit_code: 0`) — `newly_allowed_count == 0 && newly_denied_count > 0`
  - `"regression"` (`exit_code: 4`) — `newly_allowed_count > 0 && newly_denied_count == 0`
  - `"changed"` (`exit_code: 4`) — `newly_allowed_count > 0 && newly_denied_count > 0`
- `newly_allowed` and `newly_denied` include up to 50 concrete samples each, with `newly_allowed_count` / `newly_denied_count` reporting the exact totals.

### Invariant Verification (`cedar-cli verify --json`)

Use `--never-allow` for negative security guarantees (e.g., suspended users, non-owners accessing private vaults) and `--must-allow` for availability guarantees (e.g., owners can edit their own photos). Filter the domain with any combination of `--principal-type`, `--principal`, `--resource-type`, and `--resource`:

```sh
# Negative invariant: suspended user mallory must NEVER be allowed any photo action
./target/cedar-cli verify candidate.cedar \
  --entities examples/photoflash.entities.json \
  --action 'PhotoFlash::Action::"viewPhoto"' \
  --action 'PhotoFlash::Action::"editPhoto"' \
  --action 'PhotoFlash::Action::"deletePhoto"' \
  --never-allow \
  --principal 'PhotoFlash::User::"mallory"' \
  --resource-type 'PhotoFlash::Photo' \
  --json

# Positive invariant: owner bob must ALWAYS be allowed to delete his own sunset.jpg
# (note: supply --entities/policies whose context-free rules hold over empty context `{}`)
./target/cedar-cli verify candidate.cedar \
  --entities examples/photoflash.entities.json \
  --action 'PhotoFlash::Action::"deletePhoto"' \
  --must-allow \
  --principal 'PhotoFlash::User::"bob"' \
  --resource 'PhotoFlash::Photo::"sunset.jpg"' \
  --json
```

> **Note on `context` in `diff` and `verify`:** Both commands evaluate across the finite entity/action domain using empty context `{}`. If a policy guards on `context.*` (such as `examples/photoflash.cedar` policy #5 requiring `context.network.authenticated`), a missing context attribute triggers an isolated `AttrNotFound` error on that policy; test context-dependent policies additionally with concrete `eval --json` fixtures or custom `AnalysisDomain.contexts` in Blood.

### Ready-to-Use CI / Pre-Commit Gate Script

```sh
#!/usr/bin/env sh
set -eu

CLI=./target/cedar-cli
SCHEMA=examples/photoflash.cedarschema
ENTITIES=examples/photoflash.entities.json
OLD=baseline.cedar
NEW=candidate.cedar

# 1. Schema + lint validation (exit 0 required)
"$CLI" check "$NEW" --schema "$SCHEMA" --json

# 2. Canonical formatting check (exit 0 required; exit 4 if unformatted)
"$CLI" fmt "$NEW" --check --json

# 3. Formal invariant: suspended user mallory can never view/edit/delete photos
"$CLI" verify "$NEW" \
  --entities "$ENTITIES" \
  --action 'PhotoFlash::Action::"viewPhoto"' \
  --action 'PhotoFlash::Action::"editPhoto"' \
  --action 'PhotoFlash::Action::"deletePhoto"' \
  --never-allow \
  --principal 'PhotoFlash::User::"mallory"' \
  --json

# 4. Differential regression check: block any newly allowed request (exit 4 on escalation)
"$CLI" diff "$OLD" "$NEW" \
  --entities "$ENTITIES" \
  --action 'PhotoFlash::Action::"viewPhoto"' \
  --action 'PhotoFlash::Action::"editPhoto"' \
  --action 'PhotoFlash::Action::"deletePhoto"' \
  --json
```

---

## 4. Partial Evaluation for Query Pushdown & Unknown Contexts

When you know the `principal` and `action` (e.g., "list every `PhotoFlash::Photo` that `alice` can view") — or know the `resource` but not the caller or `context` — run `cedar-cli partial --json` to simplify the policy set against known entity facts before querying a database.

```sh
./target/cedar-cli partial examples/photoflash.cedar \
  --entities examples/photoflash.entities.json \
  --principal 'PhotoFlash::User::"alice"' \
  --action 'PhotoFlash::Action::"viewPhoto"' \
  --json
```

**`--json` shape (exit `0`):**

```json
{
  "schema_version": 1,
  "ok": true,
  "command": "partial",
  "exit_code": 0,
  "decision": "Residual",
  "satisfied_permits": [],
  "satisfied_forbids": [],
  "residual_count": 5,
  "residual_cedar": "@id(\"owner-full-access\")\npermit (...);\n...",
  "errors": []
}
```

### How Agents Use `partial --json`

1. **Short-circuit fast paths:**
   - If `"decision": "Deny"`, **no** concrete completion of the unknown fields can ever be allowed (for example, a suspended user or unconditional `forbid` already fired) — skip the database query and return an empty set immediately.
   - If `"decision": "Allow"`, at least one `permit` is already unconditionally satisfied and no `forbid` can fire — skip per-row authorization checks.
2. **Query pushdown / secondary filtering:**
   - If `"decision": "Residual"`, parse `"residual_cedar"`. Every dead scope (e.g., `uploadPhoto` policies when `action == viewPhoto`) and every known principal/group check (`alice in photographers`) is already folded away.
   - Translate remaining `resource.*` predicates (e.g., `resource.owner == PhotoFlash::User::"alice"`, `resource in PhotoFlash::Album::"public_showcase"`, `!resource.private`) into SQL `WHERE` clauses, or re-evaluate `"residual_cedar"` against candidate rows once concrete `resource` and `context` are loaded.
3. **Error soundness guarantee:**
   - `cedar-blood`'s partial evaluator never silently drops a subexpression that could raise a runtime `EvalError` at concrete evaluation time (property-tested with shrinking `std.Tape` generators in `pkg/cedar/partial_tests.blood`). Re-evaluating `residual_cedar` on any concrete completion yields the exact same `Decision` as evaluating the original policies.

---

## 5. Embedding `cedar-blood` (Blood, WASM, C ABI / Python `ctypes`)

All three embeddable targets declare `caps: []` — untrusted policies, schemas, entities, and requests execute with zero filesystem, network, clock, or environment authority.

### A. Pure-Blood Library (`pkg/cedar`, `caps: []`)

Add `Dep { name: "cedar", caps: [] }` to your `package.blood` and call the library directly:

```blood
namespace my_app

pub fn check_access(pol_src: str, schema_src: str, ent_json: str, req_json: str) -> Result<cedar.Decision, str> {
    let set = cedar.parse_policy_set(pol_src) catch {
        err => return .Err(cedar.format_error(pol_src, err))
    }
    let schema = cedar.parse_schema(schema_src) catch {
        err => return .Err(cedar.format_error(schema_src, err))
    }
    let findings = cedar.validate_policies(set, schema)
    for f in findings {
        if f.severity == .Error {
            return .Err("schema validation error: ${f.message}")
        }
    }
    let store = cedar.parse_entities_json(ent_json) catch {
        err => return .Err("entities error: ${err.message}")
    }
    let req = cedar.parse_request_json(req_json) catch {
        err => return .Err("request error: ${err.message}")
    }
    let resp = cedar.authorize(set, store, req)
    .Ok(resp.decision)
}
```

Other key entrypoints in `pkg/cedar`:
- `cedar.format_policy_set(set)` — canonical formatter
- `cedar.lint_policies(set)` — schema-free static lints
- `cedar.partial_authorize(set, store, partial_req)` — error-sound partial evaluation
- `cedar.verify_never_allow(set, domain, filter)` / `cedar.verify_must_allow(set, domain, filter)` — finite-domain invariant prover
- `cedar.diff_policy_sets(old_set, new_set, domain)` / `cedar.find_shadowed_permits(set, domain)` — differential and dead-policy analysis

### B. Freestanding WebAssembly (`apps/cedar-wasm`, `caps: []`)

Build with zero host imports:

```sh
blood build cedar.wasm --target wasm32-unknown-unknown --emit cdylib -o web/cedar.wasm
```

Call from Node.js or the browser (exports: `memory`, `blood_alloc`, `blood_free`, `cedar_fmt`, `cedar_check`, `cedar_ast`, `cedar_eval`, `cedar_eval_strict`):

```js
import fs from "node:fs";

const mod = await WebAssembly.compile(fs.readFileSync("web/cedar.wasm"));
// Guaranteed 0 host imports:
if (WebAssembly.Module.imports(mod).length !== 0) throw new Error("unexpected imports");

const { exports: e } = await WebAssembly.instantiate(mod, {});
if (typeof e.__wasm_call_ctors === "function") e.__wasm_call_ctors();

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8");

function callCedar(fnName, inputs) {
  const bufs = inputs.map((s) => {
    const bytes = enc.encode(s);
    if (bytes.length === 0) return { ptr: 0, len: 0 };
    const ptr = e.blood_alloc(bytes.length, 16) >>> 0;
    new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes);
    return { ptr, len: bytes.length };
  });
  let cap = 128 * 1024;
  try {
    while (cap <= 8 * 1024 * 1024) {
      const outPtr = e.blood_alloc(cap, 16) >>> 0;
      try {
        const rc = e[fnName](...bufs.flatMap((b) => [b.ptr, b.len]), outPtr, cap) | 0;
        if (rc === -1) { cap *= 2; continue; } // output buffer too small
        const ok = rc >= 0;
        const text = dec.decode(new Uint8Array(e.memory.buffer, outPtr, ok ? rc : -rc));
        return { ok, text };
      } finally {
        e.blood_free(outPtr, cap);
      }
    }
    throw new Error("output exceeded 8 MiB");
  } finally {
    for (const b of bufs) if (b.ptr !== 0) e.blood_free(b.ptr, b.len);
  }
}

const pol = fs.readFileSync("examples/photoflash.cedar", "utf8");
const schema = fs.readFileSync("examples/photoflash.cedarschema", "utf8");
const entities = fs.readFileSync("examples/photoflash.entities.json", "utf8");
const request = fs.readFileSync("examples/photoflash.request.json", "utf8");

console.log(callCedar("cedar_check", [pol, schema]));
console.log(callCedar("cedar_eval", [pol, entities, request]));
```

### C. Native C ABI via Python `ctypes` (`pkg/cedar-ffi`, `caps: []`)

Build the shared library and auto-generated C11 header (`cedar_ffi.h`):

```sh
# Linux (use cedar_ffi.dll on Windows, libcedar_ffi.dylib on macOS)
blood build cedar.ffi --emit cdylib --emit-header target/cedar_ffi.h -o target/libcedar_ffi.so
```

Call directly from Python with zero dependencies:

```python
import ctypes, json, pathlib

lib = ctypes.CDLL("./target/libcedar_ffi.so")  # or ./cedar_ffi.dll / ./libcedar_ffi.dylib
c_in, c_out = ctypes.c_char_p, ctypes.c_void_p

lib.cedar_ffi_check.argtypes = [c_in, ctypes.c_size_t, c_in, ctypes.c_size_t, c_out, ctypes.c_size_t]
lib.cedar_ffi_check.restype = ctypes.c_int32
lib.cedar_ffi_eval_json.argtypes = [
    c_in, ctypes.c_size_t, c_in, ctypes.c_size_t, c_in, ctypes.c_size_t, c_out, ctypes.c_size_t
]
lib.cedar_ffi_eval_json.restype = ctypes.c_int32
lib.blood_last_trap_code.argtypes = []
lib.blood_last_trap_code.restype = ctypes.c_int32

buf = ctypes.create_string_buffer(65536)

def decode(rc: int) -> tuple[bool, str]:
    if lib.blood_last_trap_code() != 0:
        raise RuntimeError(f"cedar_ffi trapped: {lib.blood_last_trap_code()}")
    if rc == -1:
        raise BufferError("output buffer too small")
    return (rc >= 0), buf.raw[: abs(rc)].decode("utf-8")

ex = pathlib.Path("examples")
pol = (ex / "photoflash.cedar").read_bytes()
schema = (ex / "photoflash.cedarschema").read_bytes()
entities = (ex / "photoflash.entities.json").read_bytes()
request = (ex / "photoflash.request.json").read_bytes()

ok, report = decode(lib.cedar_ffi_check(pol, len(pol), schema, len(schema), buf, len(buf)))
assert ok, report

ok, raw_json = decode(
    lib.cedar_ffi_eval_json(pol, len(pol), entities, len(entities), request, len(request), buf, len(buf))
)
assert ok, raw_json
res = json.loads(raw_json)
print(res["decision"], res["determining_policies"])  # Allow [1]
```

See [`pkg/cedar-ffi/README.md`](../pkg/cedar-ffi/README.md) for the complete C11 header (`cedar_ffi_version`, `cedar_ffi_fmt`, `cedar_ffi_check`, `cedar_ffi_eval_explain`, `cedar_ffi_eval_json`, `cedar_ffi_eval_strict_json`), aliasing rules, and multi-threaded `blood_thread_enter()`/`blood_thread_leave()` helpers.
