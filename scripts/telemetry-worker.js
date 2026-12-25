// Valgfri GDPR-vennlig teller (Cloudflare Worker + KV).
// Lagrer ALDRI IP-adresse, bruker-ID eller cookies. Teller kun versjon, OS og grov landkode.
// Deploy: bind et KV-navnerom som `STATS`.
// Valgfritt: legg til Secret `STATS_READ_TOKEN` for å beskytte GET-lesing med Bearer-token.

export default {
  async fetch(request, env) {
    if (request.method === "GET") {
      if (env.STATS_READ_TOKEN) {
        const auth = request.headers.get("Authorization") || "";
        if (auth !== `Bearer ${env.STATS_READ_TOKEN}`) {
          return new Response("Unauthorized", { status: 401 });
        }
      }
      const list = await env.STATS.list();
      const out = {};
      for (const k of list.keys) {
        out[k.name] = Number((await env.STATS.get(k.name)) || 0);
      }
      return Response.json(out);
    }
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    const body = await request.json().catch(() => null);
    if (!body || body.app !== "skimre") {
      return new Response("Bad Request", { status: 400 });
    }
    const os = String(body.os || "unknown").slice(0, 16).replace(/[^a-z0-9_-]/gi, "");
    const ver = String(body.version || "unknown").slice(0, 24).replace(/[^a-z0-9._-]/gi, "");
    const country = String((request.cf && request.cf.country) || "XX").slice(0, 4);
    const day = new Date().toISOString().slice(0, 10);

    for (const key of [`total:${day}`, `os:${os}`, `ver:${ver}`, `country:${country}`]) {
      const cur = Number((await env.STATS.get(key)) || 0);
      await env.STATS.put(key, String(cur + 1));
    }
    return new Response(null, { status: 204 });
  },
};
