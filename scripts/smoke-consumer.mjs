#!/usr/bin/env node
/**
 * PKG-06: prove the published packaging contract by packing this workspace's
 * three tarballs and installing them into scratch consumer apps generated
 * outside the repository.
 *
 * The scratch apps are generated under os.tmpdir() at run time rather than
 * committed, because a directory under the repository root inherits the
 * repository's own node_modules through Node's parent-directory resolution
 * walk. A broken exports map would still resolve there and the test would go
 * green for the wrong reason.
 *
 * Stages run strictly in order: wipe dist, pack, install, runtime import, type
 * check, assert. Any stage that fails stops the script with a non-zero exit.
 *
 * Usage: node scripts/smoke-consumer.mjs
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Keep the full file multiset; only tsup's eight-character hash may vary. */
function normalizeTarballFiles(files) {
  return files.map((file) => file.replace(
    /^(package\/dist\/[a-z0-9-]+-)[A-Z0-9]{8}(\.c?js(?:\.map)?)$/,
    "$1<hash>$2",
  )).sort();
}

function assertTarballSurface(pkg, files, expected) {
  const actualFiles = normalizeTarballFiles(files);
  const expectedFiles = normalizeTarballFiles(expected);
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
    throw new Error(
      `${pkg} tarball file surface changed; expected: ${expectedFiles.join(", ")}; ` +
        `actual: ${actualFiles.join(", ")}`,
    );
  }
}

// Exercise the actual comparison, including multiplicity after normalization.
const surfaceFixture = [
  "package/dist/chunk-AAAAAAAA.js", "package/dist/chunk-AAAAAAAA.js.map", "package/dist/index.js",
  "package/dist/minutes-blank-AAAAAAAA.cjs", "package/dist/plan-2-AAAAAAAA.cjs.map",
];
const renamedFixture = surfaceFixture.map((file) => file.replace("AAAAAAAA", "B1234567"));
assert.doesNotThrow(() => assertTarballSurface("self-check", renamedFixture.toReversed(), surfaceFixture));
for (const changed of [
  renamedFixture.slice(1),
  [...renamedFixture, "package/dist/chunk-CCCCCCCC.js"],
  [...renamedFixture, renamedFixture[0]],
  renamedFixture.map((file) => file.replace("index.js", "other.js")),
  renamedFixture.map((file) => file.replace("minutes-blank", "minutes-sample")),
  renamedFixture.map((file) => file.replace("plan-2", "plan-3")),
  renamedFixture.map((file) => file.replace("B1234567", "unexpected-name")),
]) {
  assert.throws(() => assertTarballSurface("self-check", changed, surfaceFixture), /file surface changed/);
}
if (process.argv.includes("--check-file-surface")) {
  console.log("[assert] hash renames pass; missing, extra, duplicate and non-hash file changes fail");
  process.exit(0);
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const TSC = join(repoRoot, "node_modules", ".bin", "tsc");

// The expected version is read from packages/core/package.json rather than
// written here as a literal, because a literal makes this script
// version-specific and the D-01 bootstrap needs it to survive a prerelease.
// With a version spelled out below,
// bumping the three manifests to `1.0.0-rc.0` turns the `package` job in
// .github/workflows/ci.yml red on every pull request opened while the bump is in
// the tree, and also fails D-06's pre-publish re-run of this same script
// [06-RESEARCH.md §5, "smoke-consumer.mjs blocks the RC bump"].
//
// The derivation is more than convenience. A prerelease does not satisfy a caret
// range over its own release - `1.0.0-rc.0` does NOT satisfy `^1.0.0` - so the RC
// never exercises the range `1.0.0` ships, and the two runs must assert two
// different strings from one piece of code. That is what D-03 rests on.
const EXPECTED_VERSION = JSON.parse(
  readFileSync(join(repoRoot, "packages", "core", "package.json"), "utf8"),
).version;
/** The range pnpm substitutes for `workspace:^` when packing at this version. */
const EXPECTED_PEER_RANGE = `^${EXPECTED_VERSION}`;

// A CI failure that deletes its own evidence cannot be triaged, so the scratch
// directories survive a non-zero exit and their absolute paths are printed.
// There is no try/catch anywhere in this script: any stage that fails throws
// and stops it, and this exit hook reports where to look.
const evidence = [];
process.on("exit", (code) => {
  if (code === 0) return;
  console.error("\nsmoke-consumer FAILED. Evidence left in place:");
  for (const dir of evidence) console.error(`  ${dir}`);
});

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
const capture = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, stdio: ["ignore", "pipe", "inherit"] }).toString();

