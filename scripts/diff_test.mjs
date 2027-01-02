#!/usr/bin/env node
// Official @cedar-policy/cedar-wasm differential test harness for cedar-blood.
//
// Zero repo-committed dependencies: resolves `@cedar-policy/cedar-wasm` via
// `--cedar-wasm-pkg <dir>`, `NODE_PATH`, or local `node_modules`.
//
// Usage:
//   NODE_PATH=/tmp/cedar-diff-deps/node_modules node scripts/diff_test.mjs \
//     --cli ./target/cedar-cli --wasm ./web/cedar.wasm

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

function printUsage() {
  console.log(`Usage: node scripts/diff_test.mjs [options]

Options:
  --cli <path>             Path to cedar-cli binary to test
  --wasm <path>            Path to cedar-blood cedar.wasm module to test
  --cedar-wasm-pkg <path>  Path to @cedar-policy/cedar-wasm package (or node_modules dir)
  --verbose, -v            Print every individual test case result
  --help, -h               Show this help message

At least one of --cli or --wasm must be provided.
Official @cedar-policy/cedar-wasm is resolved from --cedar-wasm-pkg, NODE_PATH, or cwd node_modules.`);
}

function parseArgs(argv) {
  const opts = {
    cli: null,
    wasm: null,
    cedarWasmPkg: null,
    verbose: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    } else if (arg === "--verbose" || arg === "-v") {
      opts.verbose = true;
    } else if (arg === "--cli") {
      opts.cli = argv[++i];
    } else if (arg.startsWith("--cli=")) {
      opts.cli = arg.slice("--cli=".length);
    } else if (arg === "--wasm") {
      opts.wasm = argv[++i];
    } else if (arg.startsWith("--wasm=")) {
      opts.wasm = arg.slice("--wasm=".length);
    } else if (arg === "--cedar-wasm-pkg") {
      opts.cedarWasmPkg = argv[++i];
    } else if (arg.startsWith("--cedar-wasm-pkg=")) {
      opts.cedarWasmPkg = arg.slice("--cedar-wasm-pkg=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.cli && !opts.wasm) {
    throw new Error("Must specify at least one of --cli <path> or --wasm <path>.");
  }
  return opts;
}

function loadOfficialCedarWasm(explicitPkgPath) {
  const req = createRequire(import.meta.url);
  const candidates = [];

  if (explicitPkgPath) {
    const abs = path.resolve(explicitPkgPath);
    candidates.push(
      path.join(abs, "nodejs", "cedar_wasm.js"),
      path.join(abs, "@cedar-policy", "cedar-wasm", "nodejs", "cedar_wasm.js"),
      path.join(abs, "cedar_wasm.js"),
      abs,
    );
  }

  if (process.env.NODE_PATH) {
    for (const dir of process.env.NODE_PATH.split(path.delimiter).filter(Boolean)) {
      const abs = path.resolve(dir);
      candidates.push(
        path.join(abs, "@cedar-policy", "cedar-wasm", "nodejs", "cedar_wasm.js"),
        path.join(abs, "nodejs", "cedar_wasm.js"),
      );
    }
  }

  candidates.push(
    path.join(process.cwd(), "node_modules", "@cedar-policy", "cedar-wasm", "nodejs", "cedar_wasm.js"),
    path.join(REPO_ROOT, "node_modules", "@cedar-policy", "cedar-wasm", "nodejs", "cedar_wasm.js"),
  );

  for (const cand of candidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      return req(cand);
    }
  }

  for (const base of [path.join(process.cwd(), "_resolve.js"), import.meta.url]) {
    try {
      return createRequire(base)("@cedar-policy/cedar-wasm/nodejs");
    } catch {
      // keep searching
    }
  }

  throw new Error(
    "Could not resolve `@cedar-policy/cedar-wasm`. Install it in a temp dir and pass " +
      "`--cedar-wasm-pkg <path>` or set `NODE_PATH=<temp>/node_modules`.",
  );
}

// ============================================================================
// cedar-blood WASM runner
// ============================================================================

