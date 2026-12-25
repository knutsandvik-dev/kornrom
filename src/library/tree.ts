// Mappetre for alle rotmapper. Bygges fra flat liste med mapper (relative stier med «/»).
import type { FolderInfo, RootInfo } from "../api";
import { intlLocale, t } from "../i18n";

export interface Selection {
  rootId: number;
  folder: string;
}

interface TreeNode {
  name: string;
  path: string;
  own: number;
  total: number;
  children: TreeNode[];
}

function buildTree(folders: FolderInfo[]): TreeNode {
  const root: TreeNode = { name: "", path: "", own: 0, total: 0, children: [] };
  const index = new Map<string, TreeNode>([["", root]]);

  const ensure = (path: string): TreeNode => {
    const existing = index.get(path);
    if (existing) return existing;
    const slash = path.lastIndexOf("/");
    const parent = ensure(slash === -1 ? "" : path.slice(0, slash));
    const node: TreeNode = { name: path.slice(slash + 1), path, own: 0, total: 0, children: [] };
    parent.children.push(node);
    index.set(path, node);
    return node;
  };

  for (const f of folders) ensure(f.folder).own = f.count;

  const sum = (node: TreeNode): number => {
    node.children.sort((a, b) => a.name.localeCompare(b.name, "nb", { numeric: true }));
    node.total = node.own + node.children.reduce((acc, child) => acc + sum(child), 0);
    return node.total;
  };
  sum(root);
  return root;
}

const key = (rootId: number, path: string): string => `${rootId}:${path}`;

export class LibraryTree {
  private roots: RootInfo[] = [];
  private trees = new Map<number, TreeNode>();
  private expanded = new Set<string>();
  private known = new Set<number>();
  private selected: Selection | null = null;
  private missing = new Map<string, number>();

  constructor(
    private readonly container: HTMLElement,
    private readonly onSelect: (selection: Selection) => void,
    private readonly onRootMenu: (root: RootInfo, x: number, y: number) => void,
    private readonly onFolderMenu?: (root: RootInfo, folder: string, x: number, y: number) => void,
  ) {
    container.addEventListener("click", (ev) => this.handleClick(ev));
    container.addEventListener("contextmenu", (ev) => this.handleContextMenu(ev));
    container.addEventListener("keydown", (ev) => {
      // Tastaturtilgang: Shift+F10 (Menu-tasten gir et vanlig contextmenu-event).
      if (ev.key === "F10" && ev.shiftKey) this.handleContextMenu(ev);
    });
  }

  /** Mapper som finnes for en rotmappe (brukes for å validere lagret valg). */
  hasFolder(rootId: number, folder: string): boolean {
    if (folder === "") return this.trees.has(rootId);
    const tree = this.trees.get(rootId);
    if (!tree) return false;
    let node: TreeNode | undefined = tree;
    for (const part of folder.split("/")) {
      node = node?.children.find((c) => c.name === part);
      if (!node) return false;
    }
    return true;
  }

  private handleContextMenu(ev: MouseEvent | KeyboardEvent): void {
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".tree-row");
    if (!row) return;
    const root = this.roots.find((r) => r.id === Number(row.dataset.root));
    if (!root) return;
    const isRoot = row.classList.contains("tree-root");
    const folder = row.dataset.folder ?? "";
    if (!isRoot && !this.onFolderMenu) return;
    ev.preventDefault();
    const pos = ev instanceof MouseEvent && ev.type === "contextmenu" && ev.clientX + ev.clientY > 0
      ? { x: ev.clientX, y: ev.clientY }
      : (() => { const rect = row.getBoundingClientRect(); return { x: rect.left + 24, y: rect.bottom }; })();
    if (isRoot) this.onRootMenu(root, pos.x, pos.y);
    else this.onFolderMenu?.(root, folder, pos.x, pos.y);
  }

  setData(roots: RootInfo[], folders: Map<number, FolderInfo[]>): void {
    this.roots = roots;
    this.trees = new Map(roots.map((r) => [r.id, buildTree(folders.get(r.id) ?? [])]));
    for (const r of roots) {
      if (!this.known.has(r.id)) {
        this.known.add(r.id);
        this.expanded.add(key(r.id, "")); // nye rotmapper vises utvidet
      }
    }
    this.render();
  }

  setSelected(selection: Selection | null): void {
    this.selected = selection;
    this.render();
  }

  setMissingFolders(counts: Map<string, number>): void {
    this.missing = counts;
    this.render();
  }

  private render(): void {
    const frag = document.createDocumentFragment();
    for (const root of this.roots) {
      const tree = this.trees.get(root.id);
      if (tree) this.renderNode(frag, root, tree, 0);
    }
    this.container.replaceChildren(frag);
  }

  private renderNode(target: DocumentFragment, root: RootInfo, node: TreeNode, depth: number): void {
    const isRoot = depth === 0;
    const k = key(root.id, node.path);
    const isExpanded = this.expanded.has(k);
    const isSelected = this.selected?.rootId === root.id && this.selected.folder === node.path;

    const row = document.createElement("div");
    row.className = "tree-row";
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-selected", String(isSelected));
    row.dataset.root = String(root.id);
    row.dataset.folder = node.path;
    row.style.paddingLeft = `${8 + depth * 14}px`;
    row.classList.toggle("tree-root", isRoot);
    if (isRoot) row.tabIndex = 0;
    row.classList.toggle("selected", isSelected);
    if (isRoot) {
      row.classList.toggle("offline", !root.online);
      if (!root.online) row.dataset.offlineLabel = t("tree.offlineTag");
      else delete row.dataset.offlineLabel;
      row.title = root.online
        ? t("tree.rootOnline", { path: root.path })
        : t("tree.rootOffline", { path: root.path });
    }

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "tree-toggle";
    if (node.children.length > 0) {
      toggle.dataset.toggle = k;
      toggle.textContent = isExpanded ? "▾" : "▸";
      toggle.setAttribute("aria-label", isExpanded ? t("tree.hideSub") : t("tree.showSub"));
      row.setAttribute("aria-expanded", String(isExpanded));
    } else {
      toggle.classList.add("empty");
      toggle.tabIndex = -1;
    }

    const name = document.createElement("span");
    name.className = "tree-name";
    name.textContent = isRoot ? root.name : node.name;

    const count = document.createElement("span");
    count.className = "tree-count";
    count.textContent = node.total.toLocaleString(intlLocale());

    const missingCount = this.missing.get(k) ?? 0;
    if (missingCount > 0) {
      const badge = document.createElement("span");
      badge.className = "tree-missing";
      badge.textContent = `! ${missingCount.toLocaleString(intlLocale())}`;
      badge.title = t("tree.missingTip", { n: missingCount });
      row.append(toggle, name, badge, count);
    } else {
      row.append(toggle, name, count);
    }
    target.append(row);

    if (isExpanded) {
      for (const child of node.children) this.renderNode(target, root, child, depth + 1);
    }
  }

  private handleClick(ev: MouseEvent): void {
    const target = ev.target as HTMLElement;
    const toggle = target.closest<HTMLButtonElement>(".tree-toggle");
    const toggleKey = toggle?.dataset.toggle;
    if (toggleKey) {
      if (this.expanded.has(toggleKey)) this.expanded.delete(toggleKey);
      else this.expanded.add(toggleKey);
      this.render();
      return;
    }
    const row = target.closest<HTMLElement>(".tree-row");
    if (!row) return;
    const selection: Selection = { rootId: Number(row.dataset.root), folder: row.dataset.folder ?? "" };
    this.selected = selection;
    this.render();
    this.onSelect(selection);
  }
}
