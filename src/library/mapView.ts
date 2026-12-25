// Interactive zero-dependency Web Mercator photo map with clustering, manual GPS placement,
// and opt-in OpenStreetMap tiles (privacy-first: zero network calls until enabled).
import { open } from "@tauri-apps/plugin-dialog";
import {
  clearFileGps,
  mapGeocodeSearch,
  mapImportGpx,
  mapListPoints,
  mapReverseGeocode,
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
  let gpxTrack: [number, number][] = [];
  let useOsm = true;
  try {
    useOsm = localStorage.getItem(OSM_PREF_KEY) !== "0";
  } catch {
    useOsm = true;
  }
  let tileErrorCount = 0;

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
  const gpxBtn = document.createElement("button");
  gpxBtn.type = "button";
  gpxBtn.className = "small";
  gpxBtn.textContent = t("map.importGpx");
  const fitBtn = document.createElement("button");
  fitBtn.type = "button";
  fitBtn.className = "small";
  fitBtn.textContent = t("map.fitAll");
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "small";
  closeBtn.textContent = t("help.close");
  headRight.append(osmBtn, scanBtn, gpxBtn, fitBtn, closeBtn);
  head.append(headLeft, headRight);

  const body = document.createElement("div");
  body.className = "kr-map-body";

  const stage = document.createElement("div");
  stage.className = "kr-map-stage";
  const tilesLayer = document.createElement("div");
  tilesLayer.className = "kr-map-tiles";
  const canvas = document.createElement("canvas");
  canvas.className = "kr-map-canvas";
  const trackCanvas = document.createElement("canvas");
  trackCanvas.className = "kr-map-track-canvas";
  const pinsLayer = document.createElement("div");
  pinsLayer.className = "kr-map-pins";
  const crosshairEl = document.createElement("div");
  crosshairEl.className = "kr-map-crosshair";
  crosshairEl.hidden = true;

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

  stage.append(canvas, tilesLayer, trackCanvas, pinsLayer, crosshairEl, controls, coordsEl, attrEl);

  const side = document.createElement("aside");
  side.className = "kr-map-side";
  const sideTitle = document.createElement("h3");
  sideTitle.textContent = t("map.selectedTitle");

  const placeBox = document.createElement("div");
  placeBox.className = "kr-map-place-box";
  const searchRow = document.createElement("div");
  searchRow.className = "kr-map-search-row";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.placeholder = t("map.searchPlace");
  const searchBtn = document.createElement("button");
  searchBtn.type = "button";
  searchBtn.className = "small";
  searchBtn.textContent = t("map.searchBtn");
  searchRow.append(searchInput, searchBtn);
  const searchResults = document.createElement("div");
  searchResults.className = "kr-map-search-results";

  const reverseBtn = document.createElement("button");
  reverseBtn.type = "button";
  reverseBtn.className = "small";
  reverseBtn.textContent = t("map.reverseBtn");
  const reverseLabel = document.createElement("p");
  reverseLabel.className = "kr-map-empty kr-map-rev-label";
  reverseLabel.hidden = true;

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
  placeBox.append(searchRow, searchResults, placeInfo, placeBtn, coordInput, coordSaveBtn, reverseBtn, reverseLabel, clearGpsBtn);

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

  const targetPhotoIds = (): number[] => {
    const sel = opts.selectedIds();
    if (sel.length > 0) return sel;
    return selectedClusterItems.map((p) => p.id);
  };

  let pickedBySearchOrPan = false;

  const syncPlaceBox = (): void => {
    const ids = targetPhotoIds();
    placeInfo.textContent = ids.length
      ? t("map.selectedCount", { n: ids.length })
      : t("map.noSelection");
    placeBtn.textContent = placingMode ? t("map.cancelPlace") : t("map.placeOnMap");
    placeBtn.setAttribute("aria-pressed", String(placingMode));
    placeBtn.disabled = ids.length === 0;
    coordSaveBtn.disabled = ids.length === 0;
    clearGpsBtn.disabled = ids.length === 0;
    stage.classList.toggle("is-placing", placingMode);
    crosshairEl.hidden = !placingMode && !pickedBySearchOrPan;
  };

  const applySavedFeedback = async (ids: number[], lat: number, lon: number): Promise<void> => {
    coordInput.value = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    centerLat = lat;
    centerLon = lon;
    pickedBySearchOrPan = false;
    await reloadData(false);
    const idSet = new Set(ids);
    selectedClusterItems = points.filter((p) => idSet.has(p.id));
    renderSidePhotos();
    syncPlaceBox();
    reverseLabel.hidden = false;
    reverseLabel.textContent = `✓ ${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    try {
      const hit = await mapReverseGeocode(lat, lon);
      reverseLabel.textContent = hit.offline
        ? `✓ ${t("map.reverseOffline", { name: hit.displayName })}`
        : `✓ ${hit.displayName}`;
    } catch { /* keep coordinate confirmation */ }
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

  // Built-in simplified vector coastlines (lon, lat) so the map is always readable immediately & offline.
  const LAND_POLYGONS: Array<Array<[number, number]>> = [
    // Scandinavia & Northern/Central/Western Europe
    [[-9,37],[-9,43],[-2,43],[0,49],[2,51],[4,52],[8,54],[8,57],[10.5,57.5],[12.5,55.5],[14,54],[19,54.5],[21,55],[24,57],[28,60],[22,60.5],[21,64],[25,65.5],[21,65.5],[18,62],[18.5,59],[16,56],[12.5,56],[11,59],[10.5,59.9],[9,58.8],[6,58],[5,60],[5,62],[8,63.5],[11,65],[15,68],[20,69.5],[26,71],[31,70],[33,69],[42,67],[50,68],[60,68],[62,55],[46,45],[40,44],[30,46],[28,41],[24,38],[20,39],[18,41],[16,38],[12,42],[9,44],[5,43],[0,39],[-5,36]],
    // Great Britain & Ireland
    [[-5.5,50],[1.5,51],[1.8,52.8],[-0.5,54.5],[-2,57.5],[-5,58.6],[-5.8,56],[-4.5,53.5],[-5,51.5]],
    [[-10,51.8],[-6,52.2],[-5.8,55],[-8,55.2],[-10,53.5]],
    // Iceland
    [[-24.5,64],[-19,63.4],[-14,64.8],[-14.5,66.2],[-18,66.2],[-23,66]],
    // North America
    [[-168,66],[-162,70],[-140,70],[-110,69],[-94,69],[-80,62],[-65,60],[-55,52],[-60,46],[-70,42],[-75,35],[-81,25],[-84,30],[-97,26],[-97,20],[-87,21],[-83,9],[-78,8],[-88,13],[-105,20],[-117,32],[-124,42],[-125,49],[-135,57],[-152,60],[-164,55]],
    // Greenland
    [[-52,60],[-42,60],[-20,70],[-18,81],[-45,83],[-68,78],[-56,70]],
    // South America
    [[-78,9],[-62,10],[-50,0],[-35,-6],[-38,-14],[-42,-23],[-54,-35],[-65,-42],[-68,-55],[-74,-50],[-72,-35],[-71,-18],[-81,-5]],
    // Africa
    [[-17,15],[-12,28],[-6,36],[10,37],[20,32],[32,31],[39,20],[44,12],[51,11],[41,-4],[40,-15],[34,-26],[26,-34],[18,-34],[14,-22],[12,-6],[8,4],[-8,5],[-17,15]],
    // Asia (simplified)
    [[30,41],[40,44],[50,40],[60,68],[85,73],[115,74],[145,71],[175,66],[162,55],[142,52],[135,43],[129,35],[121,31],[120,24],[110,20],[105,10],[100,13],[95,18],[88,22],[80,8],[72,22],[60,25],[48,30],[44,13],[36,28],[32,36]],
    // Japan
    [[130,31],[136,34],[141,38],[145,44],[140,42],[135,36],[130,33]],
    // Australia
    [[114,-22],[122,-17],[132,-12],[142,-11],[153,-28],[150,-37],[140,-38],[130,-32],[115,-34]],
  ];

  const REF_CITIES: Array<[string, number, number]> = [
    ["Oslo", 59.9139, 10.7522],
    ["Bergen", 60.3913, 5.3221],
    ["Trondheim", 63.4305, 10.3951],
    ["Tromsø", 69.6492, 18.9553],
    ["Stockholm", 59.3293, 18.0686],
    ["København", 55.6761, 12.5683],
    ["London", 51.5072, -0.1276],
    ["Paris", 48.8566, 2.3522],
    ["New York", 40.7128, -74.006],
    ["Tokyo", 35.6762, 139.6503],
  ];

  const drawGraticule = (w: number, h: number): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Deep darkroom ocean background
    ctx.fillStyle = "#13202c";
    ctx.fillRect(0, 0, w, h);

    const cx = lonToWorldX(centerLon, zoom);
    const cy = latToWorldY(centerLat, zoom);
    const worldW = TILE_SIZE * 2 ** zoom;

    // Landmass polygons (wrapped across anti-meridian)
    ctx.fillStyle = "#263139";
    ctx.strokeStyle = "rgba(210, 200, 180, 0.28)";
    ctx.lineWidth = 1;
    for (const shift of [-worldW, 0, worldW]) {
      for (const poly of LAND_POLYGONS) {
        if (poly.length < 3) continue;
        ctx.beginPath();
        let minX = Infinity;
        let maxX = -Infinity;
        for (let i = 0; i < poly.length; i++) {
          const sx = lonToWorldX(poly[i][0], zoom) + shift - cx + w / 2;
          const sy = latToWorldY(poly[i][1], zoom) - cy + h / 2;
          if (sx < minX) minX = sx;
          if (sx > maxX) maxX = sx;
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        if (maxX < -40 || minX > w + 40) continue;
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }

    // Subtle lat/lon graticule
    const stepDeg = zoom <= 3 ? 30 : zoom <= 5 ? 10 : zoom <= 8 ? 2 : zoom <= 11 ? 0.5 : 0.1;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 1;
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillStyle = "rgba(200, 196, 188, 0.45)";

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

    // Reference cities for orientation when offline or before OSM tiles finish loading
    ctx.font = "11px system-ui, -apple-system, sans-serif";
    for (const [name, lat, lon] of REF_CITIES) {
      const sx = lonToWorldX(lon, zoom) - cx + w / 2;
      const sy = latToWorldY(lat, zoom) - cy + h / 2;
      if (sx < -40 || sx > w + 40 || sy < -20 || sy > h + 20) continue;
      ctx.fillStyle = "rgba(217, 177, 110, 0.72)";
      ctx.beginPath();
      ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(232, 226, 214, 0.78)";
      ctx.fillText(name, sx + 5, sy + 3);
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

    // Draw GPX track polyline cleanly above OSM tiles
    {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      trackCanvas.width = Math.max(1, Math.round(w * dpr));
      trackCanvas.height = Math.max(1, Math.round(h * dpr));
      const tctx = trackCanvas.getContext("2d");
      if (tctx) {
        tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        tctx.clearRect(0, 0, w, h);
        if (gpxTrack.length >= 2) {
          tctx.beginPath();
          for (let i = 0; i < gpxTrack.length; i++) {
            const sx = lonToWorldX(gpxTrack[i][1], zoom) - cx + w / 2;
            const sy = latToWorldY(gpxTrack[i][0], zoom) - cy + h / 2;
            if (i === 0) tctx.moveTo(sx, sy);
            else tctx.lineTo(sx, sy);
          }
          tctx.lineWidth = 4;
          tctx.strokeStyle = "rgba(18, 16, 12, 0.72)";
          tctx.lineJoin = "round";
          tctx.lineCap = "round";
          tctx.stroke();
          tctx.lineWidth = 2.2;
          tctx.strokeStyle = "#f2b85b";
          tctx.stroke();
        }
      }
    }

    // OpenStreetMap tiles (loaded by default, toggleable offline; vector map stays underneath)
    tileErrorCount = 0;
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
          img.addEventListener("error", () => {
            img.style.display = "none";
            tileErrorCount += 1;
            if (tileErrorCount >= 1) {
              coordsEl.textContent = `${centerLat.toFixed(4)}, ${centerLon.toFixed(4)} · z${zoom} · offline`;
            }
          });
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
          coordInput.value = `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`;
          pickedBySearchOrPan = false;
          renderSidePhotos();
          syncPlaceBox();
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
      if (pickedBySearchOrPan || targetPhotoIds().length > 0) {
        coordInput.value = `${centerLat.toFixed(5)}, ${centerLon.toFixed(5)}`;
        pickedBySearchOrPan = true;
        crosshairEl.hidden = false;
        reverseLabel.hidden = true;
      }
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
      const ids = targetPhotoIds();
      if (ids.length) {
        await setFileGps(ids, lat, lon).catch(() => {});
        placingMode = false;
        await applySavedFeedback(ids, lat, lon);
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
    const ids = targetPhotoIds();
    const m = coordInput.value.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
    if (!ids.length || !m) return;
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    try {
      await setFileGps(ids, lat, lon);
      zoom = Math.max(zoom, 11);
      await applySavedFeedback(ids, lat, lon);
    } catch { /* ignore invalid */ }
  });

  clearGpsBtn.addEventListener("click", async () => {
    const ids = targetPhotoIds();
    if (!ids.length) return;
    await clearFileGps(ids).catch(() => {});
    selectedClusterItems = [];
    reverseLabel.hidden = true;
    renderSidePhotos();
    syncPlaceBox();
    await reloadData(false);
  });

  const runPlaceSearch = async (): Promise<void> => {
    const q = searchInput.value.trim();
    if (!q) {
      searchResults.replaceChildren();
      return;
    }
    searchBtn.disabled = true;
    try {
      const hits = await mapGeocodeSearch(q);
      if (hits.length === 0) {
        const p = document.createElement("p");
        p.className = "kr-map-empty";
        p.textContent = t("map.searchNoHits");
        searchResults.replaceChildren(p);
        return;
      }
      searchResults.replaceChildren(
        ...hits.map((hit) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "kr-map-search-hit";
          btn.textContent = hit.offline ? `${hit.displayName} (offline)` : hit.displayName;
          btn.addEventListener("click", () => {
            centerLat = hit.lat;
            centerLon = hit.lon;
            zoom = Math.max(zoom, 11);
            coordInput.value = `${hit.lat.toFixed(5)}, ${hit.lon.toFixed(5)}`;
            pickedBySearchOrPan = true;
            crosshairEl.hidden = false;
            reverseLabel.hidden = false;
            reverseLabel.textContent = hit.offline
              ? t("map.reverseOffline", { name: hit.displayName })
              : hit.displayName;
            searchResults.replaceChildren();
            renderMap();
          });
          return btn;
        }),
      );
    } catch (err) {
      statsEl.textContent = String(err);
    } finally {
      searchBtn.disabled = false;
    }
  };
  searchBtn.addEventListener("click", () => void runPlaceSearch());
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void runPlaceSearch();
    }
  });

  reverseBtn.addEventListener("click", async () => {
    const targetLat = selectedClusterItems[0]?.lat ?? centerLat;
    const targetLon = selectedClusterItems[0]?.lon ?? centerLon;
    reverseBtn.disabled = true;
    try {
      const hit = await mapReverseGeocode(targetLat, targetLon);
      reverseLabel.hidden = false;
      reverseLabel.textContent = hit.offline
        ? t("map.reverseOffline", { name: hit.displayName })
        : hit.displayName;
    } catch (err) {
      reverseLabel.hidden = false;
      reverseLabel.textContent = String(err);
    } finally {
      reverseBtn.disabled = false;
    }
  });

  gpxBtn.addEventListener("click", async () => {
    const picked = await open({
      multiple: false,
      filters: [{ name: "GPX", extensions: ["gpx", "GPX"] }],
    });
    if (typeof picked !== "string" || !picked) return;
    gpxBtn.disabled = true;
    try {
      const ids = opts.selectedIds();
      const res = await mapImportGpx({
        path: picked,
        maxGapSec: 1800,
        tzOffsetMin: 0,
        fileIds: ids.length > 0 ? ids : undefined,
      });
      gpxTrack = res.track;
      statsEl.textContent = t("map.gpxDone", {
        matched: res.matchedPhotos,
        points: res.trackPoints,
      });
      if (gpxTrack.length > 0) {
        let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
        for (const [la, lo] of gpxTrack) {
          if (la < minLat) minLat = la;
          if (la > maxLat) maxLat = la;
          if (lo < minLon) minLon = lo;
          if (lo > maxLon) maxLon = lo;
        }
        centerLat = (minLat + maxLat) / 2;
        centerLon = (minLon + maxLon) / 2;
        const span = Math.max(maxLat - minLat, maxLon - minLon);
        zoom = span > 20 ? 4 : span > 8 ? 5 : span > 3 ? 7 : span > 1 ? 8 : span > 0.25 ? 10 : 12;
      }
      await reloadData(false);
    } catch (err) {
      statsEl.textContent = String(err);
    } finally {
      gpxBtn.disabled = false;
    }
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
