---
name: cedar-blood
description: Author, validate, format, evaluate, partially evaluate, diff, and formally verify Cedar 4.x policies using cedar-blood (cedar-cli --json, cedar-mcp, pkg/cedar Blood API, freestanding WASM, and C ABI). Use when editing .cedar or .cedarschema files, debugging authorization decisions, gating security regressions, or embedding Cedar via Blood, WASM, or C FFI.
---

# cedar-blood

Pure-Blood Cedar 4.x policy engine with a zero-capability core (`pkg/cedar`, `caps: []`), agent-first CLI (`cedar-cli`), stdio MCP server (`cedar-mcp`), freestanding zero-import WebAssembly (`cedar.wasm`), and native C-ABI (`cedar.ffi`).

## Recommended Agent Loop for Policy Edits

Run these commands with `--json` (single-line JSON on `stdout`, zero ANSI colors, never prompts) after every `.cedar` or `.cedarschema` edit. Every failure includes `exit_code` and an actionable `fix_hint`.

```sh
# 1. Parse, lint, and schema-validate (pass `-` to read draft policy from stdin)
./target/cedar-cli check policy.cedar --schema app.cedarschema --json

# 2. Prove critical security invariants over an entity store (exit 4 if violated + counterexample)
./target/cedar-cli verify policy.cedar --entities entities.json \
  --action 'Action::"delete"' --never-allow --principal-type Guest --json

# 3. Exhaustively diff against baseline to block privilege escalations (exit 4 if newly_allowed_count > 0)
./target/cedar-cli diff baseline.cedar policy.cedar --entities entities.json \
  --action 'Action::"view"' --action 'Action::"edit"' --json

# 4. Evaluate concrete requests and inspect per-policy traces (exit 0 Allow, 3 Deny)
./target/cedar-cli eval policy.cedar --entities entities.json --request request.json --json

# 5. Verify canonical formatting (exit 4 if unformatted; omit --check to emit formatted Cedar)
./target/cedar-cli fmt policy.cedar --check --json
```

When `ok` is `false`, inspect `error.fix_hint` or `findings[].fix_hint`, patch the policy, and re-run from step 1.

## CLI Reference & Exit Codes

`--json` is accepted **before or after** any subcommand. `-` reads from `stdin` (up to 16 MiB) for `<file.cedar>` on `check`, `eval`, `partial`, `verify`, `fmt`, `ast`, and `<file.cedarschema>` on `schema`.

| Command | Invocation |
|---|---|
| `check` | `cedar-cli check <file.cedar \| -> [--schema <file.cedarschema>] [--json]` |
| `eval` | `cedar-cli eval <file.cedar \| -> --entities <ent.json> --request <req.json> [--schema <s.cedarschema>] [--strict] [--links <links.json>] [--explain \| --json]` |
| `diff` | `cedar-cli diff <old.cedar> <new.cedar> --entities <ent.json> --action <Uid> [--action ...] [--schema <s.cedarschema>] [--strict] [--json]` |
| `partial` | `cedar-cli partial <file.cedar \| -> --entities <ent.json> [--principal <Uid>] [--action <Uid>] [--resource <Uid>] [--schema <s.cedarschema>] [--strict] [--json]` |
| `verify` | `cedar-cli verify <file.cedar \| -> --entities <ent.json> --action <Uid> [--action ...] (--never-allow \| --must-allow) [--principal-type <Path>] [--principal <Uid>] [--resource-type <Path>] [--resource <Uid>] [--schema <s.cedarschema>] [--strict] [--json]` |
| `fmt` | `cedar-cli fmt <file.cedar \| -> [--check] [--json]` |
| `schema` | `cedar-cli schema <file.cedarschema \| -> [--json]` |
| `ast` | `cedar-cli ast <file.cedar \| -> [--json]` |

### Deterministic Exit Codes

