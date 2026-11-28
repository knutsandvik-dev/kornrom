import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

interface AppInfo {
  name: string;
  version: string;
  os: string;
  arch: string;
  libraw: string;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Mangler element #${id}`);
  return node as T;
}

function setStatus(text: string, isError = false): void {
  const status = el<HTMLSpanElement>("status");
  status.textContent = text;
  status.classList.toggle("error", isError);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function showAppInfo(): Promise<void> {
  try {
    const info = await invoke<AppInfo>("app_info");
    setStatus(`${info.name} ${info.version} · ${info.os}/${info.arch} · LibRaw ${info.libraw} · IPC OK`);
  } catch (err) {
    setStatus(`Klarte ikke å kontakte backend: ${errorText(err)}`, true);
  }
}

// Røyktest for tauri-plugin-dialog. Mappene lagres IKKE ennå – det kommer i trinn 3.
async function pickFolders(): Promise<void> {
  try {
    const result = await open({
      directory: true,
      multiple: true,
      title: "Velg bildemappe(r)",
    });
    if (result === null) {
      setStatus("Mappevalg avbrutt");
      return;
    }
    const paths = Array.isArray(result) ? result : [result];
    const list = el<HTMLUListElement>("picked");
    list.replaceChildren(
      ...paths.map((p) => {
        const li = document.createElement("li");
        li.textContent = p;
        return li;
      }),
    );
    setStatus(`${paths.length} mappe(r) valgt – mappevelger OK`);
  } catch (err) {
    setStatus(`Mappevelger feilet: ${errorText(err)}`, true);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  el<HTMLButtonElement>("pick-folder").addEventListener("click", () => {
    void pickFolders();
  });
  void showAppInfo();
});