const scratch = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  evidence.push(dir);
  return dir;
};
const write = (dir, name, body) => writeFileSync(join(dir, name), body);
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

// The scratch apps declare no "type" field on purpose: that is what makes
// probe.ts a CommonJS module, which is what makes the node16 tsc leg exercise
// the require condition instead of vacuously re-proving the import one.
const appManifest = (name) => json({ name, private: true, version: "0.0.0" });

// ===========================================================================
// Stage 1: wipe dist
// ===========================================================================
// This stage used to run `pnpm -r build`. It no longer does, and that is the
// point: a surviving dist/ would let every tarball assertion below pass with
// the `prepack` hook absent, because pack would simply collect the artifacts
// this script had just built for it. Wiping dist first is what makes stages 2
// and 6 a proof of the hook rather than a proof of a build we performed
// ourselves. Packing is now the only thing in this script that builds.
//
// The three packages declare `"prepack": "pnpm run build"` rather than
// `prepublishOnly` or `prepare`. `prepublishOnly` does not run on `pnpm pack`
// or `npm pack`, so it would leave the tarball and git-dependency distribution
// paths this repository actually exercises broken, and no pack-based test
// could observe it. `prepare` runs after every workspace `pnpm install`, which
// turns a plain install into a full build of all three packages. `prepack`
// covers both `pnpm pack` and `pnpm publish` and is the only candidate this
// script can prove. It cannot recurse: `build` is `gen:types && tsup` for core
// and `tsup` for react and server, and neither of those packs.
//
// A local developer's dist/ is collateral of running this script; `pnpm -r
// build` restores it.
for (const pkg of ["core", "react", "server"]) {
  rmSync(join(repoRoot, "packages", pkg, "dist"), { recursive: true, force: true });
}
console.log("[wipe] removed packages/{core,react,server}/dist; only prepack rebuilds them");

// ===========================================================================
// Stage 2: pack
// ===========================================================================
const packDir = scratch("hwped-pack-");
// Each package is packed from its own directory. pnpm 12.18.0 packs a
// `--filter`ed project as well, so this form is a choice rather than a
// workaround: each pack runs against the manifest in its own directory, and the
// order below stays explicit instead of coming from a selector.
const pack = (pkg) =>
  run("pnpm", ["pack", "--pack-destination", packDir], join(repoRoot, "packages", pkg));
// Pack order is load-bearing now that stage 1 wipes dist. The react and server
// tsup dts builds resolve @hwp-editor/core types through the workspace symlink
// into packages/core/dist/index.d.ts, which exists only once core has been
// packed. Core first, always.
pack("core");
pack("react");
pack("server");

// The optional group after the third component is what makes an RC pack key the
// same way a release pack does: without it `hwp-editor-core-1.0.0-rc.0.tgz`
// matches nothing, the key stays as the whole remaining filename, and stage 2
// throws `core tarball not packed` - a packing error for a versioning cause.
const VERSIONED_TARBALL = /-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.tgz$/;
const tarballs = Object.fromEntries(
  readdirSync(packDir)
    .filter((f) => f.endsWith(".tgz"))
    .map((f) => [f.replace(/^hwp-editor-/, "").replace(VERSIONED_TARBALL, ""), join(packDir, f)]),
);
for (const pkg of ["core", "react", "server"]) {
  if (tarballs[pkg] === undefined) {
    throw new Error(`${pkg} tarball not packed; got ${readdirSync(packDir).join(", ")}`);
  }
  console.log(`[pack] packed @hwp-editor/${pkg} -> ${tarballs[pkg]}`);
}

// Asserted here rather than left to stage 6, because without it the first
// symptom of a hook that did not fire is an ERR_MODULE_NOT_FOUND out of
// probe.mjs three stages later, which reads as an exports-map bug.
for (const pkg of ["core", "react", "server"]) {
  const files = capture("tar", ["-tzf", tarballs[pkg]], packDir).split("\n").filter(Boolean);
  if (!files.some((f) => f.startsWith("package/dist/"))) {
    throw new Error(
      `${pkg} tarball carries no package/dist/ entry, so the prepack hook in ` +
        `packages/${pkg}/package.json did not fire (stage 1 wiped dist, and pack ` +
        `is the only thing that rebuilds it); listing: ${files.join(", ")}`,
    );
  }
}
console.log("[pack] every tarball carries package/dist/, so the prepack hook fired");

