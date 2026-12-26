# cedar-blood

A pure-Blood implementation of the [Cedar](https://www.cedarpolicy.com/) policy and authorization language.

- **Zero-capability core (`caps: []`):** `pkg/cedar` cannot touch the filesystem, network, clock, or environment at the type-system level. No FFI, no `unsafe`, zero external dependencies.
- **Full Cedar 4.x policy syntax & canonical formatter:** annotations (`@id("...")`), `permit`/`forbid`, entity hierarchies (`==`, `in`, `is`, `is ... in`), template slots (`?principal`, `?resource`), `when`/`unless` guards, `has`/`like`/`is`, sets, records, and round-trip property tests verified against 19 official `cedar-policy` integration & example policy sets.
- **Complete runtime evaluator + explainable traces:** default-deny / forbid-overrides-permit semantics, cycle-safe entity hierarchy store, polynomial-time `like` wildcard matching, overflow-checked `i64` arithmetic, pure-Blood `ip(...)` (IPv4/IPv6/CIDR) & `decimal(...)` (4-decimal fixed-point) extensions, official Cedar JSON entity/request loader, and per-policy `PolicyTrace` diagnostics.
- **Cedar `.cedarschema` parser & static validator/linter:** catches unknown entity types, unknown actions, `appliesTo` mismatches, dead `action in []` / constant conditions, duplicate `@id`s, and unbound template slots.
- **Partial evaluation & formal finite-domain policy analyzer:** evaluate with unknown request fields to emit simplified residual Cedar policies (property-tested for soundness), prove `never_allow`/`must_allow` invariants with counterexamples, detect shadowed permits, and diff two policy sets for privilege escalations.
- **Tiny freestanding WebAssembly (`wasm32-unknown-unknown`):** zero host imports, **143.8 KiB gzipped** (464.6 KiB raw) with the full parser, formatter, schema validator, JSON loader, and runtime evaluator — powering a zero-dependency interactive browser playground (`web/index.html`).

## Workspace layout

- `pkg/cedar` — Pure-Blood library (`caps: []`): lexer, parser, AST, formatter, `IpAddr` & `Decimal` extensions, runtime `Value`/`EntityStore`/evaluator/traces, JSON I/O, `.cedarschema` parser & linter, partial evaluator, and finite-domain policy analyzer.
- `apps/cedar-cli` — Standalone native CLI (`check`, `eval`, `diff`, `fmt`, `ast`, `schema`).
- `apps/cedar-wasm` — Freestanding WASM library (`cedar_fmt`, `cedar_check`, `cedar_ast`, `cedar_eval`).
- `web/` — Zero-dependency interactive Cedar WASM playground (`index.html`).
- `examples/` — PhotoFlash example policy set, schema, entities JSON, and request JSON.

## Quick start

```sh
# Check, lint, and run all tests (unit + shrinking std.Tape property tests + official corpus)
blood check
blood lint
blood test --engine vm

# Build and run the CLI
blood build cedar.cli.main -o target/cedar-cli
./target/cedar-cli check examples/photoflash.cedar --schema examples/photoflash.cedarschema
./target/cedar-cli eval examples/photoflash.cedar --entities examples/photoflash.entities.json --request examples/photoflash.request.json --explain
./target/cedar-cli fmt examples/photoflash.cedar

# Build the freestanding WebAssembly module and launch the browser playground
blood build cedar.wasm --target wasm32-unknown-unknown --emit cdylib -o web/cedar.wasm
python -m http.server 8080 --directory web
```

## Roadmap

- [x] **M1 — Syntax, AST & Formatter (`caps: []`):** Full Cedar lexer, recursive-descent parser with spans & diagnostics, canonical formatter, unit + shrinking `std.Tape` property tests, and official Cedar corpus round-trip tests.
- [x] **M2 — Evaluator, Extensions, JSON & Explainable Traces (`caps: []`):** Full Cedar evaluation engine, cycle-safe `EntityStore`, pure-Blood `ipaddr` & `decimal` extensions, official Cedar JSON entity/request loader, and `PolicyTrace` / `--explain` diagnostics.
- [x] **M3 — Schema Parser & Static Validator/Linter (`caps: []`):** Human-readable `.cedarschema` parser, schema-aware policy validator, static lints, and CLI integration (`check --schema`, `schema`).
- [x] **M4 — Partial Evaluation & Formal Policy Analyzer (`caps: []`):** Error-sound partial evaluator (emitting simplified residual Cedar policies), exhaustive finite-domain invariant prover (`verify_never_allow`, `verify_must_allow`), shadowed-permit detector, and `cedar-cli diff` regression checker.
- [x] **M5 — Tiny WebAssembly & Interactive Playground:** Freestanding `wasm32-unknown-unknown` cdylib (`cedar_fmt`, `cedar_check`, `cedar_ast`, `cedar_eval`) + zero-dependency browser playground (`web/index.html`).
- [ ] **M6 — Runtime Ecosystem:** `bsqlite` decision-audit log + TUI inspector, local HTTP/MCP server, and C ABI (`--emit cdylib --emit-header`).

## License

MIT
