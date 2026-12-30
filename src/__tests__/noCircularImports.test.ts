import ts from "typescript";
import { describe, expect, it } from "vitest";

interface FsLike {
  readdirSync(p: string, opts: { withFileTypes: true }): Array<{
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
  }>;
  readFileSync(p: string, enc: string): string;
}

interface PathLike {
  join(...parts: string[]): string;
  resolve(...parts: string[]): string;
  dirname(p: string): string;
  relative(from: string, to: string): string;
}

function walkTsFiles(fs: FsLike, path: PathLike, dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(fs, path, fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function resolveRelativeImport(
  path: PathLike,
  fromFile: string,
  specifier: string,
  fileSet: ReadonlySet<string>,
): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [base, `${base}.ts`, path.join(base, "index.ts")];
  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

function extractStaticImports(
  fs: FsLike,
  path: PathLike,
  filePath: string,
  fileSet: ReadonlySet<string>,
): string[] {
  const content = fs.readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, false);
  const targets: string[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const target = resolveRelativeImport(path, filePath, node.moduleSpecifier.text, fileSet);
      if (target) targets.push(target);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const target = resolveRelativeImport(path, filePath, node.moduleSpecifier.text, fileSet);
      if (target) targets.push(target);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return targets;
}

function findCircularSccs(nodes: readonly string[], adj: ReadonlyMap<string, readonly string[]>): string[][] {
  let nextIndex = 0;
  const index = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const circularSccs: string[][] = [];

  const strongConnect = (v: string): void => {
    index.set(v, nextIndex);
    lowlink.set(v, nextIndex);
    nextIndex++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!index.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, index.get(w)!));
      }
    }

    if (lowlink.get(v) === index.get(v)) {
      const scc: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      if (scc.length >= 2) {
        circularSccs.push(scc.sort());
      } else if (scc.length === 1 && (adj.get(scc[0]!) ?? []).includes(scc[0]!)) {
        circularSccs.push(scc);
      }
    }
  };

  for (const node of nodes) {
    if (!index.has(node)) strongConnect(node);
  }
  return circularSccs;
}

describe("ARCH-06: static TypeScript dependency graph", () => {
  it("contains zero circular strongly connected components across src/**/*.ts (including type imports)", async () => {
    const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as FsLike;
    const path = (await import(/* @vite-ignore */ ["node", "path"].join(":"))) as PathLike;
    const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
    const srcRoot = path.resolve(cwd, "src");
    const files = walkTsFiles(fs, path, srcRoot);
    expect(files.length).toBeGreaterThan(50);

    const fileSet = new Set(files);
    const adj = new Map<string, string[]>();
    for (const file of files) {
      adj.set(file, extractStaticImports(fs, path, file, fileSet));
    }

    const sccs = findCircularSccs(files, adj).map((scc) =>
      scc.map((p) => path.relative(srcRoot, p).replace(/\\/g, "/")),
    );
    expect(sccs).toEqual([]);
  });
});
