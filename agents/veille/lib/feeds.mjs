// Lecture des sources : flux RSS/Atom, pages HTML, Hacker News.
// Aucune dépendance : un parseur minimal suffit pour les flux visés.
// Le contenu vient de tiers : taille plafonnée et parsing en temps linéaire
// (faille F8 : une regex qui revient en arrière sur un flux piégé bloquait toute la veille).

const UA = 'Mozilla/5.0 (compatible; veille-ia-agent/1.0)';
export const MAX_BYTES = 3 * 1024 * 1024;
export const MAX_ITEMS = 200;

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
};

/** Retire les enveloppes CDATA sans regex (une ouverture sans fin reste telle quelle). */
function unwrapCdata(s) {
  const parts = s.split('<![CDATA[');
  let out = parts[0];
  for (const p of parts.slice(1)) {
    const end = p.indexOf(']]>');
    out += end < 0 ? `<![CDATA[${p}` : p.slice(0, end) + p.slice(end + 3);
  }
  return out;
}

export function decode(s = '') {
  return unwrapCdata(s)
    .replace(/&#(\d{1,7});/g, (m, n) => (Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : m))
    .replace(/&#x([0-9a-f]{1,6});/gi, (m, n) => (parseInt(n, 16) <= 0x10ffff ? String.fromCodePoint(parseInt(n, 16)) : m))
    .replace(/&([a-z]{1,10});/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

// `[^<>]` : chaque essai s'arrête au « < » suivant, donc pas de retour en arrière quadratique.
export function stripTags(s = '') {
  return decode(decode(s).replace(/<[^<>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** Contenu de la première balise `name` du bloc ('' si absente ou non fermée). */
function tag(block, name) {
  const open = new RegExp(`<${name}(?=[\\s>])`, 'i').exec(block);
  if (!open) return '';
  const gt = block.indexOf('>', open.index);
  if (gt < 0) return '';
  const close = new RegExp(`</${name}>`, 'ig');
  close.lastIndex = gt + 1;
  const end = close.exec(block);
  return end ? block.slice(gt + 1, end.index) : '';
}

function atomLink(block) {
  const links = [...block.matchAll(/<link\b([^<>]*?)\/?>/gi)].map((m) => m[1]);
  const pick = links.find((a) => /rel="alternate"/i.test(a)) ?? links.find((a) => !/rel=/i.test(a)) ?? links[0];
  const href = pick?.match(/href="([^"<>]+)"/i);
  return href ? decode(href[1]) : '';
}

/** Découpe les blocs <item>/<entry> en une passe ; s'arrête au premier bloc non fermé. */
function feedBlocks(xml) {
  const open = /<(item|entry)\b/gi;
  const blocks = [];
  let m;
  while (blocks.length < MAX_ITEMS && (m = open.exec(xml))) {
    const close = new RegExp(`</${m[1]}>`, 'ig');
    close.lastIndex = m.index;
    const end = close.exec(xml);
    if (!end) break;
    blocks.push(xml.slice(m.index, end.index + end[0].length));
    open.lastIndex = end.index + end[0].length;
  }
  return blocks;
}

/** Lien absolu : un lien relatif (« /blog/x », « //hote/x ») est résolu contre `base`. */
export function absolute(link, base) {
  // Un lien déjà absolu reste tel quel : il sert de clé dans l'état « déjà vu ».
  if (!link || !base || /^https?:\/\//i.test(link)) return link;
  try { return new URL(link, base).href; } catch { return link; }
}

/** Parse un flux RSS ou Atom. Renvoie [{ id, title, link, date, summary }]. `base` : URL du flux. */
export function parseFeed(xml, base) {
  const blocks = feedBlocks(xml);
  return blocks.map((b) => {
    const isAtom = /^<entry/i.test(b);
    const link = absolute(isAtom ? atomLink(b) : stripTags(tag(b, 'link')) || atomLink(b), base);
    const id = stripTags(tag(b, isAtom ? 'id' : 'guid')) || link;
    const dateRaw = stripTags(tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date'));
    const date = dateRaw && !Number.isNaN(Date.parse(dateRaw)) ? new Date(dateRaw).toISOString() : null;
    const summary = stripTags(tag(b, 'description') || tag(b, 'summary') || tag(b, 'media:description') || tag(b, 'content')).slice(0, 600);
    return { id, title: stripTags(tag(b, 'title')), link, date, summary };
  }).filter((i) => i.title && i.link);
}

/** Extrait les liens d'articles d'une page HTML selon un motif de chemin. */
export function parseHtmlLinks(html, { base, linkPattern }) {
  const re = new RegExp(linkPattern);
  const out = new Map();
  // Attributs lus d'un bloc (sans « < » ni « > »), texte du lien borné : chaque essai a un coût fixe.
  for (const m of html.matchAll(/<a\b([^<>]*)>([\s\S]{0,2000}?)<\/a>/gi)) {
    if (out.size >= MAX_ITEMS) break;
    const attr = m[1].match(/href="([^"]+)"/i);
    if (!attr) continue;
    const href = decode(attr[1]);
    if (!re.test(href)) continue;
    const link = href.startsWith('http') ? href : absolute(href, base);
    const title = stripTags(m[2]).slice(0, 200);
    const prev = out.get(link);
    if (!prev || title.length > prev.title.length) out.set(link, { id: link, title, link, date: null, summary: '' });
  }
  return [...out.values()].map((i) => ({ ...i, title: i.title || i.link }));
}

const AI_WORDS = /\b(ai|a\.i\.|llm|gpt|claude|anthropic|openai|gemini|deepmind|mistral|llama|agent|agents|model|models|chatgpt|copilot|cursor|codex|grok|xai|hugging ?face|transformer|neural|inference|diffusion|perplexity)\b/i;

// Seuil de points : la une de Hacker News compte beaucoup de sujets qui retombent aussitôt.
// Un sujet sous le seuil n'est pas marqué « vu » : il entrera dans la veille s'il le dépasse plus tard.
export const HN_MIN_POINTS = 150;

/** Hacker News (API Algolia) : ne garde que les sujets liés à l'IA qui ont assez de points. */
export function parseHn(json, { minPoints = HN_MIN_POINTS } = {}) {
  return (json.hits ?? [])
    .filter((h) => AI_WORDS.test(h.title ?? '') && (h.points ?? 0) >= minPoints)
    .map((h) => ({
      id: `hn-${h.objectID}`,
      title: h.title,
      link: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      date: h.created_at ?? null,
      summary: `${h.points ?? 0} points, ${h.num_comments ?? 0} commentaires sur Hacker News (https://news.ycombinator.com/item?id=${h.objectID})`,
    }));
}

/** Lit le corps en texte, en refusant tout ce qui dépasse `max` octets (même compressé à l'envoi). */
export async function readCapped(res, max = MAX_BYTES) {
  if (Number(res.headers.get('content-length')) > max) throw new Error(`réponse trop grosse (> ${max} octets)`);
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error(`réponse trop grosse (> ${max} octets)`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// ---------- Lecture de l'article complet (avant rédaction) ----------
export const MAX_ARTICLE_CHARS = 5000;
export const MIN_ARTICLE_CHARS = 400;

/** Retire les blocs <name>…</name> en une passe. Un bloc non fermé emporte la fin du texte. */
function dropBlocks(html, name) {
  const open = new RegExp(`<${name}(?=[\\s>/])`, 'gi');
  const close = new RegExp(`</${name}>`, 'gi');
  let out = '';
  let pos = 0;
  let m;
  while ((m = open.exec(html))) {
    out += html.slice(pos, m.index);
    close.lastIndex = m.index;
    const end = close.exec(html);
    if (!end) return out;
    pos = open.lastIndex = end.index + end[0].length;
  }
  return out + html.slice(pos);
}

const NOISE = ['script', 'style', 'noscript', 'template', 'svg', 'head', 'nav', 'header', 'footer', 'aside', 'form'];

/** Texte lisible d'une page d'article : <article>, sinon <main>, sinon la page, sans menus ni scripts. */
export function extractArticle(html, max = MAX_ARTICLE_CHARS) {
  let s = html;
  for (const n of NOISE) s = dropBlocks(s, n);
  const texts = [tag(s, 'article'), tag(s, 'main'), s].map((b) => stripTags(b));
  const best = texts.find((t) => t.length >= MIN_ARTICLE_CHARS) ?? texts.sort((a, b) => b.length - a.length)[0];
  return best.slice(0, max);
}

/** Lien qu'on accepte d'ouvrir : https public, pas une adresse interne, pas une vidéo (aucun article à lire). */
export function articleUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const h = u.hostname;
  if (u.protocol !== 'https:' || !h.includes('.')) return false;
  if (/^[\d.]+$/.test(h) || h.includes(':') || /\.(local|internal|localhost)$/i.test(h)) return false;
  return !/(^|\.)(youtube\.com|youtu\.be)$/i.test(h);
}

/** Texte de l'article, ou null s'il n'y a rien d'exploitable (vidéo, page vide, page rendue en JavaScript). */
export async function fetchArticle(url, { timeoutMs = 15000 } = {}) {
  if (!articleUrl(url)) return null;
  const signal = AbortSignal.timeout(timeoutMs);
  // Redirections suivies à la main : chaque étape passe le même filtre avant d'être ouverte.
  let res;
  let next = url;
  for (let hop = 0; ; hop++) {
    res = await fetch(next, { headers: { 'user-agent': UA, accept: 'text/html' }, redirect: 'manual', signal });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!location) break;
    await res.body?.cancel();
    next = new URL(location, next).href;
    if (hop >= 4 || !articleUrl(next)) throw new Error('redirection refusée');
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!/html/i.test(res.headers.get('content-type') ?? '')) throw new Error('pas une page HTML');
  const text = extractArticle(await readCapped(res));
  return text.length >= MIN_ARTICLE_CHARS ? text : null;
}

/** Récupère une source. Lève une erreur si elle est inaccessible ou vide. */
export async function fetchSource(source) {
  const res = await fetch(source.url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await readCapped(res);
  let items;
  if (source.type === 'hn') items = parseHn(JSON.parse(body));
  else if (source.type === 'html') items = parseHtmlLinks(body, source);
  else items = parseFeed(body, source.url);
  if (source.type !== 'hn' && items.length === 0) throw new Error('aucun élément trouvé (structure changée ?)');
  return items.map((i) => ({ ...i, sourceId: source.id, sourceName: source.name, category: source.category }));
}