| Exit | Meaning |
|---|---|
| `0` | Success (`check` 0 errors, `eval` `Allow`, `diff` `newly_allowed_count == 0`, `partial` ok, `verify` `Proved`, `fmt` ok/`--check` clean, `schema`/`ast` valid, `--help`) |
| `1` | Parse, schema, `--schema --strict` validation error (`ValidationError` in `eval`/`partial`/`diff`/`verify`), lint-error (`check` `error_count > 0`), JSON input, or file I/O / UTF-8 error |
| `2` | Invalid CLI usage (unknown command/flag, missing args, `--strict` without `--schema`, invalid UID/Path, missing/conflicting `--never-allow`/`--must-allow`) |
| `3` | Authorization `Deny` (`eval`) |
| `4` | Security regression (`diff` `newly_allowed_count > 0`), invariant `Violated` (`verify`), or unformatted policy (`fmt --check` with `changed: true`) |

### `--json` Schema (`schema_version: 1`)

Every `--json` response emits one compact JSON object on `stdout` with envelope:
`{"schema_version":1,"ok":<bool>,"command":"<cmd>","exit_code":<0|1|2|3|4>,...}` (`ok === (exit_code == 0)`).

| Command | Additional fields |
|---|---|
| `check` | `policy_count`, `schema_validated`, `error_count`, `warning_count`, `findings: [{ severity: "error"\|"warning", code, policy_index, line, col, start, end, message, fix_hint }]` |
| `eval` | `decision: "Allow"\|"Deny"`, `determining_policies: [u64]`, `errors: [{ kind, message }]`, `traces: [{ index, id, effect, scope_matched, outcome, error }]` |
| `diff` | `status: "equivalent"\|"more_restrictive"\|"regression"\|"changed"`, `total_checked`, `unchanged_allow`, `unchanged_deny`, `newly_allowed_count`, `newly_denied_count`, `newly_allowed` (<=50), `newly_denied` (<=50; each `{ principal, action, resource, old_decision, new_decision, old_determining_policies, new_determining_policies }`) |
| `partial` | `decision: "Allow"\|"Deny"\|"Residual"`, `satisfied_permits: [u64]`, `satisfied_forbids: [u64]`, `residual_count`, `residual_cedar: str`, `errors: [{ kind, message }]` |
| `verify` | `property: "never_allow"\|"must_allow"`, `verdict: "Proved"\|"Violated"`, `checked`, `counterexample: null \| { principal, action, resource }`, `determining_policies: [u64]` |
| `fmt` | `changed: bool`, `formatted: str` |
| `schema` | `namespaces`, `entity_types`, `actions`, `common_types` |
| `ast` | `policy_count`, `ast: str` |
| *Error* | `error: { kind, message, fix_hint }` (parse errors add `line`, `col`, `start`, `end`; `ValidationError` from `--schema --strict` in `eval`/`partial`/`diff`/`verify` adds `findings: [{ code, target, path, message, fix_hint }]` with no policy result; non-parse `kind`: `ValidationError`\|`IoError`\|`Utf8Error`\|`JsonError`\|`UsageError`) |

> **Schema formats (`.cedarschema` & `.cedarschema.json`) and `--schema` vs `--schema --strict`:** Every schema-accepting command and API auto-detects both human-readable `.cedarschema` and Cedar 4.x JSON Schema Format (`.cedarschema.json`). In `eval`, `partial`, `diff`, and `verify`, `--schema` alone guides Cedar JSON decoding and loads schema action hierarchies. Add `--strict` to validate required entity/record/context fields, closed shapes, recursive types, parent types, tags, enum IDs, and action/filter applicability before running (exits `1` with `ValidationError`, never a policy decision/verdict).

## MCP Server (`cedar-mcp`)

Build: `blood build cedar.mcp.main -o target/cedar-mcp`. Capabilities: `[.Stdio]` only (no filesystem, network, or env). Line-delimited JSON-RPC 2.0 (`protocolVersion`: `"2024-11-05"`, `serverInfo`: `{"name":"cedar-blood-mcp","version":"0.2.0"}`). Methods: `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`.

