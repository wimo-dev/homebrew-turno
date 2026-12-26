import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bump } from "./bump.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const registry = "https://registry.npmjs.org";
const formulas = { turno: "turno-cli", "turno-browser": "turno-browser" };
const hash = (data, algorithm, encoding) => createHash(algorithm).update(data).digest(encoding);
const integrity = (data) => "sha512-" + hash(data, "sha512", "base64");

for (const pkg of Object.values(formulas)) {
  const url = (v) => `${registry}/${pkg}/-/${pkg}-${v}.tgz`;
  const formula = (v, digest) => `  url "${url(v)}"\n  sha256 "${digest}"\n  livecheck do\n`;
  const old = formula("1.0.0", "0".repeat(64));
  const latest = { name: pkg, version: "1.0.1", dist: { integrity: integrity("archive") } };
  test(`${pkg} updates only the archive and its computed digest`, async () => {
    const next = await bump(old, pkg, latest, async (link) => {
      assert.equal(link, url("1.0.1"));
      return Buffer.from("archive");
    });
    assert.equal(next, formula("1.0.1", hash("archive", "sha256", "hex")));
  });
  test(`${pkg} skips current versions without downloading`, async () => {
    assert.equal(await bump(old, pkg, { name: pkg, version: "1.0.0" }, assert.fail), old);
  });
  test(`${pkg} rejects corrupt archives and unexpected input`, async () => {
    await assert.rejects(bump(old, pkg, latest, async () => Buffer.from("bad")), /integrity/);
    await assert.rejects(bump(old, pkg, { ...latest, version: "../bad" }, assert.fail), /version/);
    await assert.rejects(bump("", pkg, latest, assert.fail), /formula/);
  });
  test(`${pkg} refuses a registry document for another package`, async () => {
    await assert.rejects(bump(old, pkg, { ...latest, name: `${pkg}-other` }, assert.fail), /expected/);
    await assert.rejects(bump(old, pkg, { ...latest, name: undefined }, assert.fail), /expected/);
    await assert.rejects(bump(old, pkg, { name: `${pkg}-other`, version: "1.0.0" }, assert.fail), /expected/);
  });
}

test("guarantee: the bump edits only the url and sha256 lines of each formula", async () => {
  for (const [name, pkg] of Object.entries(formulas)) {
    const source = readFileSync(join(root, "Formula", `${name}.rb`), "utf8");
    const url = `${registry}/${pkg}/-/${pkg}-999.0.0.tgz`;
    const latest = { name: pkg, version: "999.0.0", dist: { integrity: integrity("archive") } };
    const next = await bump(source, pkg, latest, async () => Buffer.from("archive"));
    const before = source.split("\n");
    const after = next.split("\n");
    assert.equal(after.length, before.length);
    const changed = before.flatMap((line, i) => (line === after[i] ? [] : [after[i]]));
    assert.deepEqual(changed, [`  url "${url}"`, `  sha256 "${hash("archive", "sha256", "hex")}"`], name);
  }
});

/** The shell of the "Propose the latest release" step, as bump.yml has it. */
function stepScript() {
  const lines = readFileSync(join(root, ".github/workflows/bump.yml"), "utf8").split("\n");
  const step = lines.findIndex((line) => line.trim() === "- name: Propose the latest release");
  const run = lines.findIndex((line, i) => i > step && line.trim() === "run: |");
  assert.ok(step >= 0 && run > step, "bump.yml has no run block for the step");
  const indent = lines[run + 1].search(/\S/);
  const body = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && line.search(/\S/) < indent) break;
    body.push(line.slice(indent));
  }
  return body.join("\n");
}

// A gh that records each call and answers from a list of pull requests and runs.
const fakeGh = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
const { log, prs, runs } = JSON.parse(process.env.FAKE_GH);
appendFileSync(log, JSON.stringify(args) + "\\n");
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const fields = (list) => list.map((item) => Object.fromEntries(flag("--json").split(",").map((k) => [k, item[k]])));
const out = (value) => {
  const text = JSON.stringify(value);
  const jq = flag("--jq");
  process.stdout.write(jq ? execFileSync("jq", ["-r", jq], { input: text }) : text + "\\n");
};
const states = { open: ["OPEN"], closed: ["CLOSED", "MERGED"], merged: ["MERGED"], all: ["OPEN", "CLOSED", "MERGED"] };
const call = args.slice(0, 2).join(" ");
if (call === "pr list") {
  const head = flag("--head");
  const wanted = states[flag("--state") ?? "open"];
  out(fields(prs.filter((p) => wanted.includes(p.state) && (head === undefined || p.headRefName === head))));
} else if (call === "pr create") {
  console.log("https://github.com/wimo-dev/homebrew-turno/pull/" + (Math.max(100, ...prs.map((p) => p.number)) + 1));
} else if (call === "run list") {
  out(fields(runs));
} else if (call !== "pr close" && call !== "workflow run") {
  console.error("fake gh: unexpected call: " + args.join(" "));
  process.exit(1);
}
`;

// A fetch that serves the registry document and the archive from FAKE_REGISTRY.
const fakeFetch = `const routes = JSON.parse(process.env.FAKE_REGISTRY);
globalThis.fetch = async (url) =>
  url in routes ? new Response(Buffer.from(routes[url], "base64")) : new Response("", { status: 404 });
