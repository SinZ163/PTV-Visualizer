import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { defineConfig, type Plugin, type ResolvedConfig } from "vite";
import solid from "@solidjs/vite-plugin";

/** The one file under dist/data that stays unhashed (nginx serves it with Cache-Control: no-cache). */
const ROOT_MANIFEST = "manifest.json";
const HASHED_NAME = /\.[0-9a-f]{8}\.[^.]+$/;

function contentHash(contents: Buffer | string): string {
  return createHash("sha256").update(contents).digest("hex").slice(0, 8);
}

/** "4.bin" + "1a2b3c4d" -> "4.1a2b3c4d.bin" */
function hashedName(name: string, hash: string): string {
  const ext = extname(name);
  return `${basename(name, ext)}.${hash}${ext}`;
}

function listFiles(dir: string, base = dir): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(path, base));
    else files.push(relative(base, path).split(sep).join("/"));
  }
  return files.sort();
}

/** Collects every string stored under a "file" key, at any depth. */
function collectFileRefs(value: unknown, refs: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((item) => collectFileRefs(item, refs));
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (key === "file" && typeof child === "string") refs.push(child);
      else collectFileRefs(child, refs);
    }
  }
  return refs;
}

/** Returns a copy of a JSON value with every "file" string mapped through `rename`. */
function rewriteFileRefs(value: unknown, rename: (file: string) => string): unknown {
  if (Array.isArray(value)) return value.map((item) => rewriteFileRefs(item, rename));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        key === "file" && typeof child === "string" ? rename(child) : rewriteFileRefs(child, rename),
      ]),
    );
  }
  return value;
}

/**
 * Turns dist/data into immutable-cacheable form after Vite copies public/ into dist/:
 *  - content-hashes every data file (<name>.<8-hex sha256>.<ext>),
 *  - rewrites the "file" references inside each nested index (stops/, shapes/ and
 *    trips/manifest.json) to the hashed leaf names, then hashes the rewritten index,
 *  - writes the hashed index paths into the unhashed dist/data/manifest.json.
 * public/data itself is never touched, so the dev server keeps serving unhashed names.
 */
function hashDataFiles(): Plugin {
  let config: ResolvedConfig;
  return {
    name: "ptv-hash-data-files",
    apply: "build",
    configResolved(resolved) {
      config = resolved;
    },
    closeBundle() {
      const dataDir = resolve(config.root, config.build.outDir, "data");
      if (!existsSync(dataDir)) {
        this.warn(`${dataDir} does not exist; skipping data hashing`);
        return;
      }
      const rootPath = join(dataDir, ROOT_MANIFEST);
      if (!existsSync(rootPath)) this.error(`${rootPath} is missing; public/data/manifest.json must exist`);
      const root = JSON.parse(readFileSync(rootPath, "utf8")) as Record<string, unknown>;

      // Index JSONs are the paths the root manifest points at (e.g. "stops/manifest.json").
      const indexPaths = new Set(
        Object.values(root).filter((v): v is string => typeof v === "string" && v.endsWith(".json")),
      );
      const allFiles = listFiles(dataDir).filter((file) => file !== ROOT_MANIFEST);
      for (const index of indexPaths) {
        if (!allFiles.includes(index)) this.error(`manifest.json references missing index ${index}`);
      }

      // 1. Hash every leaf file first.
      const hashedLeaf = new Map<string, string>(); // "stops/4.json" -> "stops/4.<hash>.json"
      for (const file of allFiles) {
        if (indexPaths.has(file)) continue;
        const hashed = join(dirname(file), hashedName(basename(file), contentHash(readFileSync(join(dataDir, file)))))
          .split(sep)
          .join("/");
        renameSync(join(dataDir, file), join(dataDir, hashed));
        hashedLeaf.set(file, hashed);
      }

      // 2. Rewrite each index's leaf references, then hash the rewritten index.
      const hashedIndex = new Map<string, string>();
      for (const index of indexPaths) {
        const indexDir = dirname(index);
        const json = JSON.parse(readFileSync(join(dataDir, index), "utf8"));
        const rewritten = rewriteFileRefs(json, (file) => {
          const target = hashedLeaf.get(join(indexDir, file).split(sep).join("/"));
          if (!target) this.error(`${index} references ${file}, which is not a data file in ${indexDir}/`);
          return basename(target!);
        });
        const contents = JSON.stringify(rewritten);
        const hashed = join(indexDir, hashedName(basename(index), contentHash(contents))).split(sep).join("/");
        rmSync(join(dataDir, index));
        writeFileSync(join(dataDir, hashed), contents);
        hashedIndex.set(index, hashed);
      }

      // 3. Point the unhashed root manifest at the hashed indexes.
      for (const [key, value] of Object.entries(root)) {
        if (typeof value === "string" && hashedIndex.has(value)) root[key] = hashedIndex.get(value);
      }
      writeFileSync(rootPath, JSON.stringify(root, null, 2) + "\n");

      // 4. Verify: only manifest.json is unhashed and every referenced file exists.
      const output = listFiles(dataDir);
      const unhashed = output.filter((file) => file !== ROOT_MANIFEST && !HASHED_NAME.test(file));
      if (unhashed.length) this.error(`unhashed files remain in dist/data: ${unhashed.join(", ")}`);
      const finalRoot = JSON.parse(readFileSync(rootPath, "utf8")) as Record<string, unknown>;
      const referenced = new Set<string>();
      for (const value of Object.values(finalRoot)) {
        if (typeof value !== "string" || !value.endsWith(".json")) continue;
        referenced.add(value);
        if (!existsSync(join(dataDir, value))) this.error(`manifest.json references missing ${value}`);
        const indexDir = dirname(value);
        for (const file of collectFileRefs(JSON.parse(readFileSync(join(dataDir, value), "utf8")))) {
          const target = join(indexDir, file).split(sep).join("/");
          referenced.add(target);
          if (!existsSync(join(dataDir, target))) this.error(`${value} references missing ${target}`);
        }
      }
      const orphans = output.filter((file) => file !== ROOT_MANIFEST && !referenced.has(file));
      const summary = `hashed ${output.length - 1} files in ${relative(config.root, dataDir)}/` +
        (orphans.length ? ` (${orphans.length} not referenced by any manifest: ${orphans.join(", ")})` : "");
      config.logger.info(`[ptv-hash-data-files] ${summary}`);
    },
  };
}

export default defineConfig({ plugins: [solid(), hashDataFiles()] });
