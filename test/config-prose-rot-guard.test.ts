/**
 * @file test/config-prose-rot-guard.test.ts
 * @description Every path a tracked configuration file declares still resolves,
 * so a config that names a deleted file fails loudly instead of waiting for the
 * next manual audit.
 *
 * WHY THIS EXISTS. Each of these was found by hand, one audit at a time:
 * `.fallowrc.json` had 17 of 18 `ignoreExports` entries pointing at files that
 * do not exist; `tsconfig.json` carried alias groups aimed at a deleted
 * directory; and `contract-cordination.json` carried 16 dead `sharedPaths`. None
 * of it was caught by a gate, because no gate resolved those declarations
 * against the tree.
 *
 * THE RULE THIS TEST OBEYS ITSELF: it DERIVES truth and never bakes it. Every
 * assertion reads the config in question and asks the filesystem whether what it
 * names still exists. There is no expected path list, no expected count, and
 * nothing to edit here when the repository grows or shrinks.
 *
 * Each guard is proved twice: once against the real repository, and once against
 * a planted defect fed straight to the same finder, so a guard that quietly
 * degraded into "always returns []" fails instead of passing.
 *
 * SCOPE — what this guard does NOT cover. It proves a name resolves, not that it
 * resolves to the right thing: an alias aimed at the wrong existing file passes.
 * It reads no documentation, because documentation is consult-only in this
 * repository: prose drift is a reader's problem, never a failing check.
 *
 * READER — configs are read the way TypeScript reads them, never with a strict
 * `JSON.parse`. A `tsconfig*.json` may carry comments and trailing commas, and
 * `tsconfig.foundation-strict.json` carries a block comment that is the reason the
 * file exists; a strict parser rejects a file the format calls valid, so the guard
 * died instead of checking. `ts.readConfigFile` is TypeScript's own reader (the one
 * `tsc -p` uses), and it is paired with an explicit rethrow of the diagnostic it
 * RETURNS rather than throws: ignoring that error would turn a malformed config
 * into an empty one, which is a guard that reports green while covering nothing.
 *
 * Unit tier: file reads, JSONC config parsing and one directory walk. No child process,
 * no git, no database, no network.
 */
import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** Repository root, resolved from this file's location so the walk is cwd-independent. */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Directory names the walk never descends into. `node_modules` and `.worktrees`
 * are mandatory: neither is this repository's content, and a sibling worktree
 * holds a second copy of every path this test asserts about.
 */
const SKIPPED_TREES = new Set(["node_modules", ".git", "dist", ".worktrees", ".llmwiki", "coverage", ".fallow", "baselines"]);

/** Only configs with this basename shape declare compiler options a consumer resolves. */
const TSCONFIG_NAME = /^tsconfig.*\.json$/;

/** The slice of `.fallowrc.json` this guard reads. */
interface FallowConfig {
  ignoreExports?: { file: string }[];
}

/** The slice of a `tsconfig*.json` this guard reads. */
interface TsConfigFile {
  compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
}

/** The slice of `contract-cordination.json` this guard reads. */
interface CoordinationContract {
  sharedPaths?: string[];
}

/** Answers "does this config-declared path exist?" for a finder under test. */
type Resolver = (target: string) => boolean;

/** Repository-relative POSIX paths of every file under `REPO_ROOT` the walk reaches. */
function listRepositoryFiles(): string[] {
  const found: string[] = [];
  collectFiles(REPO_ROOT, found);
  return found;
}

/** Depth-first file collection, skipping the trees that are not repository content. */
function collectFiles(directory: string, found: string[]): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIPPED_TREES.has(entry.name)) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) collectFiles(full, found);
    else found.push(path.relative(REPO_ROOT, full).split(path.sep).join("/"));
  }
}

/** Compile a repository-relative glob: `**` spans separators, `*` does not. */
function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*|\*/g, (run) => (run === "**" ? ".*" : "[^/]*"));
  return new RegExp(`^${escaped}$`);
}

/**
 * A resolver backed by the real filesystem: a wildcard target resolves when at
 * least one on-disk file matches it, and a literal target resolves when it
 * exists as a file or a directory.
 */
