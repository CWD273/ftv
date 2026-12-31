const ALLOWED_HOSTS = ["*"];

const TYPES = {
  ts: "video/mp2t", m4s: "video/mp4", mp4: "video/mp4",
  aac: "audio/aac", vtt: "text/vtt", key: "application/octet-stream"
};
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Range",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range"
};
const fail = (msg, status) => new Response(msg, { status, headers: CORS });

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

    const here = new URL(request.url);
    let target;
    try { target = new URL(here.searchParams.get("u")); }
    catch { return fail("Bad URL", 400); }
    const host = target.hostname.replace(/\.sslip\.io$/, "");
    if (!ALLOWED_HOSTS.includes(host)) return fail("Host not allowed", 403);
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) target.hostname = `${host}.sslip.io`;

    const range = request.headers.get("Range");
    const upstream = await fetch(target, { headers: range ? { Range: range } : {} });
    if (!upstream.ok) return fail("Upstream error", upstream.status);

    const headers = new Headers(CORS);

    if (here.pathname.endsWith(".m3u8")) {
      const text = await upstream.text();
      headers.set("Content-Type", "application/vnd.apple.mpegurl");
      headers.set("Cache-Control", "no-store");
      return new Response(rewrite(text, upstream.url || target.href, here.origin), { headers });
    }

    const ext = here.pathname.split(".").pop();
    headers.set("Content-Type", TYPES[ext] || TYPES.ts);
    for (const h of ["Content-Length", "Content-Range", "Accept-Ranges"]) {
      if (upstream.headers.has(h)) headers.set(h, upstream.headers.get(h));
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  }
};

function rewrite(text, base, origin) {
  const proxy = (uri, isPlaylist) => {
    const url = new URL(uri, base);
    if (!/^https?:$/.test(url.protocol)) return uri;
    const found = url.pathname.split(".").pop().toLowerCase();
    const name = isPlaylist || found === "m3u8" ? "p.m3u8"
      : "s." + (TYPES[found] ? found : "ts");
    return `${origin}/${name}?u=${encodeURIComponent(url.href)}`;
  };

  let variantNext = false;
  return text.split(/\r?\n/).map(line => {
    const l = line.trim();
    if (!l) return l;
    if (l.startsWith("#")) {
      if (l.startsWith("#EXT-X-STREAM-INF")) variantNext = true;
      const isList = /^#EXT-X-(MEDIA|I-FRAME-STREAM-INF):/.test(l);
      return l.replace(/URI="([^"]+)"/, (m, uri) => `URI="${proxy(uri, isList)}"`);
    }
    const out = proxy(l, variantNext);
    variantNext = false;
    return out;
  }).join("\n");
}
