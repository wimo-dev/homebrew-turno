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
    const notes = [];
    assert.equal(await bump(old, pkg, { name: pkg, version: "1.0.0" }, assert.fail, (line) => notes.push(line)), old);
    assert.deepEqual(notes, [`npm latest of ${pkg} is 1.0.0, not newer than the formula's 1.0.0: nothing to propose.`]);
  });
  test(`${pkg} proposes nothing when npm latest moves back to an older version`, async () => {
    for (const [formulaVersion, version] of [["1.0.0", "0.9.9"], ["1.0.10", "1.0.9"], ["10.0.0", "9.99.99"]]) {
      const notes = [];
      const source = formula(formulaVersion, "0".repeat(64));
      assert.equal(await bump(source, pkg, { name: pkg, version }, assert.fail, (line) => notes.push(line)), source);
      assert.deepEqual(notes, [`npm latest of ${pkg} is ${version}, not newer than the formula's ${formulaVersion}: nothing to propose.`]);
    }
  });
  test(`${pkg} compares versions as numbers, not as text`, async () => {
    const next = await bump(formula("1.0.9", "0".repeat(64)), pkg, { ...latest, version: "1.0.10" }, async () =>
      Buffer.from("archive"),
    );
    assert.equal(next, formula("1.0.10", hash("archive", "sha256", "hex")));
  });
  test(`${pkg} rejects corrupt archives and unexpected input`, async () => {
    await assert.rejects(bump(old, pkg, latest, async () => Buffer.from("bad")), /integrity/);
    for (const version of ["../bad", "1.0.1-beta.1", "0.9.0-rc.1", "1.0", "v1.0.1", "1.0.1 ", 101, undefined]) {
      await assert.rejects(bump(old, pkg, { ...latest, version }, assert.fail), /version/, String(version));
    }
    await assert.rejects(bump(formula("1.0.0-beta.1", "0".repeat(64)), pkg, latest, assert.fail), /formula/);
    await assert.rejects(bump("", pkg, latest, assert.fail), /formula/);
  });
  test(`${pkg} accepts only the exact sha512 integrity of the downloaded archive`, async () => {
    const right = latest.dist.integrity;
    const archive = async () => Buffer.from("archive");
    for (const dist of [
      undefined,
      {},
      { integrity: undefined },
      { integrity: "" },
      { integrity: "sha512-" },
      { integrity: right.slice(0, -4) },
      { integrity: `${right} ` },
      { integrity: ` ${right}` },
      { integrity: right.replace("sha512-", "sha1-") },
      { integrity: `sha1-abc ${right}` },
      { shasum: hash("archive", "sha1", "hex") },
    ])
      await assert.rejects(bump(old, pkg, { ...latest, dist }, archive), undefined, JSON.stringify(dist));
    assert.ok((await bump(old, pkg, latest, archive)).includes(hash("archive", "sha256", "hex")));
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

test("the bump workflow has one job whose only steps are checkout, these tests and the tested step", () => {
  const text = readFileSync(join(root, ".github/workflows/bump.yml"), "utf8");
  const jobs = text.slice(text.indexOf("\njobs:\n"));
  assert.deepEqual(jobs.match(/^ {2}[a-z][\w-]*:$/gm), ["  bump:"]);
  assert.deepEqual(jobs.match(/^ {6}- .*$/gm), [
    "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
    "      - run: node --test scripts/bump.test.mjs",
    "      - name: Propose the latest release",
  ]);
  // No step is conditional (an `if: failure()` step would run after a refused archive), and every
  // run block uses bash -eo pipefail, as the step's tests do.
  assert.doesNotMatch(text, /^\s*(?:- )?if:/m);
  assert.match(jobs, /^ {4}defaults:\n {6}run:\n {8}shell: bash(?: #.*)?$/m);
  assert.doesNotMatch(text, /^\s*shell:(?! bash(?: #.*)?$)/m);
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
 * Run the step as Actions does (`shell: bash`, so bash -eo pipefail) on a fresh clone of this tap's main, against a local
 * origin, the fake gh and the fake registry, `times` times in a row. `branches` start on origin at
 * main, `stale` ones at an older main whose formulas differ. Returns the last run's exit status
 * and output, every gh call, origin's branches and main's commit before the first run.
 */
function runStep(t, formula, { archive = "archive", version = "999.0.0", prs = [], branches = [], stale = [], times = 1 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bump-step-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
  const origin = join(dir, "origin.git");
  const seed = join(dir, "seed");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  mkdirSync(seed);
  const copy = () => {
    for (const folder of ["Formula", "scripts"]) cpSync(join(root, folder), join(seed, folder), { recursive: true });
  };
  const commit = (message) => {
    git(seed, "add", ".");
    git(seed, "-c", "user.name=tap", "-c", "user.email=tap@example.com", "commit", "-q", "-m", message);
    return git(seed, "rev-parse", "HEAD").trim();
  };
  git(seed, "init", "-q", "-b", "main");
  copy();
  let older;
  if (stale.length) {
    for (const name of Object.keys(formulas)) {
      const file = join(seed, "Formula", `${name}.rb`);
      writeFileSync(file, readFileSync(file, "utf8") + "# from an older main\n");
    }
    older = commit("older main");
    copy();
  }
  const main = commit("main");
  git(seed, "remote", "add", "origin", origin);
  git(seed, "push", "-q", "origin", "main",
    ...branches.map((branch) => `main:refs/heads/${branch}`),
    ...stale.map((branch) => `${older}:refs/heads/${branch}`));

  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "gh"), fakeGh);
  chmodSync(join(dir, "bin", "gh"), 0o755);
  writeFileSync(join(dir, "fetch.mjs"), fakeFetch);
  writeFileSync(join(dir, "step.sh"), stepScript());
  const log = join(dir, "gh.log");
  writeFileSync(log, "");
  const pkg = formulas[formula];
  const document = { name: pkg, version, dist: { integrity: integrity("archive") } };
  const routes = {
    [`${registry}/${pkg}/latest`]: Buffer.from(JSON.stringify(document)).toString("base64"),
    [`${registry}/${pkg}/-/${pkg}-${version}.tgz`]: Buffer.from(archive).toString("base64"),
  };
  const heads = () => git(origin, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads");
  const runs = [];
  let result;
  let work;
  for (let i = 0; i < times; i++) {
    work = join(dir, `work-${i}`);
    git(dir, "clone", "-q", "-b", "main", origin, work);
    result = spawnSync("bash", ["-eo", "pipefail", join(dir, "step.sh")], {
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
    runs.push(Object.fromEntries(heads().split("\n").filter(Boolean).map((line) => line.split(" "))));
  }
  return {
    ...result,
    main,
    runs,
    gh: readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    branches: Object.keys(runs.at(-1)),
    formula: readFileSync(join(work, "Formula", `${formula}.rb`), "utf8"),
    show: (ref) => git(origin, "show", "--format=%an <%ae>%n%B", ref),
    git: (...args) => git(origin, ...args),
  };
}

/**
 * The guarantee on the pushed branch: against main, the only change is the bumped formula's file,
 * same mode, whose text is main's with the url and sha256 pair replaced.
 */
function assertOnlyUrlAndSha(step, formula, branch) {
  const path = `Formula/${formula}.rb`;
  assert.equal(step.git("diff", "--name-only", "main", branch).trim(), path);
  assert.equal(step.git("diff", "--summary", "main", branch).trim(), "");
  const pair = /^ {2}url "[^"]+"\n {2}sha256 "[a-f0-9]{64}"$/m;
  const before = step.git("show", `main:${path}`);
  const after = step.git("show", `${branch}:${path}`);
  const shown = after.match(pair)?.[0];
  assert.ok(shown && shown !== before.match(pair)?.[0], "the url and sha256 pair changes");
  assert.equal(after, before.replace(pair, shown));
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

  test(`guarantee: a new ${formula} version pushes a branch whose only change is the formula's url and sha256, opens its pull request and dispatches the checks`, (t) => {
    const step = runStep(t, formula);
    assert.equal(step.status, 0, step.stderr);
    const branch = `bump/${formula}-999.0.0`;
    assert.deepEqual(step.branches, [branch, "main"]);
    const commit = step.show(branch);
    const bot = "github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>";
    assert.ok(commit.startsWith(`${bot}\n${formula} 999.0.0\n\nSigned-off-by: ${bot}\n`), commit);
    assert.match(commit, /^\+ {2}url ".*-999\.0\.0\.tgz"$/m);
    assertOnlyUrlAndSha(step, formula, branch);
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

for (const formula of Object.keys(formulas)) {
  test(`npm latest moved back below the ${formula} formula proposes nothing and says so`, (t) => {
    const step = runStep(t, formula, { version: "0.0.1" });
    assert.equal(step.status, 0, step.stderr);
    assert.equal(step.stdout, "");
    assert.match(step.stderr, /^npm latest of \S+ is 0\.0\.1, not newer than the formula's \d+\.\d+\.\d+: nothing to propose\.$/m);
    assert.deepEqual(step.gh, []);
    assert.deepEqual(step.branches, ["main"]);
    assert.equal(step.formula, readFileSync(join(root, "Formula", `${formula}.rb`), "utf8"));
  });
}

for (const open of [false, true]) {
  test(`a bump branch left from an older main is built again on the current main (${open ? "open" : "no"} pull request)`, (t) => {
    const branch = "bump/turno-999.0.0";
    const prs = open ? [{ number: 60, state: "OPEN", headRefName: branch, isCrossRepository: false }] : [];
    const step = runStep(t, "turno", { prs, stale: [branch] });
    assert.equal(step.status, 0, step.stderr);
    assert.equal(step.runs[0].main, step.main, "main is never pushed");
    assert.equal(step.git("rev-parse", `${branch}^`).trim(), step.main);
    const formula = step.git("show", `${branch}:Formula/turno.rb`);
    assert.doesNotMatch(formula, /older main/);
    assert.equal(formula, step.formula);
    assert.match(formula, /^ {2}url ".*-999\.0\.0\.tgz"$/m);
    assert.equal(step.git("diff", "--name-only", "main", branch).trim(), "Formula/turno.rb");
    assertOnlyUrlAndSha(step, "turno", branch);
    const calls = step.gh.map((args) => args.slice(0, 2).join(" "));
    const create = open ? [] : ["pr create"];
    assert.deepEqual(calls, ["pr list", ...create, "pr list", "run list", "workflow run"]);
    const head = step.git("rev-parse", branch).trim();
    assert.deepEqual(step.gh.at(-2).slice(-6), ["--commit", head, "--json", "databaseId", "--jq", "length"]);
  });
}

test("runs on the same main and release push the same bump commit", (t) => {
  const branch = "bump/turno-999.0.0";
  const prs = [{ number: 60, state: "OPEN", headRefName: branch, isCrossRepository: false }];
  const step = runStep(t, "turno", { prs, times: 2 });
  assert.equal(step.status, 0, step.stderr);
  assert.ok(step.runs[0][branch]);
  assert.equal(step.runs[1][branch], step.runs[0][branch]);
  assert.equal(step.runs[1].main, step.main);
});

test("a superseded bump pull request's branch is deleted with it, and no other branch", (t) => {
  const pr = (number, headRefName, isCrossRepository = false) => ({ number, state: "OPEN", headRefName, isCrossRepository });
  const prs = [
    pr(50, "bump/turno-998.0.0"),
    pr(51, "bump/turno-browser-0.30.0"),
    pr(52, "bump/turno-1000.0.0"),
    pr(53, "bump/turno-997.0.0", true),
  ];
  const branches = [
    "bump/turno-998.0.0",
    "bump/turno-browser-0.30.0",
    "bump/turno-browser-0.1.0",
    "bump/turno-1000.0.0",
    "bump/turno-997.0.0",
    "bump/turno-996.0.0",
  ];
  const step = runStep(t, "turno", { prs, branches });
  assert.equal(step.status, 0, step.stderr);
  const closed = step.gh.filter((args) => args[0] === "pr" && args[1] === "close");
  assert.deepEqual(closed, [["pr", "close", "50", "--comment", "Superseded by #101 (turno 999.0.0)."]]);
  assert.deepEqual(step.branches.sort(), [
    "bump/turno-1000.0.0",
    "bump/turno-996.0.0",
    "bump/turno-997.0.0",
    "bump/turno-999.0.0",
    "bump/turno-browser-0.1.0",
    "bump/turno-browser-0.30.0",
    "main",
  ]);
  assert.equal(step.runs[0].main, step.main);
});
