const FETCH_TIMEOUT_MS = 5000;
const MAX_BYTES        = 65536; // read at most 64 KB — enough for any <head>
const MAX_URLS         = 3;     // max previews per message
const URL_REGEX        = /https?:\/\/[^\s<>"']{10,}/g;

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

async function fetchPreview(url) {
  try {
    const signal   = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const response = await fetch(url, {
      signal,
      headers: { 'User-Agent': 'Relay-LinkPreview/1.0 (url preview bot)' },
    });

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

module.exports = { fetchLinkPreviews, extractUrls, fetchPreview };
