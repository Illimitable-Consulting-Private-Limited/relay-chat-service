const dns = require('dns').promises;
const net = require('net');

const FETCH_TIMEOUT_MS = 5000;
const MAX_BYTES        = 65536; // read at most 64 KB — enough for any <head>
const MAX_URLS         = 3;     // max previews per message
const MAX_REDIRECTS    = 3;     // cap redirect chain — each hop is re-validated
const URL_REGEX        = /https?:\/\/[^\s<>"']{10,}/g;

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

function extractUrls(text) {
  if (!text) return [];
  const matches = [...new Set(text.match(URL_REGEX) || [])];
  return matches.slice(0, MAX_URLS);
}

function extractOgTag(html, property) {
  // Handles both attribute orderings: property="…" content="…" and vice-versa
  const re1 = new RegExp(
    `<meta[^>]+property=["']${property}["'][^>]+content=["']([^"'<>]{1,2048})["']`,
    'i'
  );
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"'<>]{1,2048})["'][^>]+property=["']${property}["']`,
    'i'
  );
  const m = html.match(re1) || html.match(re2);
  return m ? m[1].trim() : null;
}

// ─── SSRF protection ──────────────────────────────────────────────────────────
// Link previews fetch URLs pulled from user-supplied message text. Without
// guards this lets an attacker point Relay at internal services or the cloud
// metadata endpoint (169.254.169.254) and exfiltrate the response via the
// og:title/description/image fields. We therefore:
//   1. allow only http/https on standard ports (80/443),
//   2. resolve the host and reject any private/loopback/link-local/reserved IP,
//   3. follow redirects manually, re-validating the host on every hop
//      (a public URL can 302 to an internal one).
//
// Residual risk: DNS rebinding between our validation lookup and fetch()'s own
// resolution. For a best-effort preview bot this host-level check is
// proportionate; pinning the resolved IP would require a custom agent.

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, o) => ((acc << 8) + Number(o)) >>> 0, 0);
}

function isPrivateIPv4(ip) {
  const n = ipv4ToInt(ip);
  const inRange = (base, bits) =>
    (n >>> (32 - bits)) === (ipv4ToInt(base) >>> (32 - bits));
  return (
    inRange('0.0.0.0', 8)      || // "this" network
    inRange('10.0.0.0', 8)     || // private
    inRange('100.64.0.0', 10)  || // carrier-grade NAT
    inRange('127.0.0.0', 8)    || // loopback
    inRange('169.254.0.0', 16) || // link-local (incl. cloud metadata)
    inRange('172.16.0.0', 12)  || // private
    inRange('192.0.0.0', 24)   || // IETF protocol assignments
    inRange('192.168.0.0', 16) || // private
    inRange('198.18.0.0', 15)  || // benchmarking
    inRange('224.0.0.0', 4)    || // multicast
    inRange('240.0.0.0', 4)       // reserved
  );
}

function isPrivateIPv6(ip) {
  const addr = ip.toLowerCase();
  if (addr === '::1' || addr === '::') return true;        // loopback / unspecified
  const mapped = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // IPv4-mapped
  if (mapped) return isPrivateIPv4(mapped[1]);
  if (/^f[cd]/.test(addr)) return true;                    // unique-local fc00::/7
  if (/^fe[89ab]/.test(addr)) return true;                 // link-local fe80::/10
  return false;
}

function isPrivateAddress(ip, family) {
  return family === 4 ? isPrivateIPv4(ip) : isPrivateIPv6(ip);
}

// Resolve a hostname and confirm EVERY address it maps to is publicly routable.
// Literal IPs skip DNS. Returns false on lookup failure or any private address.
async function resolvesToPublicHost(hostname) {
  if (net.isIP(hostname)) {
    return !isPrivateAddress(hostname, net.isIPv6(hostname) ? 6 : 4);
  }
  let records;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    return false;
  }
  if (!records.length) return false;
  return records.every((r) => !isPrivateAddress(r.address, r.family));
}

// Validate protocol, port, and resolved host for a single URL.
async function isUrlSafe(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return false;
  if (parsed.port !== '' && parsed.port !== '80' && parsed.port !== '443') return false;
  return resolvesToPublicHost(parsed.hostname);
}

async function fetchPreview(url) {
  try {
    let current = url;
    let response = null;

    // Follow redirects manually so each hop's host is re-validated.
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!(await isUrlSafe(current))) return null;

      const res = await fetch(current, {
        signal:   AbortSignal.timeout(FETCH_TIMEOUT_MS),
        redirect: 'manual',
        headers:  { 'User-Agent': 'Relay-LinkPreview/1.0 (url preview bot)' },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        res.body?.cancel?.().catch(() => {});
        if (!location) return null;
        current = new URL(location, current).toString();
        continue;
      }

      response = res;
      break;
    }

    if (!response) return null;   // redirect limit exceeded
    if (!response.ok) return null;

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('text/html')) return null;

    // Stream the body, stopping once we have enough bytes
    const reader = response.body.getReader();
    const chunks = [];
    let total    = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
      if (total >= MAX_BYTES) {
        reader.cancel();
        break;
      }
    }

    const html = new TextDecoder().decode(
      chunks.reduce((acc, c) => {
        const merged = new Uint8Array(acc.length + c.length);
        merged.set(acc);
        merged.set(c, acc.length);
        return merged;
      }, new Uint8Array(0))
    );

    const title       = extractOgTag(html, 'og:title');
    const description = extractOgTag(html, 'og:description');
    const imageUrl    = extractOgTag(html, 'og:image');

    if (!title && !description && !imageUrl) return null;

    return {
      url,
      ...(title       ? { title:       title.slice(0, 500)  } : {}),
      ...(description ? { description: description.slice(0, 1000) } : {}),
      ...(imageUrl    ? { imageUrl:    imageUrl.slice(0, 2048) } : {}),
    };
  } catch {
    return null;
  }
}

async function fetchLinkPreviews(text) {
  const urls     = extractUrls(text);
  if (!urls.length) return [];
  const results  = await Promise.all(urls.map(fetchPreview));
  return results.filter(Boolean);
}

module.exports = { fetchLinkPreviews, extractUrls, fetchPreview, isUrlSafe };
