# cedar-blood

A pure-Blood implementation of the [Cedar](https://www.cedarpolicy.com/) policy and authorization language.

- **Zero-capability core (`caps: []`):** `pkg/cedar` cannot touch the filesystem, network, clock, or environment at the type-system level. No FFI, no `unsafe`, zero external dependencies.
- **Full Cedar 4.x policy syntax & canonical formatter:** annotations (`@id("...")`), `permit`/`forbid`, entity hierarchies (`==`, `in`, `is`, `is ... in`), template slots (`?principal`, `?resource`), `when`/`unless` guards, `has`/`like`/`is`, sets, records, and round-trip property tests verified against 19 official `cedar-policy` integration & example policy sets.
- **Complete runtime evaluator + explainable traces:** default-deny / forbid-overrides-permit semantics, cycle-safe entity hierarchy store, polynomial-time `like` wildcard matching, overflow-checked `i64` arithmetic, pure-Blood `ip(...)` (IPv4/IPv6/CIDR) & `decimal(...)` (4-decimal fixed-point) extensions, and per-policy `PolicyTrace` diagnostics.
- **Cedar `.cedarschema` parser & static validator/linter:** catches unknown entity types, unknown actions, `appliesTo` mismatches, dead `action in []` / constant conditions, duplicate `@id`s, and unbound template slots.

## Workspace layout

- `pkg/cedar` — Pure-Blood library (`caps: []`): lexer, parser, AST, formatter, `IpAddr` & `Decimal` extensions, runtime `Value`/`EntityStore`/evaluator/traces, `.cedarschema` parser, and static validator/linter.
- `apps/cedar-cli` — CLI (`check [--schema ...]`, `fmt`, `ast`, `schema`) built on `pkg/cedar`.
- `examples/` — PhotoFlash example policy set and schema (`photoflash.cedar`, `photoflash.cedarschema`).

## Quick start

```sh
blood test --engine vm
blood check
blood lint
blood run cedar.cli.main -- check examples/photoflash.cedar --schema examples/photoflash.cedarschema
blood run cedar.cli.main -- fmt examples/photoflash.cedar
```

## Roadmap

- [x] **M1 — Syntax, AST & Formatter (`caps: []`):** Full Cedar lexer, recursive-descent parser with spans & diagnostics, canonical formatter, unit + shrinking `std.Tape` property tests, and official Cedar corpus round-trip tests.
- [x] **M2 — Evaluator, Extensions & Explainable Traces (`caps: []`):** Full Cedar evaluation engine, cycle-safe `EntityStore`, pure-Blood `ipaddr` & `decimal` extensions, and per-policy `PolicyTrace` diagnostics.
- [x] **M3 — Schema Parser & Static Validator/Linter (`caps: []`):** Human-readable `.cedarschema` parser, schema-aware policy validator, static lints, and CLI integration (`check --schema`, `schema`).
- [ ] **M4 — Formal Policy Analyzer (`pkg/verify`) & Partial Eval:** Finite-state security invariant proofs, policy-diff regression checks, and partial evaluation.
- [ ] **M5 — Tiny WebAssembly & Interactive Playground:** `wasm32` build + browser playground with size/speed benchmarks against Rust `cedar-policy`.
- [ ] **M6 — Runtime Ecosystem:** `bsqlite` decision-audit log + TUI inspector, local HTTP/MCP server, and C ABI (`--emit cdylib`).

## License

MIT