// ===========================================================================
// Stage 3: install
// ===========================================================================

// The three-package consumer: everything a real host installs at once. A
// single npm invocation is what keeps install order out of the dedupe result.
const appDir = scratch("hwped-consumer-");
write(appDir, "package.json", appManifest("hwped-smoke-consumer"));

// A React component export is a forwardRef object, not a function, so the
// probes assert "usable as a React element type" rather than typeof function.
const USABLE = [
  `const usable = (v) =>`,
  `  typeof v === "function" || (typeof v === "object" && v !== null && "$$typeof" in v);`,
];

const ESM_SUBPATHS = [
  ["@hwp-editor/core", "createHttpEngine"],
  ["@hwp-editor/react", "HwpEditor"],
  ["@hwp-editor/server", "createHwpEditorHandler"],
  ["@hwp-editor/server/next", "createHwpEditorRoutes"],
];

// Only the 11 cleared pages ship. Source page numbers are stable across omissions.
const designedPages = [
  "plan-2", "plan-3", "plan-4", "plan-5", "plan-6", "research-1", "research-2",
  "memo-1", "memo-2", "guide-2", "letter-1",
];
const pageHashes = Object.fromEntries(designedPages.map(page => [
  page, hash("sha256", readFileSync(join(repoRoot, "packages/react/src/catalog", page + ".jpg"))),
]));

write(
  appDir,
  "probe.mjs",
  [
    ...ESM_SUBPATHS.map(([spec, name]) => `import { ${name} } from "${spec}";`),
    ``,
    ...USABLE,
    ``,
    `const exports_ = {`,
    ...ESM_SUBPATHS.map(([spec, name]) => `  "${spec}": ${name},`),
    `};`,
    `for (const [spec, value] of Object.entries(exports_)) {`,
    `  if (!usable(value)) throw new Error(\`ESM \${spec}: export is \${typeof value}\`);`,
    `  console.log(\`  ESM import ok: \${spec}\`);`,
    `}`,
    ``,
    `// Node has no loader for .css, so importing it throws`,
    `// ERR_UNKNOWN_FILE_EXTENSION before proving anything about the exports`,
    `// map. Assert resolution instead.`,
    `const css = import.meta.resolve("@hwp-editor/react/style.css");`,
    `if (!css.endsWith(".css")) {`,
    `  throw new Error(\`ESM @hwp-editor/react/style.css resolved to \${css}\`);`,
    `}`,
    `console.log("  ESM resolve ok: @hwp-editor/react/style.css");`,
    ``,
    `import assert from "node:assert/strict";`,
    `import { hash } from "node:crypto";`,
    `import { createRequire } from "node:module";`,
    `import { fileURLToPath } from "node:url";`,
    `import { readdirSync, readFileSync } from "node:fs";`,
    `import { base64, validateCatalog, verifyCatalogAsset } from "@hwp-editor/core";`,
    `const require = createRequire(import.meta.url);`,
    `const dist = new URL(".", css);`,
    `const chunks = readdirSync(dist);`,
    `const catalog = validateCatalog(require("@hwp-editor/core/catalog/manifest.json"));`,
    `function chunk(stem, ext) {`,
    `  const file = chunks.find(n => n.startsWith(stem + "-") && n.endsWith(ext));`,
    `  if (!file) throw new Error("Missing " + stem + " chunk " + ext);`,
    `  return file;`,
    `}`,
    `async function load(file) {`,
    `  const url = new URL(file, dist);`,
    `  const mod = file.endsWith(".js") ? await import(url) : require(fileURLToPath(url));`,
    `  return mod.default;`,
    `}`,
    `for (const ext of [".js", ".cjs"]) {`,
    `  const entry = readFileSync(new URL("index" + ext, dist), "utf8");`,
    `  const manifest = chunk("manifest", ext);`,
    `  assert(!entry.includes(catalog.contract) && entry.includes(manifest), "Expected a separate manifest for " + ext);`,
    `  assert.deepEqual(validateCatalog(await load(manifest)), catalog);`,
    `  for (const [page, expected] of Object.entries(${JSON.stringify(pageHashes)})) {`,
    `    const file = chunk(page, ext);`,
    `    const image = await load(file);`,
    `    const prefix = "data:image/jpeg;base64,";`,
    `    assert(image.startsWith(prefix), "Invalid JPEG in " + file);`,
    `    assert.equal(hash("sha256", base64.decode(image.slice(prefix.length))), expected, file);`,
    `  }`,
    `}`,
    `console.log("  Both module formats load the catalogue manifest and 11 designed pages");`,
    `let originals = 0;`,
    `for (const entry of catalog.entries) {`,
    `  if (!entry.assets) continue;`,
    `  for (const role of ["blank", "sample"]) {`,
    `    const asset = entry.assets[role];`,
    `    const original = readFileSync(require.resolve("@hwp-editor/core/" + asset.path));`,
    `    if (!await verifyCatalogAsset(asset, original)) throw new Error(asset.path);`,
    `    for (const ext of [".js", ".cjs"]) {`,
    `      const file = chunk(entry.id + "-" + role, ext);`,
    `      if (!original.equals(base64.decode(await load(file)))) throw new Error("Wrong bytes in " + file);`,
    `    }`,
    `    originals++;`,
    `  }`,
    `}`,
    `assert.equal(originals, 58);`,
    `console.log("  All 58 installed catalogue originals match both module formats");`,
  ].join("\n"),
);

