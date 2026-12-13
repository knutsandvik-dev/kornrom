// M-Film/spektrafilm tables CC BY-SA 4.0; see public/filmsim license and changelog.
export interface FilmTable { values: Float32Array }
const cache = new Map<string, Promise<FilmTable>>();
export function loadFilmTable(id: string): Promise<FilmTable> {
 if (!["portra160", "portra400", "portra800", "gold200", "ektar100", "kodachrome64", "pro400h", "velvia100", "provia100f"].includes(id)) return Promise.reject(new Error("Ukjent film"));
 const found = cache.get(id); if (found) return found;
 const promise = fetch(`/filmsim/${id}.tab`).then(async r => {
   if (!r.ok) throw new Error(`HTTP ${r.status}: ${id}`);
   const bytes = new Uint8Array(await r.arrayBuffer());
   if (bytes.length !== 107811) throw new Error(`Ugyldig filmtabell: ${id}`);
   const values = new Float32Array(bytes.length);
   for (let i = 0; i < bytes.length; i++) values[i] = bytes[i] / 255;
   return { values };
 });
 cache.set(id, promise); promise.catch(() => cache.delete(id)); return promise;
}
