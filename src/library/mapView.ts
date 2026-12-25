// Interactive zero-dependency Web Mercator photo map with clustering, manual GPS placement,
// and opt-in OpenStreetMap tiles (privacy-first: zero network calls until enabled).
import {
  clearFileGps,
  mapListPoints,
  mapScanExifGps,
  mapStats,
  setFileGps,
  thumbUrlById,
  type MapPhotoPoint,
} from "../api";
import { t } from "../i18n";
import "./mapView.css";

const OSM_PREF_KEY = "kornrom.map.osm.v1";
const TILE_SIZE = 256;

interface Cluster {
  x: number;
  y: number;
  lat: number;
  lon: number;
  items: MapPhotoPoint[];
}

function lonToWorldX(lon: number, zoom: number): number {
  return ((lon + 180) / 360) * TILE_SIZE * 2 ** zoom;
}

function latToWorldY(lat: number, zoom: number): number {
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat));
  const rad = (clamped * Math.PI) / 180;
  return (
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) *
    TILE_SIZE *
    2 ** zoom
  );
}

function worldXToLon(wx: number, zoom: number): number {
  const scale = TILE_SIZE * 2 ** zoom;
  const wrapped = ((wx % scale) + scale) % scale;
  return (wrapped / scale) * 360 - 180;
}