write(
  appDir,
  "probe.cjs",
  [
    ...ESM_SUBPATHS.map(([spec, name]) => `const { ${name} } = require("${spec}");`),
    ``,
    ...USABLE,
    ``,
    `const exports_ = {`,
    ...ESM_SUBPATHS.map(([spec, name]) => `  "${spec}": ${name},`),
    `};`,
    `for (const [spec, value] of Object.entries(exports_)) {`,
    `  if (!usable(value)) throw new Error(\`CJS \${spec}: export is \${typeof value}\`);`,
    `  console.log(\`  CJS require ok: \${spec}\`);`,
    `}`,
    ``,
    `// Same reason as the ESM probe: resolvable, not loadable.`,
    `const css = require.resolve("@hwp-editor/react/style.css");`,
    `if (!css.endsWith(".css")) {`,
    `  throw new Error(\`CJS @hwp-editor/react/style.css resolved to \${css}\`);`,
    `}`,
    `console.log("  CJS resolve ok: @hwp-editor/react/style.css");`,
    ``,
  ].join("\n"),
);

// style.css is deliberately absent here: a stylesheet has no types, so the only
// thing a TypeScript leg could assert is a declare-module shim this app wrote
// itself.
write(
  appDir,
  "probe.ts",
  [
    ...ESM_SUBPATHS.map(([spec, name]) => `import { ${name} } from "${spec}";`),
    ``,
    `export const typed = [${ESM_SUBPATHS.map(([, name]) => name).join(", ")}];`,
    ``,
  ].join("\n"),
);

const tsconfig = (moduleKind, moduleResolution) =>
  json({
    compilerOptions: {
      module: moduleKind,
      moduleResolution,
      jsx: "react-jsx",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      lib: ["ES2022", "DOM"],
    },
    files: ["probe.ts"],
  });
write(appDir, "tsconfig.bundler.json", tsconfig("esnext", "bundler"));
write(appDir, "tsconfig.node16.json", tsconfig("node16", "node16"));
console.log(`[install] generated three-package consumer at ${appDir}`);

run(
  "npm",
  [
    "install",
    "--no-audit",
    "--no-fund",
    "react@^19",
    "react-dom@^19",
    "@types/react@^19",
    "@types/react-dom@^19",
    tarballs["core"],
    tarballs["react"],
    tarballs["server"],
  ],
  appDir,
);
console.log("[install] installed all three tarballs in one npm invocation");

// The single-package consumer, covering the case where a host wants core on its
// own. It gets its own probe: probe.mjs above imports react and both server
// subpaths, so reusing it here would throw on a package nobody installed and
// the failure would read as a packaging bug.
const coreOnlyDir = scratch("hwped-core-only-");
write(coreOnlyDir, "package.json", appManifest("hwped-smoke-core-only"));
write(
  coreOnlyDir,
  "probe-core-only.mjs",
  [
    `import { createHttpEngine } from "@hwp-editor/core";`,
    ``,
    `if (typeof createHttpEngine !== "function") {`,
    `  throw new Error(\`ESM @hwp-editor/core: createHttpEngine is \${typeof createHttpEngine}\`);`,
    `}`,
    `console.log("  ESM import ok: @hwp-editor/core (core-only app)");`,
    ``,
  ].join("\n"),
);
run("npm", ["install", "--no-audit", "--no-fund", tarballs["core"]], coreOnlyDir);
console.log(`[install] installed the core tarball alone at ${coreOnlyDir}`);