async function loadBloodWasm(wasmPath) {
  const absPath = path.resolve(wasmPath);
  const wasmBytes = fs.readFileSync(absPath);
  const mod = await WebAssembly.compile(wasmBytes);
  const modImports = WebAssembly.Module.imports(mod);
  if (modImports.length !== 0) {
    throw new Error(`Expected 0 host imports in ${wasmPath}, got ${modImports.length}`);
  }
  const inst = await WebAssembly.instantiate(mod, {});
  const e = inst.exports;
  if (typeof e.__wasm_call_ctors === "function") {
    e.__wasm_call_ctors();
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");

  function callWasm(fnName, inputs) {
    if (typeof e[fnName] !== "function") {
      throw new Error(`Missing WASM export: ${fnName}`);
    }
    const encoded = inputs.map((s) => encoder.encode(s));
    const ptrs = [];
    let outCap = 128 * 1024;
    const maxCap = 8 * 1024 * 1024;
    try {
      for (const bytes of encoded) {
        if (bytes.length === 0) {
          ptrs.push({ ptr: 0, len: 0 });
        } else {
          const ptr = e.blood_alloc(bytes.length, 16) >>> 0;
          if (ptr === 0) throw new Error("blood_alloc failed for input");
          new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes);
          ptrs.push({ ptr, len: bytes.length });
        }
      }
      while (outCap <= maxCap) {
        const outPtr = e.blood_alloc(outCap, 16) >>> 0;
        if (outPtr === 0) throw new Error("blood_alloc failed for output");
        try {
          const args = [];
          for (const p of ptrs) args.push(p.ptr, p.len);
          args.push(outPtr, outCap);
          const rc = e[fnName](...args) | 0;
          if (rc === -1) {
            outCap *= 2;
            continue;
          }
          const ok = rc >= 0;
          const len = ok ? rc : -rc;
          const text = decoder.decode(new Uint8Array(e.memory.buffer, outPtr, len));
          return { ok, rc, text };
        } finally {
          e.blood_free(outPtr, outCap);
        }
      }
      throw new Error(`${fnName} exceeded 8 MiB output buffer`);
    } finally {
      for (const p of ptrs) {
        if (p.ptr !== 0) e.blood_free(p.ptr, p.len);
      }
    }
  }

  return {
    evalCase(tc) {
      const entJson = JSON.stringify(tc.entities);
      const reqJson = JSON.stringify(tc.request);
      const res = tc.strict
        ? callWasm("cedar_eval_strict", [tc.policies, tc.schemaText, entJson, reqJson])
        : callWasm("cedar_eval", [tc.policies, entJson, reqJson]);

      if (res.ok) {
        if (/Decision:\s*ALLOW\b/.test(res.text)) {
          return { kind: "allow", detail: "ALLOW" };
        }
        if (/Decision:\s*DENY\b/.test(res.text)) {
          return { kind: "deny", detail: "DENY" };
        }
        throw new Error(`Unexpected cedar.wasm ok output: ${res.text}`);
      }

      let errorKind = "Error";
      let detail = res.text.trim();
      try {
        const parsed = JSON.parse(res.text);
        if (parsed && parsed.error && parsed.error.kind) {
          errorKind = parsed.error.kind;
          const codes = Array.isArray(parsed.error.findings)
            ? parsed.error.findings.map((f) => f.code).join(",")
            : "";
          detail = codes ? `${errorKind}[${codes}]: ${parsed.error.message}` : parsed.error.message;
        }
      } catch {
        if (detail.startsWith("input JSON error:")) {
          errorKind = "JsonError";
        } else if (detail.startsWith("policy ") || detail.startsWith("schema ")) {
          errorKind = "ParseError";
        }
      }
      return { kind: "error", errorKind, detail };
    },
  };
}

// ============================================================================
// cedar-blood CLI runner
// ============================================================================