function filesystemResolver(files: readonly string[]): Resolver {
  return (target) => {
    const normalized = target.replace(/^\.\//, "").replace(/\/+$/, "");
    if (!normalized.includes("*")) return existsSync(path.join(REPO_ROOT, normalized));
    const matcher = globToRegExp(normalized);
    return files.some((file) => matcher.test(file));
  };
}

/**
 * Re-base a config-declared target onto the directory the TypeScript compiler
 * would use, which is the config's own directory unless it declares a
 * `compilerOptions.baseUrl` — in which case `paths` are resolved against
 * `baseUrl`, itself relative to the config file. Resolving against the
 * repository root instead would check a nested config such as
 * `packages/llmwiki-kg/ts/tsconfig.json` against paths it never meant, and a
 * root-level file with the same tail would make a dead alias look alive.
 */
function resolveAgainst(configPath: string, baseUrl: string | undefined, target: string): string {
  const origin = path.posix.join(path.posix.dirname(configPath), baseUrl ?? ".");
  return origin === "." ? target : path.posix.join(origin, target);
}

/** How a TypeScript diagnostic is rendered here: its own file, line, code and message. */
const DIAGNOSTIC_HOST: ts.FormatDiagnosticsHost = {
  getCanonicalFileName: (file) => file,
  getCurrentDirectory: () => REPO_ROOT,
  getNewLine: () => "\n",
};

/**
 * Read one config file from an absolute path, tolerating the JSONC TypeScript permits.
 *
 * Comments and trailing commas are part of the tsconfig format — `tsc -p` accepts
 * them — so the reader is `ts.readConfigFile`, not `JSON.parse`. No hand-written
 * comment stripper and no `/,(\s*[}\]])/` replacement: either one corrupts a string
 * whose text merely looks like a comment or a glob such as `"./src/{a,b}/*.ts"`.
 *
 * `ts.readConfigFile` does NOT throw on a bad file; it returns `{ error }` with an
 * empty config. The error is rethrown here because the alternative is silent: a
 * malformed config would parse as `{}`, every finder below would walk nothing, and
 * this file would report green over a guard that had stopped covering anything.
 * @param absolutePath - Absolute path of the file to read.
 */
function readJsoncFile<T>(absolutePath: string): T {
  const loaded = ts.readConfigFile(absolutePath, ts.sys.readFile);
  if (loaded.error) throw new Error(ts.formatDiagnostic(loaded.error, DIAGNOSTIC_HOST));
  return loaded.config as T;
}

/** Read and parse a repository-relative config file. */
function readRepositoryJson<T>(relative: string): T {
  return readJsoncFile<T>(path.join(REPO_ROOT, relative));
}

/** Every `ignoreExports[].file` in the fallow config that no longer exists. */
function findDeadIgnoreExports(config: FallowConfig, resolves: Resolver): string[] {
  return (config.ignoreExports ?? [])
    .map((entry) => entry.file)
    .filter((file) => !resolves(file))
    .map((file) => `.fallowrc.json ignoreExports[].file does not exist: ${file}`);
}

/** Every alias target a config declares that no longer resolves, with config, key and target named. */
function findDeadAliasTargets(configPath: string, config: TsConfigFile, resolves: Resolver): string[] {
  return Object.entries(config.compilerOptions?.paths ?? {}).flatMap(([alias, targets]) =>
    targets
      .filter((target) => !resolves(resolveAgainst(configPath, config.compilerOptions?.baseUrl, target)))
      .map((target) => `${configPath} compilerOptions.paths["${alias}"] target does not resolve: ${target}`),
  );
}

/**
 * Every `sharedPaths` entry that no longer exists.
 *
 * NO ALLOWLIST, ON PURPOSE. An allowlist is what turns this guard back into
 * prose: each entry is an exemption a future reader has to trust. Every entry in
 * the contract can exist by design, so none is exempt, and a future entry that
 * genuinely cannot exist should be argued for here in a comment before it is
 * excused.
 */
function findDeadSharedPaths(contract: CoordinationContract, resolves: Resolver): string[] {
  return (contract.sharedPaths ?? [])
    .filter((entry) => !resolves(entry))
    .map((entry) => `contract-cordination.json sharedPaths entry does not exist: ${entry}`);
}

describe("fallow ignoreExports guard", () => {
  it("every .fallowrc.json ignoreExports file exists", () => {
    const dead = findDeadIgnoreExports(readRepositoryJson<FallowConfig>(".fallowrc.json"), filesystemResolver(listRepositoryFiles()));
    expect(dead).toEqual([]);
  });

  it("the ignoreExports guard reports a planted dead file by path", () => {
    const config: FallowConfig = { ignoreExports: [{ file: "packages/wiki/src/utils/output.ts" }, { file: "src/gone/deleted.ts" }] };
    expect(findDeadIgnoreExports(config, filesystemResolver(listRepositoryFiles()))).toEqual([
      ".fallowrc.json ignoreExports[].file does not exist: src/gone/deleted.ts",
    ]);
  });

});

describe("tsconfig alias target guard", () => {
  it("every tsconfig that declares compilerOptions.paths resolves all of its targets", () => {
    const files = listRepositoryFiles();
    const resolves = filesystemResolver(files);
    const dead = files
      .filter((file) => TSCONFIG_NAME.test(path.posix.basename(file)))
      .flatMap((file) => findDeadAliasTargets(file, readRepositoryJson<TsConfigFile>(file), resolves));
    expect(dead).toEqual([]);
  });

  it("the alias guard reports a planted dead target with config, key and target, and resolves wildcards", () => {
    const config: TsConfigFile = { compilerOptions: { paths: { "gone-alias": ["./src/deleted/*"], "live-alias": ["./packages/wiki/src/utils/*.ts"] } } };
    expect(findDeadAliasTargets("tsconfig.json", config, filesystemResolver(listRepositoryFiles()))).toEqual([
      'tsconfig.json compilerOptions.paths["gone-alias"] target does not resolve: ./src/deleted/*',
    ]);
  });

  it("the alias guard resolves a nested config's targets against that config's own directory", () => {
    // The discriminator: `./src/server.ts` exists inside
    // `packages/llmwiki-kg/ts/` and does not exist at the repository root, so a
    // root-relative resolver reports it dead and a config-relative one does not.
    // The ghost target fails under both readings, proving the finder still runs.
    const config: TsConfigFile = { compilerOptions: { paths: { nested: ["./src/server.ts"], ghost: ["./src/does-not-exist.ts"] } } };
    expect(findDeadAliasTargets("packages/llmwiki-kg/ts/tsconfig.json", config, filesystemResolver(listRepositoryFiles()))).toEqual([
      'packages/llmwiki-kg/ts/tsconfig.json compilerOptions.paths["ghost"] target does not resolve: ./src/does-not-exist.ts',
    ]);
  });

  it("the alias guard resolves a declared baseUrl instead of the config directory", () => {
    // TypeScript resolves `paths` against `baseUrl` when a config declares one,
    // so a guard that ignored it would report a live alias dead and invite
    // somebody to "fix" the guard by weakening it. THE DISCRIMINATOR IS CHECKED
    // AGAINST THE REAL TREE, NOT ASSERTED FROM MEMORY: the target must exist
    // under `baseUrl` and must not exist relative to the config's directory, so
    // the two resolutions disagree. If that ever stops being true this test
    // fails loudly instead of decaying into a guard that proves nothing.
    const configPath = "tsconfig.json";
    const baseUrl = "./packages/wiki/src/utils";
    const target = "./output.ts";
    expect(existsSync(path.join(REPO_ROOT, "packages/wiki/src/utils/output.ts")), "discriminator lost: the target is not on disk under baseUrl").toBe(true);
    expect(existsSync(path.join(REPO_ROOT, "output.ts")), "discriminator lost: the target now also exists relative to the config directory").toBe(false);
    const config: TsConfigFile = { compilerOptions: { baseUrl, paths: { "from-base-url": [target], ghost: ["./does-not-exist.ts"] } } };
    expect(findDeadAliasTargets(configPath, config, filesystemResolver(listRepositoryFiles()))).toEqual([
      'tsconfig.json compilerOptions.paths["ghost"] target does not resolve: ./does-not-exist.ts',
    ]);
  });

});

describe("coordination sharedPaths guard", () => {
  it("every contract-cordination.json sharedPaths entry exists", () => {
    const dead = findDeadSharedPaths(readRepositoryJson<CoordinationContract>("contract-cordination.json"), filesystemResolver(listRepositoryFiles()));
    expect(dead).toEqual([]);
  });

  it("the sharedPaths guard reports a planted dead entry by path", () => {
    const contract: CoordinationContract = { sharedPaths: ["packages/wiki/src/utils/**", "src/ghost/**", "tsconfig*.json"] };
    expect(findDeadSharedPaths(contract, filesystemResolver(listRepositoryFiles()))).toEqual([
      "contract-cordination.json sharedPaths entry does not exist: src/ghost/**",
    ]);
  });

});

/**
 * A JSONC config carrying both trailing-comma shapes and both alias outcomes.
 *
 * Written as file bytes and read back through the reader on purpose: the claim under
 * test is that a config's comments and trailing commas survive the parse, and a plain
 * object literal would test the finder while saying nothing about the reader.
 */
const JSONC_FIXTURE = `{
  // A line comment: legal in the tsconfig format, fatal to a strict JSON.parse.
  "compilerOptions": {
    /* A block comment, which is the reason tsconfig.foundation-strict.json exists. */
    "paths": {
      "live-alias": ["./packages/wiki/src/utils/output.ts",],
      "gone-alias": ["./src/does-not-exist-at-all.ts"],
    },
  },
}
`;

/**
 * Write one fixture into a fresh directory outside the worktree, run `body` on it, remove it.
 * @param name - Basename the fixture is written under inside the temporary directory.
 * @param content - Exact bytes to write; the fixture's comments are part of the test.
 * @param body - Asserts against the fixture while its directory still exists.
 */
function withTempConfigFile(name: string, content: string, body: (file: string) => void): void {
  const root = mkdtempSync(path.join(os.tmpdir(), "config-prose-rot-"));
  try {
    const file = path.join(root, name);
    writeFileSync(file, content);
    body(file);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("the config reader tolerates the JSONC TypeScript permits", () => {
  it("still reports a dead alias in a config that carries comments and trailing commas", () => {
    withTempConfigFile("tsconfig.jsonc-fixture.json", JSONC_FIXTURE, (file) => {
      const config = readJsoncFile<TsConfigFile>(file);
      // `findDeadAliasTargets` takes the config's directory from this label and the resolver
      // is repository-rooted, so the fixture is checked under the root-level name it stands in
      // for. The message text is therefore that name, not the throwaway absolute path.
      const configPath = "tsconfig.jsonc-fixture.json";
      // Exactly one entry: the live alias resolved, so the finder really ran over the parsed
      // content, and the dead one was reported, so the tolerant reader swallowed nothing.
      expect(findDeadAliasTargets(configPath, config, filesystemResolver(listRepositoryFiles()))).toEqual([
        'tsconfig.jsonc-fixture.json compilerOptions.paths["gone-alias"] target does not resolve: ./src/does-not-exist-at-all.ts',
      ]);
    });
  });

  it("still throws on genuinely malformed JSON instead of reading it as an empty config", () => {
    // The pin on the error path: a reader that ignored it would return `{}` and leave this
    // whole file green while checking nothing.
    withTempConfigFile("tsconfig.broken.json", '{ "compilerOptions": { "paths": } }', (file) => {
      expect(() => readJsoncFile<TsConfigFile>(file)).toThrow(/tsconfig\.broken\.json.*error TS1109/u);
    });
  });

  it("keeps a brace-comma glob verbatim and tolerates a trailing comma after an array element", () => {
    // A hand-rolled `,(\s*[}\]])` replacement would turn this string into
    // `./packages/wiki/src/{a}/*.ts`; the real TypeScript reader leaves it untouched.
    // Only the parsed value is asserted here: a literal `{a,}` segment never resolves
    // under this guard's `*`-only glob, so the finder claim is not made on this alias.
    withTempConfigFile("tsconfig.glob.json", `{
  // The trailing comma after the array element is the tolerance under test.
  "compilerOptions": { "paths": { "glob": ["./packages/wiki/src/{a,}/*.ts",], }, },
}
`, (file) => {
      const config = readJsoncFile<TsConfigFile>(file);
      expect(config.compilerOptions?.paths?.["glob"]).toEqual(["./packages/wiki/src/{a,}/*.ts"]);
    });
  });
});

describe("guards are not silently vacuous", () => {
  it("every config guard derives a non-empty collection from the real repository", () => {
    // A finder that falls back to `?? []` passes forever if a future commit
    // renames the key it reads: the guard stops checking and CI stays green.
    // Derived, never baked: each assertion only asserts that the collection the
    // guard walks is non-empty, with no path, alias or count written down here.
    const discovered = listRepositoryFiles().filter((file) => TSCONFIG_NAME.test(path.posix.basename(file)));
    const ignoreExports = readRepositoryJson<FallowConfig>(".fallowrc.json").ignoreExports ?? [];
    expect(ignoreExports.length, ".fallowrc.json ignoreExports is empty: the ignoreExports guard would check nothing").toBeGreaterThan(0);
    const sharedPaths = readRepositoryJson<CoordinationContract>("contract-cordination.json").sharedPaths ?? [];
    expect(sharedPaths.length, "contract-cordination.json sharedPaths is empty: the sharedPaths guard would check nothing").toBeGreaterThan(0);
    const declaringPaths = discovered.filter((file) => Object.keys(readRepositoryJson<TsConfigFile>(file).compilerOptions?.paths ?? {}).length > 0);
    expect(declaringPaths.length, `no tsconfig*.json declares compilerOptions.paths: the alias guard would check nothing (discovered: ${discovered.join(", ")})`).toBeGreaterThan(0);
  });

});