// ===========================================================================
// Stage 4: runtime import
// ===========================================================================
run("node", ["probe.mjs"], appDir);
// Node before 22.12 cannot `require` an ES module, so a CJS build must not need one.
run("node", ["--no-experimental-require-module", "probe.cjs"], appDir);
run("node", ["probe-core-only.mjs"], coreOnlyDir);
const coreDist = (file) => readFileSync(join(appDir, "node_modules/@hwp-editor/core/dist", file), "utf8");
if (!/from\s*"marked"/.test(coreDist("index.js"))) throw new Error("the core ESM build no longer imports marked; keep `noExternal` for the CommonJS build only in packages/core/tsup.config.ts, then run `node scripts/smoke-consumer.mjs` again");
if (!coreDist("index.cjs").includes("MarkedJS")) throw new Error("the core CJS build lost the marked license; restore `banner` for the CommonJS build in packages/core/tsup.config.ts, then run `node scripts/smoke-consumer.mjs` again");
console.log("[runtime] every documented subpath loaded under ESM import and CJS require");

// ===========================================================================
// Stage 5: type check
// ===========================================================================
// Two separate tsconfig files over the same source, both required to exit 0, so
// a pass under bundler can never be mistaken for a pass under node16.
run(TSC, ["-p", "tsconfig.bundler.json"], appDir);
console.log("[typecheck] tsc leg passed: moduleResolution bundler");
run(TSC, ["-p", "tsconfig.node16.json"], appDir);
console.log("[typecheck] tsc leg passed: moduleResolution node16");

// ===========================================================================
// Stage 6: assert
// ===========================================================================
const packedManifest = (tgz) =>
  JSON.parse(capture("tar", ["-xzOf", tgz, "package/package.json"], packDir));
const packedFiles = (tgz) =>
  capture("tar", ["-tzf", tgz], packDir).split("\n").filter(Boolean);

// Keep the asset list independent of the source manifest and build output.
const fixedForms = [
  "agenda", "agreement", "approval", "change", "dispatch", "evaluation", "eventplan", "eventreport",
  "interim", "internal", "labnote", "minutes", "monthly", "mouproposal", "notice", "operation",
  "payment", "press", "proposal", "purchase", "quarterly", "request", "response", "review",
  "specification", "travel", "tripreport", "weekly", "worknote",
];
const catalogChunks = [
  "manifest",
  ...fixedForms.flatMap(id => [id, id + "-blank", id + "-sample"]),
  ...designedPages,
];

