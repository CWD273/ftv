const TYPES = {
  ts: "video/mp2t", m4s: "video/mp4", mp4: "video/mp4",
  aac: "audio/aac", vtt: "text/vtt", key: "application/octet-stream"
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Range",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range"
};

const UPSTREAM_HEADERS = {
  "User-Agent": "VLC/3.0.20 LibVLC/3.0.20",
  "Accept": "*/*",
  "Connection": "keep-alive"
};

const fail = (msg, status) => new Response(msg, { status, headers: CORS });

// Helper: Fetch with timeout and automatic retries for transient IPTV drops
async function fetchWithRetry(url, options = {}, retries = 3, timeoutMs = 8000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal
      });
      clearTimeout(timer);

      // Retry on 5xx server errors or 429 rate limits; return immediately on 2xx/403/404
      if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 429)) {
        return response;
      }
    } catch (err) {
      clearTimeout(timer);
      if (attempt === retries) throw err;
    }

    // Brief backoff before retrying (250ms, 500ms, etc.)
    await new Promise(res => setTimeout(res, 250 * attempt));
  }
  throw new Error("Upstream failed after retries");
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

    const here = new URL(request.url);
    let target;
    try { 
      target = new URL(here.searchParams.get("u")); 
    } catch { 
      return fail("Bad URL", 400); 
    }

    // Note: sslip.io is intended for development and can be rate-limited or unstable
    const host = target.hostname.replace(/\.sslip\.io$/, "");
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      target.hostname = `${host}.sslip.io`;
    }

    const reqHeaders = new Headers(UPSTREAM_HEADERS);
    const range = request.headers.get("Range");
    if (range) reqHeaders.set("Range", range);

    const isPlaylist = here.pathname.endsWith(".m3u8");

    let upstream;
    try {
      upstream = await fetchWithRetry(
        target.href,
        {
          headers: reqHeaders,
          // Prevent Cloudflare from caching live playlists
          cf: isPlaylist ? { cacheTtl: 0, cacheEverything: false } : undefined
        },
        isPlaylist ? 3 : 2,      // Retry playlists up to 3 times, segments 2 times
        isPlaylist ? 5000 : 10000 // Shorter timeout for playlists, longer for video chunks
      );
    } catch (err) {
      return fail(`Upstream timeout/error: ${err.message}`, 502);
    }

    if (!upstream.ok) return fail("Upstream error", upstream.status);

    const headers = new Headers(CORS);

    if (isPlaylist) {
      const text = await upstream.text();
      headers.set("Content-Type", "application/vnd.apple.mpegurl");
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      return new Response(rewrite(text, upstream.url || target.href, here.origin), { headers });
    }

    const ext = here.pathname.split(".").pop();
    headers.set("Content-Type", TYPES[ext] || TYPES.ts);
    headers.set("Cache-Control", "no-store");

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