function createCliRunner(cliPath, tmpDir) {
  const absCli = path.resolve(cliPath);
  if (!fs.existsSync(absCli)) {
    throw new Error(`CLI binary not found: ${absCli}`);
  }
  let seq = 0;

  return {
    evalCase(tc) {
      const id = ++seq;
      const polFile = path.join(tmpDir, `case_${id}.cedar`);
      const entFile = path.join(tmpDir, `case_${id}.entities.json`);
      const reqFile = path.join(tmpDir, `case_${id}.request.json`);
      fs.writeFileSync(polFile, tc.policies, "utf8");
      fs.writeFileSync(entFile, JSON.stringify(tc.entities, null, 2), "utf8");
      fs.writeFileSync(reqFile, JSON.stringify(tc.request, null, 2), "utf8");

      const args = [
        "eval",
        polFile,
        "--entities",
        entFile,
        "--request",
        reqFile,
        "--json",
      ];
      if (tc.strict) {
        const ext = tc.schemaFormat === "json" ? ".cedarschema.json" : ".cedarschema";
        const schFile = path.join(tmpDir, `case_${id}${ext}`);
        fs.writeFileSync(schFile, tc.schemaText, "utf8");
        args.push("--schema", schFile, "--strict");
      }

      let stdout = "";
      let stderr = "";
      let exitCode = 0;
      try {
        stdout = execFileSync(absCli, args, {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (err) {
        exitCode = typeof err.status === "number" ? err.status : 1;
        stdout = err.stdout ? String(err.stdout) : "";
        stderr = err.stderr ? String(err.stderr) : "";
      }

      let parsed;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        throw new Error(
          `cedar-cli did not emit valid JSON (exit=${exitCode}): stdout=${stdout} stderr=${stderr}`,
        );
      }

      if (parsed.decision === "Allow") {
        if (exitCode !== 0) {
          throw new Error(`cedar-cli returned Allow with unexpected exit code ${exitCode}`);
        }
        return { kind: "allow", detail: "Allow" };
      }
      if (parsed.decision === "Deny") {
        if (exitCode !== 3) {
          throw new Error(`cedar-cli returned Deny with unexpected exit code ${exitCode}`);
        }
        return { kind: "deny", detail: "Deny" };
      }
      if (parsed.error) {
        if (exitCode !== 1) {
          throw new Error(`cedar-cli returned error with unexpected exit code ${exitCode}`);
        }
        const codes = Array.isArray(parsed.error.findings)
          ? parsed.error.findings.map((f) => f.code).join(",")
          : "";
        const detail = codes
          ? `${parsed.error.kind}[${codes}]: ${parsed.error.message}`
          : `${parsed.error.kind}: ${parsed.error.message}`;
        return { kind: "error", errorKind: parsed.error.kind, detail };
      }
      throw new Error(`Unexpected cedar-cli JSON response: ${stdout}`);
    },
  };
}

// ============================================================================
// Official @cedar-policy/cedar-wasm runner
// ============================================================================

function evalOfficial(cedarWasm, tc) {
  const call = {
    principal: tc.request.principal,
    action: tc.request.action,
    resource: tc.request.resource,
    context: tc.request.context ?? {},
    policies: { staticPolicies: tc.policies },
    entities: tc.entities,
    validateRequest: Boolean(tc.strict),
  };

  if (tc.strict) {
    call.schema = tc.schemaFormat === "json" ? JSON.parse(tc.schemaText) : tc.schemaText;
  }

  const ans = cedarWasm.isAuthorized(call);
  if (ans.type === "success") {
    const decision = ans.response.decision;
    if (decision === "allow") return { kind: "allow", detail: "allow" };
    if (decision === "deny") return { kind: "deny", detail: "deny" };
    throw new Error(`Unexpected official decision: ${decision}`);
  }
  if (ans.type === "failure") {
    const msg = (ans.errors || []).map((e) => e.message).join("; ");
    return { kind: "error", errorKind: "CedarFailure", detail: msg };
  }
  throw new Error(`Unexpected official answer: ${JSON.stringify(ans)}`);
}

// ============================================================================
// Differential test corpus
// ============================================================================

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function buildCorpus(cedarWasm) {
  const pfPolicies = fs.readFileSync(path.join(REPO_ROOT, "examples", "photoflash.cedar"), "utf8");
  const pfSchema = fs.readFileSync(path.join(REPO_ROOT, "examples", "photoflash.cedarschema"), "utf8");
  const pfEntities = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "examples", "photoflash.entities.json"), "utf8"),
  );
  const pfRequest = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "examples", "photoflash.request.json"), "utf8"),
  );

  // Convert PhotoFlash schema to official Cedar 4.x JSON schema (.cedarschema.json)
  const pfSchemaJsonRes = cedarWasm.schemaToJson(pfSchema);
  if (pfSchemaJsonRes.type !== "success") {
    throw new Error(`Failed to convert photoflash schema to JSON: ${JSON.stringify(pfSchemaJsonRes)}`);
  }
  const pfSchemaJsonText = JSON.stringify(pfSchemaJsonRes.json, null, 2);

  // Regression schema (@pomazanbohdan): required String context field
  const ctxReqSchema = `
entity User;
entity Doc;
action view appliesTo {
  principal: [User],
  resource: [Doc],
  context: {
    reason: String,
    ticket?: String,
  }
};
`.trim();
  const ctxReqPolicies = `
permit (
  principal == User::"alice",
  action == Action::"view",
  resource == Doc::"readme"
);
`.trim();
  const ctxReqEntities = [
    { uid: { type: "User", id: "alice" }, attrs: {}, parents: [] },
    { uid: { type: "Doc", id: "readme" }, attrs: {}, parents: [] },
  ];

  // Enum entity schema (Cedar 4.x RFC 53)
  const enumSchema = `
entity Role enum ["admin", "viewer"];
entity Doc;
action read appliesTo {
  principal: [Role],
  resource: [Doc],
};
`.trim();
  const enumPolicies = `
permit (
  principal == Role::"admin",
  action == Action::"read",
  resource is Doc
);
`.trim();

  // Datetime & Duration schema (Cedar 4.x)
  const dtSchema = `
entity User;
entity Session;
action access appliesTo {
  principal: [User],
  resource: [Session],
  context: {
    now: datetime,
    ttl: duration,
    expires_at: datetime,
  }
};
`.trim();
  const dtPolicies = `
permit (
  principal is User,
  action == Action::"access",
  resource is Session
)
when {
  context.now.offset(context.ttl) <= context.expires_at &&
  context.now >= datetime("2026-01-01T00:00:00Z")
};
`.trim();
  const dtEntities = [
    { uid: { type: "User", id: "u1" }, attrs: {}, parents: [] },
    { uid: { type: "Session", id: "s1" }, attrs: {}, parents: [] },
  ];

  // Entity tags schema (Cedar 4.x)
  const tagsSchema = `
entity User;
entity Document tags String;
action read appliesTo {
  principal: [User],
  resource: [Document],
};
`.trim();
  const tagsPolicies = `
permit (
  principal is User,
  action == Action::"read",
  resource is Document
)
when {
  resource.hasTag("env") && resource.getTag("env") == "prod"
};
`.trim();
  const tagsEntitiesProd = [
    { uid: { type: "User", id: "alice" }, attrs: {}, parents: [] },
    {
      uid: { type: "Document", id: "d1" },
      attrs: {},
      parents: [],
      tags: { env: "prod", tier: "gold" },
    },
  ];

  // Nested records + Set<T> + common type + nested namespaces
  const nestedSchema = `
namespace Acme::Corp {
  type Clearance = {
    level: Long,
    region: String,
  };
  type Profile = {
    clearance: Clearance,
    roles: Set<String>,
  };
  entity Employee = {
    profile: Profile,
  };
  entity Vault;
  action open appliesTo {
    principal: [Employee],
    resource: [Vault],
    context: {
      audit_tags: Set<String>,
      meta: {
        request_id: String,
      },
    }
  };
}
`.trim();
  const nestedPolicies = `
permit (
  principal is Acme::Corp::Employee,
  action == Acme::Corp::Action::"open",
  resource is Acme::Corp::Vault
)
when {
  principal.profile.clearance.level >= 3 &&
  principal.profile.clearance.region == "eu-central" &&
  principal.profile.roles.contains("auditor") &&
  context.audit_tags.contains("sox")
};
`.trim();
  const nestedEntities = [
    {
      uid: { type: "Acme::Corp::Employee", id: "e1" },
      attrs: {
        profile: {
          clearance: { level: 4, region: "eu-central" },
          roles: ["auditor", "engineer"],
        },
      },
      parents: [],
    },
    {
      uid: { type: "Acme::Corp::Vault", id: "v1" },
      attrs: {},
      parents: [],
    },
  ];
  const nestedRequest = {
    principal: { type: "Acme::Corp::Employee", id: "e1" },
    action: { type: "Acme::Corp::Action", id: "open" },
    resource: { type: "Acme::Corp::Vault", id: "v1" },
    context: {
      audit_tags: ["sox", "q4"],
      meta: { request_id: "req-42" },
    },
  };

  // Action group schema (action without appliesTo)
  const actionGroupSchema = `
entity User;
entity Doc;
action readOps;
action readDoc in [Action::"readOps"] appliesTo {
  principal: [User],
  resource: [Doc],
};
`.trim();
  const actionGroupPolicies = `
permit (
  principal is User,
  action in Action::"readOps",
  resource is Doc
);
`.trim();
  const actionGroupEntities = [
    { uid: { type: "User", id: "alice" }, attrs: {}, parents: [] },
    { uid: { type: "Doc", id: "d1" }, attrs: {}, parents: [] },
  ];

  // JSON schema for custom ctxReqSchema
  const ctxReqJsonSchema = JSON.stringify(
    {
      "": {
        entityTypes: {
          User: {},
          Doc: {},
        },
        actions: {
          view: {
            appliesTo: {
              principalTypes: ["User"],
              resourceTypes: ["Doc"],
              context: {
                type: "Record",
                attributes: {
                  reason: { type: "String", required: true },
                  ticket: { type: "String", required: false },
                },
              },
            },
          },
        },
      },
    },
    null,
    2,
  );

  // Helper mutations on PhotoFlash
  const pfReq = (overrides) => ({ ...clone(pfRequest), ...overrides });

  const cases = [
    // --- 1. PhotoFlash valid Allow & Deny requests ---
    {
      name: "photoflash/valid-allow-showcase-view",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: pfRequest,
      expected: "allow",
    },
    {
      name: "photoflash/valid-deny-low-quality-score",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: {
        ...clone(pfRequest),
        context: {
          network: {
            source_ip: { __extn: { fn: "ip", arg: "10.24.0.15" } },
            authenticated: true,
          },
          quality_score: { __extn: { fn: "decimal", arg: "0.50" } },
        },
      },
      expected: "deny",
    },
    {
      name: "photoflash/valid-allow-owner-delete-photo",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: {
        principal: { type: "PhotoFlash::User", id: "bob" },
        action: { type: "PhotoFlash::Action", id: "deletePhoto" },
        resource: { type: "PhotoFlash::Photo", id: "sunset.jpg" },
        context: {
          network: {
            source_ip: { __extn: { fn: "ip", arg: "10.1.2.3" } },
            authenticated: true,
          },
        },
      },
      expected: "allow",
    },
    {
      name: "photoflash/valid-deny-forbid-overrides-shared-permit",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: pfReq({
        principal: { type: "PhotoFlash::User", id: "alice" },
        resource: { type: "PhotoFlash::Photo", id: "secret.png" },
      }),
      expected: "deny",
    },
    {
      name: "photoflash/valid-allow-owner-private-photo",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: pfReq({
        principal: { type: "PhotoFlash::User", id: "bob" },
        resource: { type: "PhotoFlash::Photo", id: "secret.png" },
      }),
      expected: "allow",
    },
    {
      name: "photoflash/valid-allow-corporate-upload-jpeg",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: {
        principal: { type: "PhotoFlash::User", id: "bob" },
        action: { type: "PhotoFlash::Action", id: "uploadPhoto" },
        resource: { type: "PhotoFlash::Album", id: "public_showcase" },
        context: {
          network: {
            source_ip: { __extn: { fn: "ip", arg: "10.0.0.42" } },
            authenticated: true,
          },
          filetype: "JPEG",
          filesize_mb: 8,
        },
      },
      expected: "allow",
    },
    {
      name: "photoflash/valid-allow-corporate-upload-raw-avteam",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: {
        principal: { type: "PhotoFlash::User", id: "alice" },
        action: { type: "PhotoFlash::Action", id: "uploadPhoto" },
        resource: { type: "PhotoFlash::Album", id: "summer_2026" },
        context: {
          network: {
            source_ip: { __extn: { fn: "ip", arg: "10.99.1.5" } },
            authenticated: true,
          },
          filetype: "RAW",
          filesize_mb: 80,
        },
      },
      expected: "allow",
    },
    {
      name: "photoflash/valid-deny-corporate-upload-raw-non-avteam",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: {
        principal: { type: "PhotoFlash::User", id: "bob" },
        action: { type: "PhotoFlash::Action", id: "uploadPhoto" },
        resource: { type: "PhotoFlash::Album", id: "summer_2026" },
        context: {
          network: {
            source_ip: { __extn: { fn: "ip", arg: "10.99.1.5" } },
            authenticated: true,
          },
          filetype: "RAW",
          filesize_mb: 80,
        },
      },
      expected: "deny",
    },
    {
      name: "photoflash/valid-deny-loopback-ip-forbid",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: {
        principal: { type: "PhotoFlash::User", id: "bob" },
        action: { type: "PhotoFlash::Action", id: "viewPhoto" },
        resource: { type: "PhotoFlash::Photo", id: "sunset.jpg" },
        context: {
          network: {
            source_ip: { __extn: { fn: "ip", arg: "127.0.0.1" } },
            authenticated: true,
          },
        },
      },
      expected: "deny",
    },
    {
      name: "photoflash/valid-deny-suspended-user",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: {
        principal: { type: "PhotoFlash::User", id: "mallory" },
        action: { type: "PhotoFlash::Action", id: "viewPhoto" },
        resource: { type: "PhotoFlash::Photo", id: "sunset.jpg" },
        context: {
          network: {
            source_ip: { __extn: { fn: "ip", arg: "10.24.0.15" } },
            authenticated: true,
          },
        },
      },
      expected: "deny",
    },
    {
      name: "photoflash/valid-allow-optional-context-omitted",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: {
        principal: { type: "PhotoFlash::User", id: "bob" },
        action: { type: "PhotoFlash::Action", id: "viewPhoto" },
        resource: { type: "PhotoFlash::Photo", id: "sunset.jpg" },
        context: {
          network: {
            source_ip: { __extn: { fn: "ip", arg: "10.24.0.15" } },
            authenticated: true,
          },
        },
      },
      expected: "allow",
    },
    {
      name: "photoflash/schema-guided-implicit-extensions-allow",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: {
        principal: { type: "PhotoFlash::User", id: "alice" },
        action: { type: "PhotoFlash::Action", id: "viewPhoto" },
        resource: { type: "PhotoFlash::Photo", id: "sunset.jpg" },
        context: {
          network: {
            source_ip: "10.24.0.15",
            authenticated: true,
          },
          quality_score: "0.95",
        },
      },
      expected: "allow",
    },

    // --- 2. Non-strict (validateRequest: false, no schema) parity ---
    {
      name: "nonstrict/photoflash-allow-without-schema",
      strict: false,
      policies: pfPolicies,
      schemaText: "",
      entities: pfEntities,
      request: pfRequest,
      expected: "allow",
    },
    {
      name: "nonstrict/missing-context-evaluates-without-validation-error",
      strict: false,
      policies: ctxReqPolicies,
      schemaText: "",
      entities: ctxReqEntities,
      request: {
        principal: { type: "User", id: "alice" },
        action: { type: "Action", id: "view" },
        resource: { type: "Doc", id: "readme" },
        context: {},
      },
      expected: "allow",
    },
    {
      name: "nonstrict/photoflash-missing-context-evaluates-to-deny",
      strict: false,
      policies: pfPolicies,
      schemaText: "",
      entities: pfEntities,
      request: {
        principal: { type: "PhotoFlash::User", id: "alice" },
        action: { type: "PhotoFlash::Action", id: "viewPhoto" },
        resource: { type: "PhotoFlash::Photo", id: "sunset.jpg" },
        context: {},
      },
      expected: "deny",
    },

    // --- 3. @pomazanbohdan regression & required/closed context validation ---
    {
      name: "regression/pomazanbohdan-missing-required-string-context",
      strict: true,
      policies: ctxReqPolicies,
      schemaText: ctxReqSchema,
      entities: ctxReqEntities,
      request: {
        principal: { type: "User", id: "alice" },
        action: { type: "Action", id: "view" },
        resource: { type: "Doc", id: "readme" },
        context: {},
      },
      expected: "error",
    },
    {
      name: "context/optional-attr-omitted-passes-strict",
      strict: true,
      policies: ctxReqPolicies,
      schemaText: ctxReqSchema,
      entities: ctxReqEntities,
      request: {
        principal: { type: "User", id: "alice" },
        action: { type: "Action", id: "view" },
        resource: { type: "Doc", id: "readme" },
        context: { reason: "audit-review" },
      },
      expected: "allow",
    },
    {
      name: "context/photoflash-missing-required-network",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: pfReq({ context: {} }),
      expected: "error",
    },
    {
      name: "context/missing-nested-required-attr",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: pfReq({
        context: {
          network: {
            source_ip: { __extn: { fn: "ip", arg: "10.24.0.15" } },
          },
        },
      }),
      expected: "error",
    },
    {
      name: "context/wrong-context-attr-type",
      strict: true,
      policies: ctxReqPolicies,
      schemaText: ctxReqSchema,
      entities: ctxReqEntities,
      request: {
        principal: { type: "User", id: "alice" },
        action: { type: "Action", id: "view" },
        resource: { type: "Doc", id: "readme" },
        context: { reason: 12345 },
      },
      expected: "error",
    },
    {
      name: "context/unexpected-extra-context-attr",
      strict: true,
      policies: ctxReqPolicies,
      schemaText: ctxReqSchema,
      entities: ctxReqEntities,
      request: {
        principal: { type: "User", id: "alice" },
        action: { type: "Action", id: "view" },
        resource: { type: "Doc", id: "readme" },
        context: { reason: "ok", unexpected_flag: true },
      },
      expected: "error",
    },
    {
      name: "context/optional-attr-wrong-type",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: pfReq({
        context: {
          network: {
            source_ip: { __extn: { fn: "ip", arg: "10.24.0.15" } },
            authenticated: true,
          },
          quality_score: 95,
        },
      }),
      expected: "error",
    },

    // --- 4. Closed entity shapes, parents, tags, enums ---
    {
      name: "entity/missing-required-entity-attr",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: (() => {
        const ents = clone(pfEntities);
        const alice = ents.find((e) => e.uid.id === "alice");
        delete alice.attrs.department;
        return ents;
      })(),
      request: pfRequest,
      expected: "error",
    },
    {
      name: "entity/unexpected-extra-entity-attr",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: (() => {
        const ents = clone(pfEntities);
        const alice = ents.find((e) => e.uid.id === "alice");
        alice.attrs.nickname = "ali";
        return ents;
      })(),
      request: pfRequest,
      expected: "error",
    },
    {
      name: "entity/wrong-entity-attr-type",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: (() => {
        const ents = clone(pfEntities);
        const alice = ents.find((e) => e.uid.id === "alice");
        alice.attrs.jobLevel = "four";
        return ents;
      })(),
      request: pfRequest,
      expected: "error",
    },
    {
      name: "entity/invalid-memberof-parent-type",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: (() => {
        const ents = clone(pfEntities);
        const alice = ents.find((e) => e.uid.id === "alice");
        alice.parents.push({ type: "PhotoFlash::Album", id: "public_showcase" });
        return ents;
      })(),
      request: pfRequest,
      expected: "error",
    },
    {
      name: "entity/disallowed-entity-tag",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: (() => {
        const ents = clone(pfEntities);
        const alice = ents.find((e) => e.uid.id === "alice");
        alice.tags = { env: "prod" };
        return ents;
      })(),
      request: pfRequest,
      expected: "error",
    },
    {
      name: "entity/valid-enum-entity-id-allow",
      strict: true,
      policies: enumPolicies,
      schemaText: enumSchema,
      entities: [
        { uid: { type: "Role", id: "admin" }, attrs: {}, parents: [] },
        { uid: { type: "Doc", id: "d1" }, attrs: {}, parents: [] },
      ],
      request: {
        principal: { type: "Role", id: "admin" },
        action: { type: "Action", id: "read" },
        resource: { type: "Doc", id: "d1" },
        context: {},
      },
      expected: "allow",
    },
    {
      name: "entity/invalid-enum-entity-id-rejected",
      strict: true,
      policies: enumPolicies,
      schemaText: enumSchema,
      entities: [
        { uid: { type: "Role", id: "superadmin" }, attrs: {}, parents: [] },
        { uid: { type: "Doc", id: "d1" }, attrs: {}, parents: [] },
      ],
      request: {
        principal: { type: "Role", id: "superadmin" },
        action: { type: "Action", id: "read" },
        resource: { type: "Doc", id: "d1" },
        context: {},
      },
      expected: "error",
    },

    // --- 5. Action applicability ---
    {
      name: "action/unknown-action-rejected",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: pfReq({
        action: { type: "PhotoFlash::Action", id: "nonExistentAction" },
      }),
      expected: "error",
    },
    {
      name: "action/incompatible-principal-type",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: pfReq({
        principal: { type: "PhotoFlash::Album", id: "public_showcase" },
      }),
      expected: "error",
    },
    {
      name: "action/incompatible-resource-type",
      strict: true,
      policies: pfPolicies,
      schemaText: pfSchema,
      entities: pfEntities,
      request: pfReq({
        resource: { type: "PhotoFlash::Album", id: "public_showcase" },
      }),
      expected: "error",
    },
    {
      name: "action/action-group-member-valid-allow",
      strict: true,
      policies: actionGroupPolicies,
      schemaText: actionGroupSchema,
      entities: actionGroupEntities,
      request: {
        principal: { type: "User", id: "alice" },
        action: { type: "Action", id: "readDoc" },
        resource: { type: "Doc", id: "d1" },
        context: {},
      },
      expected: "allow",
    },
    {
      name: "action/action-group-without-appliesTo-rejected",
      strict: true,
      policies: actionGroupPolicies,
      schemaText: actionGroupSchema,
      entities: actionGroupEntities,
      request: {
        principal: { type: "User", id: "alice" },
        action: { type: "Action", id: "readOps" },
        resource: { type: "Doc", id: "d1" },
        context: {},
      },
      expected: "error",
    },

    // --- 6. Cedar 4.x features: datetime/duration, tags, nested records, Set<T>, namespaces ---
    {
      name: "cedar4/datetime-duration-allow",
      strict: true,
      policies: dtPolicies,
      schemaText: dtSchema,
      entities: dtEntities,
      request: {
        principal: { type: "User", id: "u1" },
        action: { type: "Action", id: "access" },
        resource: { type: "Session", id: "s1" },
        context: {
          now: { __extn: { fn: "datetime", arg: "2026-06-01T12:00:00Z" } },
          ttl: { __extn: { fn: "duration", arg: "30m" } },
          expires_at: { __extn: { fn: "datetime", arg: "2026-06-01T13:00:00Z" } },
        },
      },
      expected: "allow",
    },
    {
      name: "cedar4/datetime-duration-implicit-strings-allow",
      strict: true,
      policies: dtPolicies,
      schemaText: dtSchema,
      entities: dtEntities,
      request: {
        principal: { type: "User", id: "u1" },
        action: { type: "Action", id: "access" },
        resource: { type: "Session", id: "s1" },
        context: {
          now: "2026-06-01T12:00:00Z",
          ttl: "30m",
          expires_at: "2026-06-01T13:00:00Z",
        },
      },
      expected: "allow",
    },
    {
      name: "cedar4/datetime-duration-deny-expired",
      strict: true,
      policies: dtPolicies,
      schemaText: dtSchema,
      entities: dtEntities,
      request: {
        principal: { type: "User", id: "u1" },
        action: { type: "Action", id: "access" },
        resource: { type: "Session", id: "s1" },
        context: {
          now: { __extn: { fn: "datetime", arg: "2026-06-01T12:45:00Z" } },
          ttl: { __extn: { fn: "duration", arg: "30m" } },
          expires_at: { __extn: { fn: "datetime", arg: "2026-06-01T13:00:00Z" } },
        },
      },
      expected: "deny",
    },
    {
      name: "cedar4/datetime-wrong-type-rejected",
      strict: true,
      policies: dtPolicies,
      schemaText: dtSchema,
      entities: dtEntities,
      request: {
        principal: { type: "User", id: "u1" },
        action: { type: "Action", id: "access" },
        resource: { type: "Session", id: "s1" },
        context: {
          now: 1700000000,
          ttl: { __extn: { fn: "duration", arg: "30m" } },
          expires_at: { __extn: { fn: "datetime", arg: "2026-06-01T13:00:00Z" } },
        },
      },
      expected: "error",
    },
    {
      name: "cedar4/entity-tags-allow",
      strict: true,
      policies: tagsPolicies,
      schemaText: tagsSchema,
      entities: tagsEntitiesProd,
      request: {
        principal: { type: "User", id: "alice" },
        action: { type: "Action", id: "read" },
        resource: { type: "Document", id: "d1" },
        context: {},
      },
      expected: "allow",
    },
    {
      name: "cedar4/entity-tags-deny-mismatch",
      strict: true,
      policies: tagsPolicies,
      schemaText: tagsSchema,
      entities: [
        { uid: { type: "User", id: "alice" }, attrs: {}, parents: [] },
        {
          uid: { type: "Document", id: "d1" },
          attrs: {},
          parents: [],
          tags: { env: "staging" },
        },
      ],
      request: {
        principal: { type: "User", id: "alice" },
        action: { type: "Action", id: "read" },
        resource: { type: "Document", id: "d1" },
        context: {},
      },
      expected: "deny",
    },
    {
      name: "cedar4/entity-tags-wrong-type-rejected",
      strict: true,
      policies: tagsPolicies,
      schemaText: tagsSchema,
      entities: [
        { uid: { type: "User", id: "alice" }, attrs: {}, parents: [] },
        {
          uid: { type: "Document", id: "d1" },
          attrs: {},
          parents: [],
          tags: { env: 42 },
        },
      ],
      request: {
        principal: { type: "User", id: "alice" },
        action: { type: "Action", id: "read" },
        resource: { type: "Document", id: "d1" },
        context: {},
      },
      expected: "error",
    },
    {
      name: "cedar4/nested-records-sets-namespaces-allow",
      strict: true,
      policies: nestedPolicies,
      schemaText: nestedSchema,
      entities: nestedEntities,
      request: nestedRequest,
      expected: "allow",
    },
    {
      name: "cedar4/nested-record-unexpected-field-rejected",
      strict: true,
      policies: nestedPolicies,
      schemaText: nestedSchema,
      entities: nestedEntities,
      request: (() => {
        const r = clone(nestedRequest);
        r.context.meta.extra = "nope";
        return r;
      })(),
      expected: "error",
    },
    {
      name: "cedar4/set-element-wrong-type-rejected",
      strict: true,
      policies: nestedPolicies,
      schemaText: nestedSchema,
      entities: nestedEntities,
      request: (() => {
        const r = clone(nestedRequest);
        r.context.audit_tags = ["sox", 99];
        return r;
      })(),
      expected: "error",
    },

    // --- 7. JSON schema format (.cedarschema.json) parity ---
    {
      name: "json-schema/photoflash-valid-allow",
      strict: true,
      schemaFormat: "json",
      policies: pfPolicies,
      schemaText: pfSchemaJsonText,
      entities: pfEntities,
      request: pfRequest,
      expected: "allow",
    },
    {
      name: "json-schema/photoflash-valid-deny-forbid",
      strict: true,
      schemaFormat: "json",
      policies: pfPolicies,
      schemaText: pfSchemaJsonText,
      entities: pfEntities,
      request: pfReq({
        principal: { type: "PhotoFlash::User", id: "alice" },
        resource: { type: "PhotoFlash::Photo", id: "secret.png" },
      }),
      expected: "deny",
    },
    {
      name: "json-schema/pomazanbohdan-missing-required-context-rejected",
      strict: true,
      schemaFormat: "json",
      policies: ctxReqPolicies,
      schemaText: ctxReqJsonSchema,
      entities: ctxReqEntities,
      request: {
        principal: { type: "User", id: "alice" },
        action: { type: "Action", id: "view" },
        resource: { type: "Doc", id: "readme" },
        context: {},
      },
      expected: "error",
    },
    {
      name: "json-schema/unexpected-entity-attr-rejected",
      strict: true,
      schemaFormat: "json",
      policies: pfPolicies,
      schemaText: pfSchemaJsonText,
      entities: (() => {
        const ents = clone(pfEntities);
        const bob = ents.find((e) => e.uid.id === "bob");
        bob.attrs.shadow_admin = true;
        return ents;
      })(),
      request: pfRequest,
      expected: "error",
    },
  ];

  return cases;
}

