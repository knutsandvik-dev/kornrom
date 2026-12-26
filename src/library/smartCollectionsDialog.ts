// Smarte samlinger: lagrede søkespørringer (f.eks. «iso:>3200 rating>=4 type:raw») i SQLite.
import { createSmartCollection, deleteSmartCollection, listSmartCollections, type SmartCollectionInfo } from "../api";
import { t } from "../i18n";
import { darkConfirm } from "../ui/darkDialogs";

export interface SmartCollectionsHost {
  currentQuery(): string;
  applyQuery(query: string): void;
  status(msg: string, isError?: boolean): void;
}

export async function openSmartCollectionsDialog(host: SmartCollectionsHost): Promise<void> {
  const dlg = document.createElement("dialog");
  dlg.className = "kr-lay-cat-dlg";
  dlg.setAttribute("aria-label", t("smart.title"));

  const head = document.createElement("div");
  head.className = "kr-lay-cat-head";
  const h3 = document.createElement("h3");
  h3.textContent = t("smart.title");
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "small";
  closeBtn.textContent = t("lay.close");
  closeBtn.addEventListener("click", () => dlg.close());
  head.append(h3, closeBtn);

  const saveRow = document.createElement("div");
  saveRow.className = "kr-lay-cat-save";
  const nameIn = document.createElement("input");
  nameIn.type = "text";
  nameIn.maxLength = 80;
  nameIn.placeholder = t("smart.namePh");
  const queryIn = document.createElement("input");
  queryIn.type = "text";
  queryIn.maxLength = 300;
  queryIn.placeholder = t("smart.queryPh");
  queryIn.value = host.currentQuery();
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "small";
  addBtn.textContent = t("smart.save");
  saveRow.append(nameIn, queryIn, addBtn);

  const msgEl = document.createElement("div");
  msgEl.className = "kr-lay-cat-msg";
  const listEl = document.createElement("div");
  listEl.className = "kr-lay-cat-list";

  const render = async (): Promise<void> => {
    try {
      const items: SmartCollectionInfo[] = await listSmartCollections();
      if (!items.length) {
        const empty = document.createElement("p");
        empty.className = "kr-lay-cat-empty";
        empty.textContent = t("smart.empty");
        listEl.replaceChildren(empty);
        return;
      }
      listEl.replaceChildren(
        ...items.map((item) => {
          const row = document.createElement("div");
          row.className = "kr-lay-cat-row";
          const meta = document.createElement("div");
          meta.className = "kr-lay-cat-meta";
          const nm = document.createElement("strong");
          nm.textContent = item.name;
          const sub = document.createElement("span");
          sub.textContent = item.query || "—";
          meta.append(nm, sub);
          const runBtn = document.createElement("button");
          runBtn.type = "button";
          runBtn.className = "small";
          runBtn.textContent = t("smart.apply");
          runBtn.addEventListener("click", () => {
            host.applyQuery(item.query);
            host.status(t("smart.applied", { name: item.name }));
            dlg.close();
          });
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "small";
          delBtn.textContent = t("lay.cat.delete");
          delBtn.addEventListener("click", async () => {
            const ok = await darkConfirm(t("smart.title"), t("smart.confirmDel", { name: item.name }), { danger: true });
            if (!ok) return;
            try {
              await deleteSmartCollection(item.id);
              await render();
            } catch (err) {
              msgEl.textContent = String(err);
            }
          });
          row.append(meta, runBtn, delBtn);
          return row;
        }),
      );
    } catch (err) {
      msgEl.textContent = String(err);
    }
  };

  addBtn.addEventListener("click", async () => {
    const name = nameIn.value.trim();
    const q = queryIn.value.trim();
    if (!name || !q) {
      msgEl.textContent = t("smart.needBoth");
      return;
    }
    try {
      await createSmartCollection(name, q);
      nameIn.value = "";
      msgEl.textContent = t("smart.saved", { name });
      await render();
    } catch (err) {
      msgEl.textContent = String(err);
    }
  });

  dlg.addEventListener("close", () => dlg.remove(), { once: true });
  dlg.append(head, saveRow, msgEl, listEl);
  document.body.append(dlg);
  dlg.showModal();
  await render();
}