// This is the public file surface, not just a minimum-presence list.
// Exact listings make a widened `files` allowlist or an unexpected build
// artifact fail before the immutable tarball is published. Only the server
// and catalogue chunk hashes can vary with their contents.
// Chunk counts, extensions and all non-hashed filenames remain exact.
const EXPECTED_TARBALL_FILES = {
  core: [
    "package/LICENSE",
    "package/README.md",
    "package/catalog/forms/agenda-blank.hwpx",
    "package/catalog/forms/agenda-sample.hwpx",
    "package/catalog/forms/agreement-blank.hwpx",
    "package/catalog/forms/agreement-sample.hwpx",
    "package/catalog/forms/approval-blank.hwpx",
    "package/catalog/forms/approval-sample.hwpx",
    "package/catalog/forms/change-blank.hwpx",
    "package/catalog/forms/change-sample.hwpx",
    "package/catalog/forms/dispatch-blank.hwpx",
    "package/catalog/forms/dispatch-sample.hwpx",
    "package/catalog/forms/evaluation-blank.hwpx",
    "package/catalog/forms/evaluation-sample.hwpx",
    "package/catalog/forms/eventplan-blank.hwpx",
    "package/catalog/forms/eventplan-sample.hwpx",
    "package/catalog/forms/eventreport-blank.hwpx",
    "package/catalog/forms/eventreport-sample.hwpx",
    "package/catalog/forms/interim-blank.hwpx",
    "package/catalog/forms/interim-sample.hwpx",
    "package/catalog/forms/internal-blank.hwpx",
    "package/catalog/forms/internal-sample.hwpx",
    "package/catalog/forms/labnote-blank.hwpx",
    "package/catalog/forms/labnote-sample.hwpx",
    "package/catalog/forms/minutes-blank.hwpx",
    "package/catalog/forms/minutes-sample.hwpx",
    "package/catalog/forms/monthly-blank.hwpx",
    "package/catalog/forms/monthly-sample.hwpx",
    "package/catalog/forms/mouproposal-blank.hwpx",
    "package/catalog/forms/mouproposal-sample.hwpx",
    "package/catalog/forms/notice-blank.hwpx",
    "package/catalog/forms/notice-sample.hwpx",
    "package/catalog/forms/operation-blank.hwpx",
    "package/catalog/forms/operation-sample.hwpx",
    "package/catalog/forms/payment-blank.hwpx",
    "package/catalog/forms/payment-sample.hwpx",
    "package/catalog/forms/press-blank.hwpx",
    "package/catalog/forms/press-sample.hwpx",
    "package/catalog/forms/proposal-blank.hwpx",
    "package/catalog/forms/proposal-sample.hwpx",
    "package/catalog/forms/purchase-blank.hwpx",
    "package/catalog/forms/purchase-sample.hwpx",
    "package/catalog/forms/quarterly-blank.hwpx",
    "package/catalog/forms/quarterly-sample.hwpx",
    "package/catalog/forms/request-blank.hwpx",
    "package/catalog/forms/request-sample.hwpx",
    "package/catalog/forms/response-blank.hwpx",
    "package/catalog/forms/response-sample.hwpx",
    "package/catalog/forms/review-blank.hwpx",
    "package/catalog/forms/review-sample.hwpx",
    "package/catalog/forms/specification-blank.hwpx",
    "package/catalog/forms/specification-sample.hwpx",
    "package/catalog/forms/travel-blank.hwpx",
    "package/catalog/forms/travel-sample.hwpx",
    "package/catalog/forms/tripreport-blank.hwpx",
    "package/catalog/forms/tripreport-sample.hwpx",
    "package/catalog/forms/weekly-blank.hwpx",
    "package/catalog/forms/weekly-sample.hwpx",
    "package/catalog/forms/worknote-blank.hwpx",
    "package/catalog/forms/worknote-sample.hwpx",
    "package/catalog/manifest.json",
    "package/dist/index.cjs",
    "package/dist/index.cjs.map",
    "package/dist/index.d.cts",
    "package/dist/index.d.ts",
    "package/dist/index.js",
    "package/dist/index.js.map",
    "package/package.json",
    "package/schemas/document-spec-v1.schema.json",
    "package/schemas/document-spec-v2.schema.json",
    "package/schemas/template-data-v1.schema.json",
    "package/schemas/template-spec-v1.schema.json",
  ],
  react: [
    "package/LICENSE",
    "package/README.md",
    ...catalogChunks.flatMap(stem => ["js", "js.map", "cjs", "cjs.map"].map(ext => `package/dist/${stem}-<hash>.${ext}`)),
    "package/dist/index.cjs",
    "package/dist/index.cjs.map",
    "package/dist/index.css",
    "package/dist/index.css.map",
    "package/dist/index.d.cts",
    "package/dist/index.d.ts",
    "package/dist/index.js",
    "package/dist/index.js.map",
    "package/package.json",
  ],
  server: [
    "package/LICENSE",
    "package/README.md",
    "package/dist/chunk-<hash>.js",
    "package/dist/chunk-<hash>.js.map",
    "package/dist/index.cjs",
    "package/dist/index.cjs.map",
    "package/dist/index.d.cts",
    "package/dist/index.d.ts",
    "package/dist/index.js",
    "package/dist/index.js.map",
    "package/dist/next.cjs",
    "package/dist/next.cjs.map",
    "package/dist/next.d.cts",
    "package/dist/next.d.ts",
    "package/dist/next.js",
    "package/dist/next.js.map",
    "package/package.json",
  ],
};