// ============================================================================
// Main entry point
// ============================================================================

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cedarWasm = loadOfficialCedarWasm(opts.cedarWasmPkg);
  const officialVer =
    typeof cedarWasm.getCedarVersion === "function" ? cedarWasm.getCedarVersion() : "unknown";

  const targets = [];
  let tmpDir = null;

  try {
    if (opts.cli) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cedar-blood-diff-"));
      targets.push({ name: "cedar-cli", runner: createCliRunner(opts.cli, tmpDir) });
    }
    if (opts.wasm) {
      const wasmRunner = await loadBloodWasm(opts.wasm);
      targets.push({ name: "cedar.wasm", runner: wasmRunner });
    }

    const corpus = buildCorpus(cedarWasm);
    const targetNames = targets.map((t) => t.name).join(" + ");
    console.log(
      `Running ${corpus.length} differential cases: official @cedar-policy/cedar-wasm (${officialVer}) vs ${targetNames}`,
    );

    let matched = 0;
    const failures = [];

    for (const tc of corpus) {
      const ref = evalOfficial(cedarWasm, tc);
      const caseErrors = [];

      if (ref.kind !== tc.expected) {
        caseErrors.push(
          `official @cedar-policy/cedar-wasm returned ${ref.kind} (${ref.detail}), expected ${tc.expected}`,
        );
      }

      const targetResults = [];
      for (const t of targets) {
        const got = t.runner.evalCase(tc);
        targetResults.push({ name: t.name, got });
        if (got.kind !== ref.kind) {
          caseErrors.push(
            `${t.name} returned ${got.kind} (${got.detail}), but official cedar-wasm returned ${ref.kind} (${ref.detail})`,
          );
        } else if (
          got.kind === "error" &&
          tc.strict &&
          got.errorKind !== "ValidationError" &&
          got.errorKind !== "JsonError"
        ) {
          caseErrors.push(
            `${t.name} failed with unexpected errorKind=${got.errorKind} (${got.detail}); expected ValidationError or schema JsonError`,
          );
        }
      }

      if (caseErrors.length === 0) {
        matched++;
        if (opts.verbose) {
          const summary = targetResults
            .map((r) =>
              r.got.kind === "error"
                ? `${r.name}=${r.got.errorKind}`
                : `${r.name}=${r.got.kind}`,
            )
            .join(" ");
          console.log(`  PASS  ${tc.name} (official=${ref.kind} ${summary})`);
        }
      } else {
        failures.push({ tc, ref, targetResults, caseErrors });
        console.error(`  FAIL  ${tc.name}`);
        for (const msg of caseErrors) {
          console.error(`        - ${msg}`);
        }
      }
    }

    console.log(
      `\nResult: ${matched}/${corpus.length} differential cases matched official @cedar-policy/cedar-wasm (${officialVer}) across ${targetNames}.`,
    );

    if (failures.length > 0) {
      console.error(`${failures.length} differential failure(s) detected.`);
      process.exit(1);
    }
  } finally {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(`diff_test error: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
