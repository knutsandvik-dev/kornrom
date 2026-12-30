import ts from "typescript";
import { describe, expect, it } from "vitest";

interface FsLike {
  readFileSync(p: string, enc: string): string;
}

interface PathLike {
  resolve(...parts: string[]): string;
}

const LAZY_MAIN_MODULES = [
  "./layout/layoutModule",
  "./negative/negativeConverter",
  "./library/facesView",
  "./library/mapView",
  "./library/cullingDialog",
  "./library/slideshow",
  "./library/reviewMode",
  "./library/compareView",
  "./library/seriesPicker",
  "./develop/exportDialog",
] as const;

async function readWorkspaceFile(relPath: string): Promise<string> {
  const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as FsLike;
  const path = (await import(/* @vite-ignore */ ["node", "path"].join(":"))) as PathLike;
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return fs.readFileSync(path.resolve(cwd, relPath), "utf8");
}

function collectDynamicAndStaticImports(sourceText: string): {
  staticValueImports: Set<string>;
  dynamicImports: Set<string>;
} {
  const sf = ts.createSourceFile("src/main.ts", sourceText, ts.ScriptTarget.Latest, false);
  const staticValueImports = new Set<string>();
  const dynamicImports = new Set<string>();

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const isTypeOnly = Boolean(clause?.isTypeOnly);
      if (!isTypeOnly) {
        staticValueImports.add(node.moduleSpecifier.text);
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0]!)
    ) {
      dynamicImports.add(node.arguments[0]!.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  return { staticValueImports, dynamicImports };
}

describe("PERF-04: code splitting & lazy dynamic imports", () => {
  it("vite.config.ts splits negative/layout/import instead of merging all features into a catalog monolith", async () => {
    const viteConfigText = await readWorkspaceFile("vite.config.ts");

    expect(viteConfigText).not.toContain('"catalog"');
    expect(viteConfigText).not.toContain("'catalog'");
    expect(viteConfigText).toContain('"/src/layout/"');
    expect(viteConfigText).toContain('"/src/negative/"');
    expect(viteConfigText).toContain('"/src/import/"');
    expect(viteConfigText).not.toMatch(/\/src\/negative\/.*\|\|.*\/src\/library\//);
  });

  it("src/main.ts loads heavy on-demand modules via dynamic import() rather than static value imports", async () => {
    const mainText = await readWorkspaceFile("src/main.ts");
    const { staticValueImports, dynamicImports } = collectDynamicAndStaticImports(mainText);

    for (const specifier of LAZY_MAIN_MODULES) {
      expect(dynamicImports.has(specifier), `expected dynamic import(${specifier}) in src/main.ts`).toBe(true);
      expect(staticValueImports.has(specifier), `unexpected static value import of ${specifier} in src/main.ts`).toBe(false);
    }
  });
});