`;

/**
 * Run the step as Actions does (bash -e) on a clone of this tap, against a local origin, the
 * fake gh and the fake registry. Returns its exit status, the gh calls and origin's branches.
 */
function runStep(t, formula, { archive = "archive", prs = [], branches = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bump-step-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
  const origin = join(dir, "origin.git");
  const work = join(dir, "work");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  mkdirSync(work);
  for (const folder of ["Formula", "scripts"]) cpSync(join(root, folder), join(work, folder), { recursive: true });
  git(work, "init", "-q", "-b", "main");
  git(work, "add", ".");
  git(work, "-c", "user.name=tap", "-c", "user.email=tap@example.com", "commit", "-q", "-m", "main");
  git(work, "remote", "add", "origin", origin);
  git(work, "push", "-q", "origin", "main", ...branches.map((branch) => `main:refs/heads/${branch}`));

  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "gh"), fakeGh);
  chmodSync(join(dir, "bin", "gh"), 0o755);
  writeFileSync(join(dir, "fetch.mjs"), fakeFetch);
  writeFileSync(join(dir, "step.sh"), stepScript());
  const log = join(dir, "gh.log");
  writeFileSync(log, "");
  const pkg = formulas[formula];
  const document = { name: pkg, version: "999.0.0", dist: { integrity: integrity("archive") } };
  const routes = {
    [`${registry}/${pkg}/latest`]: Buffer.from(JSON.stringify(document)).toString("base64"),
    [`${registry}/${pkg}/-/${pkg}-999.0.0.tgz`]: Buffer.from(archive).toString("base64"),
  };
  const result = spawnSync("bash", ["-e", join(dir, "step.sh")], {
    cwd: work,
    encoding: "utf8",
    env: {
      ...env,
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      FORMULA: formula,
      GH_TOKEN: "test",
      NODE_OPTIONS: `--import=${pathToFileURL(join(dir, "fetch.mjs"))}`,
      FAKE_GH: JSON.stringify({ log, prs, runs: [] }),
      FAKE_REGISTRY: JSON.stringify(routes),
    },
  });
  const heads = git(origin, "for-each-ref", "--format=%(refname:short)", "refs/heads");
  return {
    ...result,
    gh: readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    branches: heads.split("\n").filter(Boolean),
    formula: readFileSync(join(work, "Formula", `${formula}.rb`), "utf8"),
    show: (ref) => git(origin, "show", "--format=%an <%ae>%n%B", ref),
  };
}

for (const formula of Object.keys(formulas)) {
  test(`guarantee: a failed sha512 check opens no pull request and pushes no branch (${formula})`, (t) => {
    const step = runStep(t, formula, { archive: "corrupt" });
    assert.notEqual(step.status, 0);
    assert.match(step.stderr, /Archive integrity mismatch/);
    assert.deepEqual(step.gh, []);
    assert.deepEqual(step.branches, ["main"]);
    assert.equal(step.formula, readFileSync(join(root, "Formula", `${formula}.rb`), "utf8"));
  });

  test(`a new ${formula} version with no bump branch yet pushes one, opens its pull request and dispatches the checks`, (t) => {
    const step = runStep(t, formula);
    assert.equal(step.status, 0, step.stderr);
    const branch = `bump/${formula}-999.0.0`;
    assert.deepEqual(step.branches, [branch, "main"]);
    const commit = step.show(branch);
    const bot = "github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>";
    assert.ok(commit.startsWith(`${bot}\n${formula} 999.0.0\n\nSigned-off-by: ${bot}\n`), commit);
    assert.match(commit, /^\+ {2}url ".*-999\.0\.0\.tgz"$/m);
    const calls = step.gh.map((args) => args.slice(0, 2).join(" "));
    assert.deepEqual(calls, ["pr list", "pr create", "pr list", "run list", "workflow run"]);
    assert.deepEqual(step.gh[4], ["workflow", "run", "formula.yml", "--ref", branch]);
  });
}

test("a bump pull request closed without merging is not opened again", (t) => {
  const prs = [{ number: 41, state: "CLOSED", headRefName: "bump/turno-999.0.0", isCrossRepository: false }];
  const step = runStep(t, "turno", { prs, branches: ["bump/turno-999.0.0"] });
  assert.equal(step.status, 0, step.stderr);
  assert.match(step.stdout, /#41 proposed turno 999\.0\.0 and is closed/);
  assert.deepEqual(step.gh.map((args) => args.slice(0, 2).join(" ")), ["pr list"]);
  assert.deepEqual(step.branches, ["bump/turno-999.0.0", "main"]);
});

test("a newer version closes the older open bump pull requests of the same formula", (t) => {
  const pr = (number, headRefName, isCrossRepository = false) => ({ number, state: "OPEN", headRefName, isCrossRepository });
  const prs = [
    pr(50, "bump/turno-998.0.0"),
    pr(51, "bump/turno-browser-0.30.0"),
    pr(52, "bump/turno-1000.0.0"),
    pr(53, "bump/turno-997.0.0", true),
  ];
  const step = runStep(t, "turno", { prs });
  assert.equal(step.status, 0, step.stderr);
  const closed = step.gh.filter((args) => args[0] === "pr" && args[1] === "close");
  assert.deepEqual(closed, [["pr", "close", "50", "--comment", "Superseded by #101 (turno 999.0.0)."]]);
});