| Tool | Required args | Optional args | Output (`result.content[0].text`) |
|---|---|---|---|
| `cedar_fmt` | `policy` | — | Canonical formatted Cedar policy set |
| `cedar_check` | `policy` | `schema` | Lint/schema findings + `ok:` / `failed:` summary (`isError: true` on errors; accepts `.cedarschema` or `.cedarschema.json`) |
| `cedar_eval` | `policy`, `entities`, `request` | `schema`, `strict` (`bool`), `links`, `format` (`"explain"` default \| `"json"`) | Human-readable trace or `format_response_json` JSON (supports schema-guided JSON, strict pre-evaluation schema validation returning `ValidationError` JSON with `isError: true`, & template links) |
| `cedar_partial_eval` | `policy`, `entities` | `principal`, `action`, `resource` (UID strings) | `Decision: ALLOW\|DENY\|RESIDUAL`, satisfied indices, errors, formatted residual policies |
| `cedar_diff` | `old_policy`, `new_policy`, `entities`, `actions` (`string[]`) | — | Exhaustive diff report (`newly_allowed` / `newly_denied` / summary) |

MCP client config snippet:
```json
{ "mcpServers": { "cedar-blood": { "command": "./target/cedar-mcp" } } }
```

JSON-RPC call example (one line per message on stdin):
```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"cedar_check","arguments":{"policy":"permit(principal, action, resource);"}}}
```

## Blood Library (`pkg/cedar`), WASM & C-ABI

### `pkg/cedar` Quick Reference (`caps: []`, verified via `blood map --sig pkg/cedar`)

```text
Syntax & Format:
  lex(str)->Vec<Token> fails { ParseError } | parse_expr(str)->Expr | parse_policy(str)->Policy | parse_policy_set(str)->PolicySet fails { ParseError }
  decode_string(str,Span)->str | decode_pattern(str,Span)->Vec<PatternElem> fails { ParseError }
  format_expr(Expr)->str | format_policy(Policy)->str | format_policy_set(PolicySet)->str
  line_col(str,u64)->LineCol | format_error(str,ParseError)->str | Path.single(str)->Path

Runtime, Entities & JSON:
  EntityStore.new()->EntityStore | mut .insert(move Entity) | .get_view(EntityUid)->Option<view Entity> | .is_in(EntityUid,EntityUid)->bool
  eval_expr(Expr,EntityStore,Request)->Value fails { EvalError } | authorize(PolicySet,EntityStore,Request)->AuthResponse
  parse_entities_json(str)->EntityStore | parse_request_json(str)->Request | parse_entity_uid_str(str)->EntityUid fails { JsonError }
  format_response_json(AuthResponse)->str | format_response_explain(PolicySet,AuthResponse)->str
  value_eq(Value,Value)->bool | value_record_get(Vec<ValueEntry>,str)->Option<Value> | value_set_from(Vec<Value>)->Value | match_like(str,Vec<PatternElem>)->bool

Extensions:
  IpAddr.parse(str)->IpAddr fails { ExtError } | .to_canonical()->str | .is_ipv4()/.is_ipv6()/.is_loopback()/.is_multicast()/.is_in_range(IpAddr)->bool
  Decimal.parse(str)->Decimal fails { ExtError } | .to_canonical()->str | .less_than/.less_than_or_equal/.greater_than/.greater_than_or_equal(Decimal)->bool

Schema, Validation & Lint:
  parse_schema(str)->Schema fails { ParseError } (auto-detects .cedarschema & .cedarschema.json) | parse_schema_json(str)->Schema fails { SchemaError }
  Schema.has_entity_type(Path)->bool | Schema.has_action(EntityUid)->bool
  lint_policies(PolicySet)->Vec<LintFinding> | validate_policies(PolicySet,Schema)->Vec<LintFinding>
  validate_entities(EntityStore,Schema)->Vec<ValidationFinding> | validate_request(Request,Schema)->Vec<ValidationFinding>
  validate_eval_json(str,str,Schema)->ValidationOutcome fails { JsonError }

Partial Eval & Formal Analyzer:
  partial_eval_expr(Expr,EntityStore,PartialRequest)->PartialValue fails { EvalError } | partial_eval_policy(Policy,EntityStore,PartialRequest)->PartialPolicyOutcome
  partial_authorize(PolicySet,EntityStore,PartialRequest)->PartialResponse | value_to_expr(Value)->Option<Expr>
  AnalysisDomain.from_store(EntityStore,Vec<EntityUid>,Vec<Vec<ValueEntry>>)->AnalysisDomain | RequestFilter.any()->RequestFilter
  verify_never_allow(PolicySet,AnalysisDomain,RequestFilter)->InvariantVerdict | verify_must_allow(PolicySet,AnalysisDomain,RequestFilter)->InvariantVerdict
  find_shadowed_permits(PolicySet,AnalysisDomain)->Vec<u64>
  diff_policy_sets(PolicySet,PolicySet,AnalysisDomain)->PolicyDiffReport | format_diff_report(PolicyDiffReport)->str
  PolicyDiffReport.is_equivalent() / .is_no_more_permissive() / .is_strictly_more_restrictive() -> bool
```

