import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { bump } from "./bump.mjs";

for (const pkg of ["turno-cli", "turno-browser"]) {
  const url = (v) => `https://registry.npmjs.org/${pkg}/-/${pkg}-${v}.tgz`;
  const formula = (v, hash) => `  url "${url(v)}"\n  sha256 "${hash}"\n  livecheck do\n`;
  const old = formula("1.0.0", "0".repeat(64));
  const digest = (algorithm, encoding) => createHash(algorithm).update("archive").digest(encoding);
  const dist = { integrity: "sha512-" + digest("sha512", "base64") };
  const latest = { version: "1.0.1", dist };
  test(`${pkg} updates only the archive and its computed digest`, async () => {
    const next = await bump(old, pkg, latest, async (link) => {
      assert.equal(link, url("1.0.1"));
      return Buffer.from("archive");
    });
    assert.equal(next, formula("1.0.1", digest("sha256", "hex")));
  });
  test(`${pkg} skips current versions without downloading`, async () => {
    assert.equal(await bump(old, pkg, { version: "1.0.0" }, assert.fail), old);
  });
  test(`${pkg} rejects corrupt archives and unexpected input`, async () => {
    await assert.rejects(bump(old, pkg, latest, async () => Buffer.from("bad")), /integrity/);
    await assert.rejects(bump(old, pkg, { version: "../bad" }, assert.fail), /version/);
    await assert.rejects(bump("", pkg, latest, assert.fail), /formula/);
  });
}