function worldYToLat(wy: number, zoom: number): number {
  const scale = TILE_SIZE * 2 ** zoom;
  const n = Math.PI - (2 * Math.PI * Math.max(0, Math.min(scale, wy))) / scale;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

let activeMapDlg: HTMLDialogElement | null = null;

export interface MapViewOptions {
  selectedIds: () => number[];
  onOpenPhoto: (fileId: number) => void;
}

export function openMapDialog(opts: MapViewOptions): void {
  if (activeMapDlg?.open) {
    activeMapDlg.focus();
    return;
  }

  let points: MapPhotoPoint[] = [];
  let selectedClusterItems: MapPhotoPoint[] = [];
  let centerLat = 60.5;
  let centerLon = 9.5;
  let zoom = 5;
  let placingMode = false;
  let scanning = false;
  let useOsm = false;
  try {
    useOsm = localStorage.getItem(OSM_PREF_KEY) === "1";
  } catch {
    useOsm = false;
  }

  const dlg = document.createElement("dialog");
  dlg.className = "kr-map-dlg";
  dlg.setAttribute("aria-label", t("map.title"));

  const head = document.createElement("div");
  head.className = "kr-map-head";
  const headLeft = document.createElement("div");
  headLeft.className = "kr-map-head-left";
  const h2 = document.createElement("h2");
  h2.textContent = t("map.title");
  const statsEl = document.createElement("span");
  statsEl.className = "kr-map-stats";
  headLeft.append(h2, statsEl);

  const headRight = document.createElement("div");
  headRight.className = "kr-map-head-right";
  const osmBtn = document.createElement("button");
  osmBtn.type = "button";
  osmBtn.className = "small";
  const scanBtn = document.createElement("button");
  scanBtn.type = "button";
  scanBtn.className = "small";
  scanBtn.textContent = t("map.scanExif");
  const fitBtn = document.createElement("button");
  fitBtn.type = "button";
  fitBtn.className = "small";
  fitBtn.textContent = t("map.fitAll");
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "small";
  closeBtn.textContent = t("help.close");
  headRight.append(osmBtn, scanBtn, fitBtn, closeBtn);
  head.append(headLeft, headRight);

  const body = document.createElement("div");
  body.className = "kr-map-body";

  const stage = document.createElement("div");
  stage.className = "kr-map-stage";
  const tilesLayer = document.createElement("div");
  tilesLayer.className = "kr-map-tiles";
  const canvas = document.createElement("canvas");
  canvas.className = "kr-map-canvas";
  const pinsLayer = document.createElement("div");
  pinsLayer.className = "kr-map-pins";

  const controls = document.createElement("div");
  controls.className = "kr-map-controls";
  const zoomInBtn = document.createElement("button");
  zoomInBtn.type = "button";
  zoomInBtn.textContent = "+";
  const zoomOutBtn = document.createElement("button");
  zoomOutBtn.type = "button";
  zoomOutBtn.textContent = "−";
  controls.append(zoomInBtn, zoomOutBtn);

  const coordsEl = document.createElement("div");
  coordsEl.className = "kr-map-coords";
  coordsEl.textContent = `${centerLat.toFixed(4)}, ${centerLon.toFixed(4)} · z${zoom}`;
  const attrEl = document.createElement("div");
  attrEl.className = "kr-map-osm-attr";
  attrEl.textContent = "© OpenStreetMap contributors";
  attrEl.hidden = !useOsm;

  stage.append(tilesLayer, canvas, pinsLayer, controls, coordsEl, attrEl);

  const side = document.createElement("aside");
  side.className = "kr-map-side";
  const sideTitle = document.createElement("h3");
  sideTitle.textContent = t("map.selectedTitle");

  const placeBox = document.createElement("div");
  placeBox.className = "kr-map-place-box";
  const placeInfo = document.createElement("p");
  placeInfo.className = "kr-map-empty";
  const placeBtn = document.createElement("button");
  placeBtn.type = "button";
  placeBtn.className = "small";
  const coordInput = document.createElement("input");
  coordInput.type = "text";
  coordInput.placeholder = "59.9139, 10.7522";
  const coordSaveBtn = document.createElement("button");
  coordSaveBtn.type = "button";
  coordSaveBtn.className = "small is-primary";
  coordSaveBtn.textContent = t("map.applyCoords");
  const clearGpsBtn = document.createElement("button");
  clearGpsBtn.type = "button";
  clearGpsBtn.className = "small";
  clearGpsBtn.textContent = t("map.clearGps");
  placeBox.append(placeInfo, placeBtn, coordInput, coordSaveBtn, clearGpsBtn);

  const photoGrid = document.createElement("div");
  photoGrid.className = "kr-map-photos";
  const emptySide = document.createElement("p");
  emptySide.className = "kr-map-empty";
  emptySide.textContent = t("map.clickPinHint");

  side.append(sideTitle, placeBox, photoGrid, emptySide);
  body.append(stage, side);
  dlg.append(head, body);

  const syncOsmBtn = (): void => {
    osmBtn.textContent = t("map.osmToggle");
    osmBtn.setAttribute("aria-pressed", String(useOsm));
    attrEl.hidden = !useOsm;
  };

  const syncPlaceBox = (): void => {
    const ids = opts.selectedIds();
    placeInfo.textContent = ids.length
      ? t("map.selectedCount", { n: ids.length })
      : t("map.noSelection");
    placeBtn.textContent = placingMode ? t("map.cancelPlace") : t("map.placeOnMap");
    placeBtn.setAttribute("aria-pressed", String(placingMode));
    placeBtn.disabled = ids.length === 0;
    coordSaveBtn.disabled = ids.length === 0;
    clearGpsBtn.disabled = ids.length === 0;
    stage.classList.toggle("is-placing", placingMode);
  };

  const renderSidePhotos = (): void => {
    emptySide.hidden = selectedClusterItems.length > 0;
    photoGrid.replaceChildren(
      ...selectedClusterItems.slice(0, 60).map((pt) => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "kr-map-photo";
        card.title = `${pt.fileName}\n${pt.lat.toFixed(5)}, ${pt.lon.toFixed(5)}`;
        const img = document.createElement("img");
        img.src = thumbUrlById(pt.id);
        img.loading = "lazy";
        img.alt = "";
        const label = document.createElement("span");
        label.textContent = pt.fileName;
        card.append(img, label);
        card.addEventListener("click", () => {
          dlg.close();
          opts.onOpenPhoto(pt.id);
        });
        return card;
      }),
    );
  };

  const drawGraticule = (w: number, h: number): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (useOsm) return;

    const cx = lonToWorldX(centerLon, zoom);
    const cy = latToWorldY(centerLat, zoom);
    const stepDeg = zoom <= 3 ? 30 : zoom <= 5 ? 10 : zoom <= 8 ? 2 : zoom <= 11 ? 0.5 : 0.1;

    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 1;
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillStyle = "rgba(180, 175, 165, 0.45)";

    const lonMin = Math.floor(worldXToLon(cx - w / 2, zoom) / stepDeg) * stepDeg;
    for (let lon = lonMin; lon <= lonMin + 360; lon += stepDeg) {
      const sx = lonToWorldX(lon, zoom) - cx + w / 2;
      if (sx < -2 || sx > w + 2) continue;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
      ctx.stroke();
      ctx.fillText(`${lon.toFixed(stepDeg < 1 ? 1 : 0)}°`, sx + 3, 12);
    }

    const latTop = worldYToLat(cy - h / 2, zoom);
    const latBot = worldYToLat(cy + h / 2, zoom);
    const latStart = Math.floor(latBot / stepDeg) * stepDeg;
    for (let lat = latStart; lat <= latTop + stepDeg; lat += stepDeg) {
      if (lat < -85 || lat > 85) continue;
      const sy = latToWorldY(lat, zoom) - cy + h / 2;
      if (sy < -2 || sy > h + 2) continue;
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
      ctx.stroke();
      ctx.fillText(`${lat.toFixed(stepDeg < 1 ? 1 : 0)}°`, 4, sy - 3);
    }
  };

  const renderMap = (): void => {
    const rect = stage.getBoundingClientRect();
    const w = Math.max(100, rect.width);
    const h = Math.max(100, rect.height);
    const cx = lonToWorldX(centerLon, zoom);
    const cy = latToWorldY(centerLat, zoom);
    coordsEl.textContent = `${centerLat.toFixed(4)}, ${centerLon.toFixed(4)} · z${zoom}`;

    drawGraticule(w, h);

    // Optional OpenStreetMap tiles (loaded ONLY when opted in)
    if (useOsm) {
      const maxTile = 2 ** zoom;
      const x0 = Math.floor((cx - w / 2) / TILE_SIZE);
      const x1 = Math.floor((cx + w / 2) / TILE_SIZE);
      const y0 = Math.max(0, Math.floor((cy - h / 2) / TILE_SIZE));
      const y1 = Math.min(maxTile - 1, Math.floor((cy + h / 2) / TILE_SIZE));
      const tileNodes: HTMLImageElement[] = [];
      for (let ty = y0; ty <= y1; ty++) {
        for (let tx = x0; tx <= x1; tx++) {
          const wrapX = ((tx % maxTile) + maxTile) % maxTile;
          const img = document.createElement("img");
          img.className = "kr-map-tile";
          img.style.left = `${Math.round(tx * TILE_SIZE - cx + w / 2)}px`;
          img.style.top = `${Math.round(ty * TILE_SIZE - cy + h / 2)}px`;
          img.src = `https://tile.openstreetmap.org/${zoom}/${wrapX}/${ty}.png`;
          img.decoding = "async";
          img.alt = "";
          tileNodes.push(img);
        }
      }
      tilesLayer.replaceChildren(...tileNodes);
    } else {
      tilesLayer.replaceChildren();
    }

    // Fast greedy pixel clustering (42px radius)
    const clusters: Cluster[] = [];
    const radius2 = 42 * 42;
    for (const pt of points) {
      const sx = lonToWorldX(pt.lon, zoom) - cx + w / 2;
      const sy = latToWorldY(pt.lat, zoom) - cy + h / 2;
      if (sx < -48 || sx > w + 48 || sy < -48 || sy > h + 48) continue;
      let hit: Cluster | null = null;
      for (const c of clusters) {
        const dx = c.x - sx;
        const dy = c.y - sy;
        if (dx * dx + dy * dy <= radius2) {
          hit = c;
          break;
        }
      }
      if (hit) {
        const n = hit.items.length;
        hit.x = (hit.x * n + sx) / (n + 1);
        hit.y = (hit.y * n + sy) / (n + 1);
        hit.lat = (hit.lat * n + pt.lat) / (n + 1);
        hit.lon = (hit.lon * n + pt.lon) / (n + 1);
        hit.items.push(pt);
      } else {
        clusters.push({ x: sx, y: sy, lat: pt.lat, lon: pt.lon, items: [pt] });
      }
    }

    pinsLayer.replaceChildren(
      ...clusters.map((c) => {
        const b = document.createElement("button");
        b.type = "button";
        const single = c.items.length === 1;
        b.className = `kr-map-pin${single ? " is-single" : ""}`;
        b.style.left = `${Math.round(c.x)}px`;
        b.style.top = `${Math.round(c.y)}px`;
        b.textContent = single ? "" : String(c.items.length);
        b.title = single
          ? `${c.items[0].fileName} (${c.lat.toFixed(4)}, ${c.lon.toFixed(4)})`
          : `${c.items.length} bilder`;
        b.addEventListener("click", (ev) => {
          ev.stopPropagation();
          selectedClusterItems = c.items;
          renderSidePhotos();
          if (c.items.length > 1 && zoom < 13) {
            centerLat = c.lat;
            centerLon = c.lon;
            zoom = Math.min(18, zoom + 2);
            renderMap();
          }
        });
        return b;
      }),
    );
  };

  const fitAll = (): void => {
    if (!points.length) return;
    let minLat = 90;
    let maxLat = -90;
    let minLon = 180;
    let maxLon = -180;
    for (const p of points) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }
    centerLat = (minLat + maxLat) / 2;
    centerLon = (minLon + maxLon) / 2;
    const span = Math.max(maxLat - minLat, maxLon - minLon);
    zoom = span < 0.02 ? 14 : span < 0.2 ? 11 : span < 1 ? 8 : span < 5 ? 6 : span < 20 ? 4 : 2;
    renderMap();
  };

  const reloadData = async (autoFit = false): Promise<void> => {
    try {
      const [pts, st] = await Promise.all([mapListPoints(), mapStats()]);
      points = pts;
      statsEl.textContent = t("map.stats", { geo: st.geotaggedFiles, total: st.totalFiles });
      if (autoFit && points.length) fitAll();
      else renderMap();
    } catch {
      renderMap();
    }
  };

  // Panning & click-to-place GPS
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let startCx = 0;
  let startCy = 0;

  stage.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || (ev.target as HTMLElement).closest("button")) return;
    dragging = true;
    moved = false;
    startX = ev.clientX;
    startY = ev.clientY;
    startCx = lonToWorldX(centerLon, zoom);
    startCy = latToWorldY(centerLat, zoom);
    stage.setPointerCapture(ev.pointerId);
    if (!placingMode) stage.classList.add("is-dragging");
  });

  stage.addEventListener("pointermove", (ev) => {
    if (!dragging) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (Math.hypot(dx, dy) > 4) moved = true;
    if (!placingMode && moved) {
      centerLon = worldXToLon(startCx - dx, zoom);
      centerLat = worldYToLat(startCy - dy, zoom);
      renderMap();
    }
  });

  stage.addEventListener("pointerup", async (ev) => {
    if (!dragging) return;
    dragging = false;
    stage.classList.remove("is-dragging");
    if (placingMode && !moved) {
      const rect = stage.getBoundingClientRect();
      const cx = lonToWorldX(centerLon, zoom);
      const cy = latToWorldY(centerLat, zoom);
      const lat = worldYToLat(cy + (ev.clientY - rect.top - rect.height / 2), zoom);
      const lon = worldXToLon(cx + (ev.clientX - rect.left - rect.width / 2), zoom);
      const ids = opts.selectedIds();
      if (ids.length) {
        await setFileGps(ids, lat, lon).catch(() => {});
        placingMode = false;
        syncPlaceBox();
        await reloadData(false);
      }
    }
  });

  stage.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const nextZ = Math.max(2, Math.min(18, zoom + (ev.deltaY < 0 ? 1 : -1)));
    if (nextZ !== zoom) {
      zoom = nextZ;
      renderMap();
    }
  }, { passive: false });

  zoomInBtn.addEventListener("click", () => { zoom = Math.min(18, zoom + 1); renderMap(); });
  zoomOutBtn.addEventListener("click", () => { zoom = Math.max(2, zoom - 1); renderMap(); });
  fitBtn.addEventListener("click", fitAll);
  closeBtn.addEventListener("click", () => dlg.close());

  osmBtn.addEventListener("click", () => {
    useOsm = !useOsm;
    try { localStorage.setItem(OSM_PREF_KEY, useOsm ? "1" : "0"); } catch { /* ignore */ }
    syncOsmBtn();
    renderMap();
  });

  placeBtn.addEventListener("click", () => {
    placingMode = !placingMode;
    syncPlaceBox();
  });

  coordSaveBtn.addEventListener("click", async () => {
    const ids = opts.selectedIds();
    const m = coordInput.value.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
    if (!ids.length || !m) return;
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    try {
      await setFileGps(ids, lat, lon);
      centerLat = lat;
      centerLon = lon;
      zoom = Math.max(zoom, 11);
      await reloadData(false);
    } catch { /* ignore invalid */ }
  });

  clearGpsBtn.addEventListener("click", async () => {
    const ids = opts.selectedIds();
    if (!ids.length) return;
    await clearFileGps(ids).catch(() => {});
    selectedClusterItems = [];
    renderSidePhotos();
    await reloadData(false);
  });

  scanBtn.addEventListener("click", async () => {
    if (scanning) return;
    scanning = true;
    scanBtn.disabled = true;
    scanBtn.textContent = t("map.scanning");
    try {
      const res = await mapScanExifGps(1000);
      statsEl.textContent = t("map.scanResult", {
        found: res.found,
        scanned: res.scanned,
        remaining: res.remaining,
      });
      await reloadData(points.length === 0);
    } catch (err) {
      statsEl.textContent = String(err);
    } finally {
      scanning = false;
      scanBtn.disabled = false;
      scanBtn.textContent = t("map.scanExif");
    }
  });

  const ro = new ResizeObserver(() => renderMap());
  dlg.addEventListener("close", () => {
    ro.disconnect();
    dlg.remove();
    if (activeMapDlg === dlg) activeMapDlg = null;
  }, { once: true });

  document.body.append(dlg);
  activeMapDlg = dlg;
  syncOsmBtn();
  syncPlaceBox();
  dlg.showModal();
  ro.observe(stage);
  void reloadData(true);
}