### Freestanding WASM (`cedar.wasm`) & C-ABI (`cedar.ffi`)

Both have `caps: []` and pass every byte slice as `(ptr, len)` followed by caller-owned `(out_ptr, out_cap) -> i32`:
- **`rc >= 0`**: success (`rc` UTF-8 bytes written to `out[0..rc]`; in `cdylib`, check `blood_last_trap_code() == 0` when `rc == 0`).
- **`rc == -1`**: output buffer too small (grow `out_cap` and retry).
- **`rc < -1`**: error/validation failure (`-rc` UTF-8 diagnostic bytes written to `out[0..-rc]`).

Exports:
- **`apps/cedar-wasm`** (`0` host imports; also exports `memory`, `blood_alloc(len, 16)`, `blood_free(ptr, len)`): `cedar_fmt(src, out)`, `cedar_check(pol, schema, out)`, `cedar_ast(src, out)`, `cedar_eval(pol, ent, req, out)`, `cedar_eval_strict(pol, schema, ent, req, out)`.
- **`pkg/cedar-ffi`** (`--emit cdylib --emit-header cedar_ffi.h`; plus `blood_last_trap_code`, `blood_last_trap_msg`, `blood_thread_enter`, `blood_thread_leave`): `cedar_ffi_version(out)`, `cedar_ffi_fmt(src, out)`, `cedar_ffi_check(pol, schema, out)`, `cedar_ffi_eval_explain(pol, ent, req, out)`, `cedar_ffi_eval_json(pol, ent, req, out)`, `cedar_ffi_eval_strict_json(pol, schema, ent, req, out)`. Pass `(NULL, 0)` for `schema` to lint without a schema.

## Cedar Pitfalls & Gotchas

- **Default-deny & forbid-overrides-permit:** Empty policy sets and policies that error always produce `Deny`. Any satisfied `forbid` overrides all satisfied `permit`s.
- **Non-associative relations (`InvalidRelationChain`):** Cedar forbids chained comparisons (`a < b < c`, `a == b == c`). Write `(a < b) && (b < c)`.
- **`like` escapes vs normal strings:** `\*` is ONLY valid inside `like "..."` patterns; in normal string literals it fails with `InvalidEscape`. `\xHH` must be ASCII (`0x00..=0x7F`); `\u{...}` rejects UTF-16 surrogates (`0xD800..=0xDFFF`).
- **`i64` overflow isolation:** Arithmetic (`+`, `-`, `*`, `-i64.MIN`) raises `IntegerOverflow`, which marks only that policy `Errored` (not satisfied) without aborting sibling policies.
- **`has` on missing entity returns `false`:** `e has attr` returns `false` when `e` is not in `EntityStore` (does NOT raise `EntityNotFound`), whereas `e.attr` raises `EntityNotFound`.
- **Hierarchy `in` is reflexive & cycle-safe:** `x in x` is always `true` even if `x` is absent from `EntityStore`; cyclic `parents` graphs terminate safely.
- **Error-sound partial evaluation:** `false && <unknown>` short-circuits to `false`, but `<unknown> && false` remains residual so potential runtime errors in `<unknown>` are never silently erased.
- **Template slots:** Unbound `?principal` / `?resource` emit `UnboundTemplateSlot` in `check` and `UnboundSlot` at runtime.
- **Lint codes (`LintCode`):** `UnknownEntityType`, `UnknownAction`, `IncompatiblePrincipal`, `IncompatibleResource`, `EmptyActionSet`, `AlwaysFalseCondition`, `AlwaysTrueUnless`, `DuplicatePolicyId`, `UnboundTemplateSlot`.
