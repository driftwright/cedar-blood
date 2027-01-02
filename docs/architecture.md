# `cedar-blood` Architecture

`cedar-blood` is a pure-Blood implementation of the [Cedar](https://www.cedarpolicy.com/) 4.x policy and authorization language. Its design leverages Blood's static capability system (`caps`), ownership model, and freestanding compilation targets to keep the entire authorization engine auditable, deterministic, and embeddable across native binaries, WebAssembly, C-ABI shared libraries, and MCP servers.

---

## 1. Capability Isolation Model

Every package in the `cedar-blood` workspace declares the exact set of OS capabilities it is permitted to request in its `package.blood` manifest. Capabilities are enforced statically by the Blood compiler across the dependency graph: a package with `caps: []` cannot import or transitively invoke any filesystem, network, clock, process, or environment effect.

| Package | Path | Capabilities (`caps`) | Role & Trust Boundary |
| --- | --- | --- | --- |
| `cedar` | `pkg/cedar` | `[]` | Pure-Blood language core: parser, formatter, evaluator, extensions, JSON loader, `.cedarschema` validator, partial evaluator, and finite-domain analyzer. Zero FFI, zero `unsafe`, zero external dependencies. |
| `cedar.wasm` | `apps/cedar-wasm` | `[]` | Freestanding `wasm32-unknown-unknown` `cdylib` (`--export-memory`) with zero host imports. Powers the static browser playground (`web/index.html`) and Node.js embeds. |
| `cedar.ffi` | `pkg/cedar-ffi` | `[]` | Native C-ABI shared library (`cdylib` + auto-generated C11 header `cedar_ffi.h`). Pure in-memory evaluation, checking, and formatting for C/C++, Rust, Go, and Python hosts. |
| `cedar.mcp` | `apps/cedar-mcp` | `[.Stdio]` | Model Context Protocol (MCP) JSON-RPC server over stdin/stdout. Cannot touch the filesystem, network, or environment variables. |
| `cedar.cli` | `apps/cedar-cli` | `[.Fs, .Env, .Stdio]` | Standalone CLI (`check`, `eval`, `diff`, `fmt`, `ast`, `schema`). Reads policy/schema/JSON files and CLI arguments, delegating all authorization logic to `cedar`. |

```mermaid
flowchart TD
    subgraph Core["Zero-Capability Core (caps: [])"]
        cedar["pkg/cedar — cedar\ncaps: []\nNo Fs · No Net · No Clock · No Env · No FFI"]
    end

    subgraph PureEmbeds["Zero-Capability Embeds (caps: [])"]
        wasm["apps/cedar-wasm — cedar.wasm\ncaps: [] · wasm32-unknown-unknown\n0 host imports"]
        ffi["pkg/cedar-ffi — cedar.ffi\ncaps: [] · native cdylib + cedar_ffi.h"]
    end

    subgraph HostAdapters["Least-Privilege Host Adapters"]
        mcp["apps/cedar-mcp — cedar.mcp\ncaps: [.Stdio]\nStdio JSON-RPC MCP server"]
        cli["apps/cedar-cli — cedar.cli\ncaps: [.Fs, .Env, .Stdio]\nNative CLI (check / eval / diff / fmt / ast / schema)"]
    end

    wasm -->|"Dep { name: cedar, caps: [] }"| cedar
    ffi -->|"Dep { name: cedar, caps: [] }"| cedar
    mcp -->|"Dep { name: cedar, caps: [] }"| cedar
    cli -->|"Dep { name: cedar, caps: [] }"| cedar
```

Because `cedar`, `cedar.wasm`, and `cedar.ffi` declare `caps: []`, untrusted policy sets, schemas, entity graphs, and request payloads can be parsed, validated, analyzed, and evaluated without any ambient authority.

---

## 2. Module Map

The core library (`pkg/cedar`) is organized as a layered pipeline from syntax through runtime evaluation, static validation, partial evaluation, and formal finite-domain verification, topped by four delivery targets.

```mermaid
flowchart LR
    subgraph Syntax["Syntax, AST & Formatter"]
        lex["token · error · lexer"] --> parse["parser"]
        parse --> ast["ast · template"]
        ast --> fmt["format"]
    end

    subgraph Runtime["Runtime Evaluator & JSON"]
        rt["value · entity · ipaddr · decimal · datetime"] --> eval["eval"]
        json["json · schema_json"] --> eval
        ast --> eval
    end

    subgraph Validation["Schema & Linter"]
        schema["schema"] --> lint["lint"]
        ast --> lint
    end

    subgraph Analysis["Partial Eval & Analyzer"]
        ast --> partial["partial"]
        eval --> partial
        eval --> analyze["analyze"]
    end

    subgraph Targets["Delivery Targets"]
        wasm["cedar-wasm (WASM + web/)"]
        ffi["cedar-ffi (C ABI)"]
        mcp["cedar-mcp (MCP Stdio)"]
        cli["cedar-cli (CLI)"]
    end

    fmt --> Targets
    eval --> Targets
    lint --> Targets
    partial --> Targets
    analyze --> Targets
```

### Layer Breakdown

| Layer | Modules / Apps | Responsibilities |
| --- | --- | --- |
| **Syntax, AST & Formatter** | `token.blood`, `error.blood`, `lexer.blood`, `parser.blood`, `ast.blood`, `format.blood`, `template.blood` | Full Cedar 4.x lexing and recursive-descent parsing with byte spans and `line_col` diagnostics; annotations (`@id`, `@advice`, etc.), `permit`/`forbid`, `==`/`in`/`is`/`is ... in` scopes, template slots (`?principal`, `?resource`) & linking, `when`/`unless` clauses, `has`/`like`/`is`, sets, records, and canonical formatting. |
| **Evaluator, Extensions & JSON** | `value.blood`, `entity.blood`, `ipaddr.blood`, `decimal.blood`, `datetime.blood`, `eval.blood`, `json.blood`, `schema_json.blood` | Runtime `Value` representation, cycle-safe `EntityStore` (`is_in`, entity `tags`, `hasTag`/`getTag`, schema action hierarchies), pure-Blood `ipaddr`, `decimal`, `datetime`, and `duration` extensions, polynomial-time `like` wildcard matching, overflow-checked `i64` arithmetic, schema-less & schema-guided Cedar JSON loaders, and explainable `PolicyTrace` + JSON response formatting. |
| **Schema Parser & Static Validator** | `schema.blood`, `schema_json_format.blood`, `validate.blood`, `lint.blood` | Human-readable `.cedarschema` and Cedar 4.x JSON Schema Format (`.cedarschema.json`) parsers (auto-detected by `parse_schema`), strict pre-evaluation entity/request validator (`validate_entities`, `validate_request`, `validate_eval_json`), and static linter/validator emitting structured `LintFinding` diagnostics (`UnknownEntityType`, `UnknownAction`, `IncompatiblePrincipal`, `IncompatibleResource`, `EmptyActionSet`, `AlwaysFalseCondition`, `AlwaysTrueUnless`, `DuplicatePolicyId`, `UnboundTemplateSlot`). |
| **Partial Evaluation & Policy Analyzer** | `partial.blood`, `analyze.blood` | Error-sound partial evaluation (`PartialRequest`, `PartialValue`, `partial_eval_expr`, `partial_authorize`, `value_to_expr`) emitting simplified residual Cedar policies; exhaustive finite-domain analyzer (`AnalysisDomain`, `RequestFilter`, `verify_never_allow`, `verify_must_allow`, `find_shadowed_permits`, `diff_policy_sets`, `PolicyDiffReport`). |
| **Freestanding WASM & Playground** | `apps/cedar-wasm`, `web/index.html` | Zero-import `wasm32-unknown-unknown` cdylib exporting `cedar_fmt`, `cedar_check`, `cedar_ast`, `cedar_eval`, and `cedar_eval_strict`, backing the zero-dependency interactive browser playground deployed to GitHub Pages. |
| **CLI, MCP & C-ABI Targets** | `apps/cedar-cli`, `pkg/cedar-ffi`, `apps/cedar-mcp` | Agent-first native CLI (`check`, `eval`, `diff`, `partial`, `verify`, `fmt`, `ast`, `schema`), C-ABI shared library (`cedar_ffi_*`) with generated C11 header (`cedar_ffi.h`), and stdio JSON-RPC 2.0 MCP server exposing Cedar tooling to AI agents. |

---

## 3. Cedar Evaluation Semantics

`pkg/cedar/eval.blood` implements Cedar's authorization model directly:

1. **Default-Deny:** Every `authorize(policy_set, store, request)` call defaults to `Decision.Deny`. A request is allowed if and only if **at least one** `permit` policy evaluates to `PolicyOutcome.Satisfied` and **no** `forbid` policy evaluates to `PolicyOutcome.Satisfied`.
2. **Forbid-Overrides-Permit:** If one or more `forbid` policies are satisfied, the final decision is `Decision.Deny` regardless of how many `permit` policies are satisfied.
   - On `Decision.Deny`, `AuthResponse.determining_policies` contains the indices of all satisfied `forbid` policies (or is empty if no `permit` was satisfied).
   - On `Decision.Allow`, `AuthResponse.determining_policies` contains the indices of all satisfied `permit` policies.
3. **Policy-Level Error Isolation:** Runtime expression failures produce a typed `EvalError` (`TypeError`, `IntegerOverflow`, `AttrNotFound`, `EntityNotFound`, `UnboundSlot`, `UnknownExtension`, `ExtensionError`, `ArityMismatch`).
   - An error inside one policy sets that policy's `PolicyTrace.outcome` to `PolicyOutcome.Errored`, records the error in both `PolicyTrace.error` and `AuthResponse.errors`, and treats that policy as **not satisfied**.
   - Errors never abort evaluation of sibling policies in the same `PolicySet`.
4. **Hierarchy & Arithmetic Safety:**
   - `EntityStore.is_in(child, ancestor)` is reflexive (`child == ancestor` is always `true`) and transitive over `parents`, using an explicit visited set so cyclic entity graphs always terminate cleanly.
   - `i64` addition, subtraction, multiplication, and unary negation (`-i64.MIN`) are overflow-checked and surface `EvalErrorKind.IntegerOverflow` rather than wrapping or trapping.
   - `like` wildcard matching runs in polynomial time without catastrophic backtracking.
5. **Error-Sound Partial Evaluation (`partial.blood`):**
   - A `PartialRequest` marks any subset of `principal`, `action`, `resource`, and `context` as unknown (`.None`).
   - `partial_eval_expr` folds subexpressions whose operands are known into `PartialValue.Known(Value)` and preserves unevaluable fragments as `PartialValue.Residual(Expr)`.
   - **Error soundness:** Reductions never discard a subexpression that could raise an `EvalError` at concrete evaluation time (for example, `false && <unknown>` respects Cedar's left-to-right short-circuiting, whereas `<unknown> && false` does not silently erase a potential runtime error in `<unknown>`).
   - `partial_authorize` returns:
     - `PartialDecision.Deny` if a `forbid` is already definitely satisfied, or if no `permit` is satisfied or residual;
     - `PartialDecision.Allow` if at least one `permit` is definitely satisfied and no `forbid` is satisfied or residual;
     - `PartialDecision.Residual` otherwise, together with simplified `residual_policies` that can be formatted with `format_policy_set`, reparsed, and evaluated against any concrete completion of the request to yield the exact same decision as full `authorize`.

---

## 4. WASM & C-ABI Calling Conventions

Both `apps/cedar-wasm` (`wasm32-unknown-unknown`) and `pkg/cedar-ffi` (native `cdylib`) expose a flat, allocation-safe byte-slice ABI with zero hidden state.

### Memory Ownership (`blood_alloc` / `blood_free` & Caller Buffers)

Blood compiles `[u8]` slice parameters at the WASM/C-ABI boundary as `(ptr, len)` pairs. The caller owns buffer lifetimes across every invocation:

1. **Allocate inputs:**
   - **WASM (`cedar.wasm`):** Call `blood_alloc(byte_len, 16)` for each non-empty UTF-8 input and copy bytes into guest linear memory (empty inputs pass `(0, 0)`).
   - **Native C ABI (`cedar.ffi`):** Pass caller-owned pointers and byte lengths directly (empty inputs pass `(NULL, 0)`), or allocate via `blood_alloc` if desired.
2. **Allocate output buffer:** Provide a mutable output slice `(out_ptr, out_cap)` (e.g. starting at `128 KiB`, allocated via `blood_alloc(out_cap, 16)` in WASM or stack/heap buffer in C).
3. **Invoke export:** Pass each input `(ptr, len)` followed by `(out_ptr, out_cap)`:
   - **WASM (`cedar.wasm`):**
     - `cedar_fmt(src_ptr, src_len, out_ptr, out_cap) -> i32`
     - `cedar_check(pol_ptr, pol_len, schema_ptr, schema_len, out_ptr, out_cap) -> i32`
     - `cedar_ast(src_ptr, src_len, out_ptr, out_cap) -> i32`
     - `cedar_eval(pol_ptr, pol_len, ent_ptr, ent_len, req_ptr, req_len, out_ptr, out_cap) -> i32`
     - `cedar_eval_strict(pol_ptr, pol_len, schema_ptr, schema_len, ent_ptr, ent_len, req_ptr, req_len, out_ptr, out_cap) -> i32`
   - **C ABI (`cedar.ffi`):**
     - `cedar_ffi_version(out_ptr, out_cap) -> i32`
     - `cedar_ffi_fmt(src_ptr, src_len, out_ptr, out_cap) -> i32`
     - `cedar_ffi_check(pol_ptr, pol_len, schema_ptr, schema_len, out_ptr, out_cap) -> i32`
     - `cedar_ffi_eval_explain(pol_ptr, pol_len, ent_ptr, ent_len, req_ptr, req_len, out_ptr, out_cap) -> i32`
     - `cedar_ffi_eval_json(pol_ptr, pol_len, ent_ptr, ent_len, req_ptr, req_len, out_ptr, out_cap) -> i32`
     - `cedar_ffi_eval_strict_json(pol_ptr, pol_len, schema_ptr, schema_len, ent_ptr, ent_len, req_ptr, req_len, out_ptr, out_cap) -> i32`
4. **Decode result & free buffers:** Copy output bytes out of linear/native memory before freeing; in WASM, release the output buffer and every non-zero input buffer with `blood_free(ptr, size)` inside a `finally` block.

### Return-Code (`i32`) Contract

| Return Value (`rc`) | Meaning | Caller Action |
| --- | --- | --- |
| `rc >= 0` | Success | Read `rc` UTF-8 bytes from `out[0..rc]`. |
| `rc == -1` | Output buffer too small (or empty error) | Free `out`, double `out_cap` (up to caller limit, e.g. 8 MiB), and retry. |
| `rc < -1` | Structured error / validation failure | Read `-rc` UTF-8 diagnostic bytes from `out[0..-rc]`. |

### Target-Specific Notes

- **WebAssembly (`cedar.wasm`):**
  - Built with `blood build cedar.wasm --target wasm32-unknown-unknown --emit cdylib -o web/cedar.wasm` (`ld_flags: ["--export-memory"]`).
  - Exports `memory`, `blood_alloc`, `blood_free`, and `cedar_*` with **zero** host imports (`WebAssembly.Module.imports(mod).length === 0`).
  - If `__wasm_call_ctors` is exported, invoke it once after instantiation.
- **Native C ABI (`cedar.ffi`):**
  - Built with `blood build cedar.ffi --emit cdylib --emit-header target/cedar_ffi.h -o target/libcedar_ffi.so`.
  - Emits a self-contained C header (`target/cedar_ffi.h`) matching the exported symbol signatures for direct linking from C/C++, Rust, Go, or Python `ctypes`/`cffi`.

---

## 5. Testing & Verification Strategy

`cedar-blood` combines specification-backed corpus testing, shrinking property tests, formal soundness proofs over random inputs, and end-to-end target smoke tests — all run via `blood test --engine vm` and CI.

| Layer | Test Suite(s) | What Is Verified |
| --- | --- | --- |
| **Official Cedar Corpus** | `pkg/cedar/corpus_tests.blood` | 19 verbatim policy sets from `cedar-policy/cedar-integration-tests` and `cedar-policy/cedar-examples` (Apache-2.0): span-stripped AST equivalence across `parse -> format -> parse`, canonical formatter idempotency, plus negative syntax tests asserting exact `ErrorKind`. |
| **Shrinking `std.Tape` Property & Fuzz Tests** | `pkg/cedar/prop_tests.blood` | Structured AST generators (`Expr`, `Policy`, `PolicySet`) verify `parse(format(x)) == x` and formatter idempotency; ASCII, UTF-8, and Cedar token-soup fuzzers guarantee the lexer, parser, string decoder, and `like`-pattern decoder never trap on arbitrary input. |
| **Partial-Evaluation Soundness** | `pkg/cedar/partial_tests.blood` | Shrinking `std.Tape` property tests generate random entity stores, policy sets, concrete requests, and random masks over `{principal, action, resource, context}` and assert that `partial_eval_expr` matches `eval_expr` (both values and errors) and `partial_authorize` (including formatted & reparsed `residual_policies`) produces the exact same `Decision` as concrete `authorize`. |
| **Monotonicity & Analyzer Laws** | `pkg/cedar/analyze_tests.blood` | Exhaustive finite-domain tests plus shrinking `std.Tape` property tests verifying: (1) adding any `forbid` policy never produces `newly_allowed` (`is_no_more_permissive()`), (2) adding any `permit` policy never produces `newly_denied`, (3) `diff_policy_sets` symmetry, reflexivity, and consistency with `verify_never_allow` against an empty policy set, and `find_shadowed_permits`. |
| **Unit & Subsystem Suites** | `lexer_tests.blood`, `parser_tests.blood`, `eval_tests.blood`, `ext_tests.blood`, `json_tests.blood`, `schema_tests.blood` | Edge cases for Unicode escapes, integer overflow boundaries (`i64.MIN`/`i64.MAX`), cyclic entity hierarchies, IPv4/IPv6 CIDR matching, 4-decimal arithmetic, Cedar JSON `__entity`/`__extn` decoding, `.cedarschema` parsing, and all 9 static `LintCode` diagnostics. |
| **CI End-to-End Gates** | `.github/workflows/ci.yml` | On every push to `main` and pull request: `blood check`, `blood lint`, `blood test --engine vm`, CLI smoke tests (`check --schema`, `eval --explain`, `diff` on `examples/photoflash.*`), freestanding `cedar.wasm` build + size report + Node.js zero-import smoke test (`cedar_fmt`, `cedar_check`, `cedar_eval`), and native builds of `cedar.mcp` and `cedar.ffi` (shared library + C header). |
