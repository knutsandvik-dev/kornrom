// Kornrom LUT administrator: non-destructive hide/restore of imported LUTs.
// Only the visible select is filtered. Stored LUT files are never modified.
const KEY = "kornrom.hiddenLuts.v1";

export function readHiddenLuts(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function installLutAdmin(
  select: HTMLSelectElement,
  importButton: HTMLElement,
  onChanged?: () => void,
): void {
  let hidden = readHiddenLuts();
  const known = new Map<string, { text: string; builtin: boolean }>();
  const snapshot = () => {
    for (const option of Array.from(select.options)) {
      if (option.value && !known.has(option.value)) {
        known.set(option.value, { text: option.textContent ?? option.value, builtin: option.value.startsWith("builtin:") });
      }
    }
  };
  let processing = false;
  const apply = () => {
    if (processing) return;
    processing = true;
    try {
      snapshot();
      for (const opt of Array.from(select.options)) {
        // Keep selected entries visible to avoid silently changing a saved edit.
        if (hidden.has(opt.value) && opt.value !== select.value && !opt.value.startsWith("builtin:")) opt.remove();
      }
    } finally { processing = false; }
  };
  const observer = new MutationObserver(() => apply());
  if (!onChanged) {
    observer.observe(select, { childList: true });
    apply();
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "small";
  button.textContent = "Administrer LUT-er";
  button.title = "Skjul eller vis importerte LUT-er (filene beholdes)";
  importButton.after(button);
  button.addEventListener("click", () => {
    snapshot();
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "Administrer LUT-er");
    dialog.style.cssText = "max-width:min(560px,92vw);max-height:80vh;overflow:auto;padding:20px;border:1px solid #888;border-radius:10px;background:Canvas;color:CanvasText";
    const title = document.createElement("h2"); title.textContent = "Administrer LUT-er";
    const desc = document.createElement("p"); desc.textContent = "Fjern haken for å skjule en importert profil. Ingen filer slettes. Innebygde profiler kan ikke skjules.";
    const search = document.createElement("input"); search.type = "search"; search.placeholder = "Søk etter LUT";
    search.setAttribute("aria-label", "Søk etter LUT"); search.style.cssText = "width:100%;padding:8px;margin-bottom:12px";
    // KR_LUT_CATEGORY_V1: filter only; original LUT files are untouched.
    const category = document.createElement("select");
    category.setAttribute("aria-label", "Filtrer LUT-kategori");
    category.style.cssText = "width:100%;padding:8px;margin-bottom:12px";
    const categories = ["Alle", "Kodak", "Fujifilm", "Agfa", "Polaroid", "Svart-hvitt", "Andre"];
    for (const name of categories) { const opt = document.createElement("option"); opt.value = name; opt.textContent = name; category.append(opt); }
    const lutCategory = (name: string): string => {
      const n = name.toLowerCase();
      if (/kodak|portra|ektar|ektachrome|kodachrome|t.max|tri.x/.test(n)) return "Kodak";
      if (/fuji|velvia|provia|superia/.test(n)) return "Fujifilm";
      if (/agfa/.test(n)) return "Agfa";
      if (/polaroid|px.70|px.100/.test(n)) return "Polaroid";
      if (/bw[0-9]|black.?white|mono|ilford|delta|hp5/.test(n)) return "Svart-hvitt";
      return "Andre";
    };
    const list = document.createElement("div"); list.style.cssText = "max-height:45vh;overflow:auto;display:grid;gap:8px";
    const close = document.createElement("button"); close.type = "button"; close.textContent = "Ferdig";
    const redraw = () => {
      list.replaceChildren();
      for (const [id, item] of [...known].sort((a,b)=>a[1].text.localeCompare(b[1].text))) {
        if (!item.text.toLocaleLowerCase().includes(search.value.toLocaleLowerCase())) continue;
        if (category.value !== "Alle" && lutCategory(item.text) !== category.value) continue;
        const row = document.createElement("label"); row.style.cssText = "display:flex;align-items:center;gap:10px";
        const check = document.createElement("input"); check.type = "checkbox";
        check.checked = !hidden.has(id); check.disabled = item.builtin;
        check.addEventListener("change", () => {
          if (check.checked) hidden.delete(id); else hidden.add(id);
          try {
            localStorage.setItem(KEY, JSON.stringify([...hidden]));
          } catch {
            // Lagringskvote full eller utilgjengelig; behold endringen i denne økten.
          }
          if (onChanged) {
            onChanged();
            return;
          }
          // Rebuild from known entries; app's next setLuts refresh also remains filtered.
          observer.disconnect();
          const selected = select.value;
          for (const o of Array.from(select.options)) if (o.value && known.has(o.value)) o.remove();
          for (const [key, entry] of known) {
            if (hidden.has(key) && key !== selected) continue;
            const o = document.createElement("option"); o.value = key; o.textContent = entry.text; select.append(o);
          }
          select.value = selected;
          observer.observe(select, { childList: true });
        });
        row.append(check, document.createTextNode(item.text)); list.append(row);
      }
    };
    search.addEventListener("input", redraw);
    category.addEventListener("change", redraw);
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove());
    dialog.append(title, desc, search, category, list, close); document.body.append(dialog); redraw(); dialog.showModal();
  });
}