// Checked before the version assertion so that a core still sitting at 0.0.0
// fails here, naming the range pnpm derived from it, rather than being masked
// by the lockstep check below. A packed range of ^0.0.0 is exactly what a
// PKG-04-after-PKG-03 ordering mistake produces.
for (const pkg of ["react", "server"]) {
  const manifest = packedManifest(tarballs[pkg]);
  const peer = manifest.peerDependencies?.["@hwp-editor/core"];
  const dev = manifest.devDependencies?.["@hwp-editor/core"];
  const dep = manifest.dependencies?.["@hwp-editor/core"];
  if (peer !== EXPECTED_PEER_RANGE) {
    throw new Error(
      `packed ${pkg} peerDependencies['@hwp-editor/core'] is ${peer}, ` +
        `want ${EXPECTED_PEER_RANGE}`,
    );
  }
  if (dev !== EXPECTED_VERSION) {
    throw new Error(
      `packed ${pkg} devDependencies['@hwp-editor/core'] is ${dev}, want ${EXPECTED_VERSION}`,
    );
  }
  if (dep !== undefined) {
    throw new Error(`packed ${pkg} still names @hwp-editor/core in dependencies: ${dep}`);
  }
}
console.log(
  `[assert] react and server declare core as a ${EXPECTED_PEER_RANGE} peer, never a dependency`,
);

// What the version leg of this loop does and does not cover, since
// EXPECTED_VERSION stopped being a literal.
//
// For react and server it can fail, and catches the defect worth catching:
// three manifests that have fallen out of lockstep, or a pack that shipped a
// version nobody wrote. For CORE it is a round trip - EXPECTED_VERSION is read
// from packages/core/package.json and compared against that same field after
// `pnpm pack` - so it only proves that packing does not rewrite the version.
//
// The property that went with the literal is that CI refuses to go green unless
// the packed artifacts carry the version a HUMAN reviewed. Nothing in this
// script asserts that any more, and nothing here can: the script has no
// independent notion of the intended version. That check now lives entirely in
// the release workflow, where `EXPECTED_VERSION` carries the pushed tag into
// scripts/check-publishable.mjs - and it is skipped when unset, by design, so
// that ci.yml's pull-request job stays green with no tag in scope. The literal
// is not coming back: it turned the `package` job red on every pull request
// opened while an RC bump sat in the tree [06-RESEARCH.md §5].
const versions = {};
for (const pkg of ["core", "react", "server"]) {
  const manifest = packedManifest(tarballs[pkg]);
  if (manifest.version !== EXPECTED_VERSION) {
    throw new Error(
      `packed @hwp-editor/${pkg} version is ${manifest.version}, want ${EXPECTED_VERSION}`,
    );
  }
  versions[pkg] = manifest.version;

  const files = packedFiles(tarballs[pkg]);
  for (const entry of ["package/LICENSE", "package/README.md"]) {
    if (!files.includes(entry)) {
      throw new Error(`${pkg} tarball is missing ${entry}; listing: ${files.join(", ")}`);
    }
  }
  const prefixes = pkg === "core" ? ["package/dist/", "package/schemas/"] : ["package/dist/"];
  for (const prefix of prefixes) {
    if (!files.some((f) => f.startsWith(prefix))) {
      throw new Error(`${pkg} tarball has no entry under ${prefix}; listing: ${files.join(", ")}`);
    }
  }

  assertTarballSurface(pkg, files, EXPECTED_TARBALL_FILES[pkg]);
}
if (new Set(Object.values(versions)).size !== 1) {
  throw new Error(`packed versions are not in lockstep: ${JSON.stringify(versions)}`);
}
console.log(
  `[assert] all three tarballs match the reviewed ${EXPECTED_VERSION} file allowlists`,
);

// A file count rather than parsed dependency-listing or peer-warning output,
// whose wording varies by package manager version and would break silently.
const CORE_MANIFEST_SUFFIX = join("@hwp-editor", "core", "package.json");
const countCoreCopies = (dir) => {
  let found = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found += countCoreCopies(path);
    else if (path.endsWith(CORE_MANIFEST_SUFFIX)) found += 1;
  }
  return found;
};
const copies = countCoreCopies(join(appDir, "node_modules"));
if (copies !== 1) {
  throw new Error(`scratch app resolved ${copies} copies of @hwp-editor/core, want exactly 1`);
}
console.log("[assert] exactly one copy of @hwp-editor/core resolved in the scratch app");

// ===========================================================================
rmSync(packDir, { recursive: true, force: true });
rmSync(appDir, { recursive: true, force: true });
rmSync(coreOnlyDir, { recursive: true, force: true });
console.log("\nsmoke-consumer PASSED");
