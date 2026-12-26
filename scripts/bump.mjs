import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const registry = "https://registry.npmjs.org";
const packages = new Map([["turno", "turno-cli"], ["turno-browser", "turno-browser"]]);

async function get(url) {
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

export async function bump(source, pkg, { name, version, dist }, download = get) {
  if (name !== pkg) throw new Error(`Registry document is for ${JSON.stringify(name)}, expected ${pkg}`);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Unexpected version");
  const prefix = `${registry}/${pkg}/-/${pkg}-`;
  const pair = /^  url "([^"]+)"\n  sha256 "[a-f0-9]{64}"$/m;
  const current = source.match(pair)?.[1];
  if (!current?.startsWith(prefix)) throw new Error("Unexpected formula");
  const url = `${prefix}${version}.tgz`;
  if (current === url) return source;

  const archive = await download(url);
  const digest = (algorithm, encoding) => createHash(algorithm).update(archive).digest(encoding);
  if (dist.integrity !== "sha512-" + digest("sha512", "base64")) {
    throw new Error("Archive integrity mismatch");
  }
  return source.replace(pair, `  url "${url}"\n  sha256 "${digest("sha256", "hex")}"`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const name = process.argv[2];
  const pkg = packages.get(name);
  if (!pkg) throw new Error("Unknown formula");
  const file = `Formula/${name}.rb`;
  const source = await readFile(file, "utf8");
  const latest = JSON.parse(await get(`${registry}/${pkg}/latest`));
  const next = await bump(source, pkg, latest);
  if (next !== source) {
    await writeFile(file, next);
    console.log(latest.version);
  }
}
