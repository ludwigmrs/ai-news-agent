// Logique pure (testée) : état, filtres, rendu des cartes.

export const FRESH_HOURS = 72;
export const FAILS_BEFORE_ALERT = 6;
export const MAX_TRIES = 3; // essais par élément avant abandon (brouillon impossible, plafond atteint)
export const SEEN_DAYS = 14; // un élément absent des flux depuis ce délai est oublié
export const MIN_NOTABLE_SCORE = 4; // note d'ampleur et de viralité (1 à 5) donnée par le tri : en dessous, pas de carte notable

export const itemKey = (it) => `${it.sourceId}:${it.id || it.link}`;

export function emptyState() {
  return { bootstrapped: false, seen: {}, retries: {}, clusters: [], health: {}, lastUrgentAt: null, lastEvergreenAt: null, ideaUses: {} };
}

/**
 * Nouveaux éléments : jamais vus et récents (ou sans date). Marque tout comme vu.
 * La date gardée est celle du dernier passage où l'élément était dans un flux :
 * `pruneSeen` n'oublie ainsi que ce qui a quitté les flux (un lien sans date
 * encore listé sur une page ne redevient jamais « nouveau »).
 */
export function takeNew(state, items, now = new Date()) {
  const limit = now.getTime() - FRESH_HOURS * 3600e3;
  const fresh = [];
  for (const it of items) {
    const key = itemKey(it);
    const known = !!state.seen[key];
    state.seen[key] = now.toISOString();
    if (known) continue;
    if (!it.date || Date.parse(it.date) >= limit) fresh.push(it);
  }
  return fresh;
}

/** Oublie les éléments absents des flux depuis plus de SEEN_DAYS jours, et leurs compteurs d'essais. */
export function pruneSeen(state, now = new Date()) {
  const limit = now.getTime() - SEEN_DAYS * 24 * 3600e3;
  let removed = 0;
  for (const [key, at] of Object.entries(state.seen)) {
    const t = typeof at === 'string' ? Date.parse(at) : NaN;
    // Valeur illisible (ancien format) : datée d'aujourd'hui, donc gardée encore SEEN_DAYS jours.
    if (Number.isNaN(t)) state.seen[key] = now.toISOString();
    else if (t < limit) { delete state.seen[key]; removed++; }
  }
  state.retries ??= {};
  for (const [key, r] of Object.entries(state.retries)) {
    if (!(Date.parse(r?.at) >= limit)) delete state.retries[key];
  }
  return removed;
}

/** Rend des éléments « non vus » sans compter d'essai (budget de temps, quota : l'élément n'y est pour rien). */
export function releaseItems(state, items) {
  for (const it of items) delete state.seen[itemKey(it)];
}

/**
 * Reporte des éléments au passage suivant en comptant un essai chacun.
 * Au bout de MAX_TRIES essais, l'élément reste « vu » : il est abandonné.
 * Renvoie { released, dropped, tries } (tries : plus grand nombre d'essais du lot).
 */
export function deferItems(state, items, now = new Date()) {
  state.retries ??= {};
  const out = { released: [], dropped: [], tries: 0 };
  for (const it of items) {
    const key = itemKey(it);
    const n = (state.retries[key]?.n ?? 0) + 1;
    out.tries = Math.max(out.tries, n);
    if (n >= MAX_TRIES) {
      delete state.retries[key];
      out.dropped.push(it);
    } else {
      state.retries[key] = { n, at: now.toISOString() };
      delete state.seen[key];
      out.released.push(it);
    }
  }
  return out;
}

/** Regroupe la réponse du tri par événement. `fresh` : les éléments envoyés au tri, dans l'ordre. */
export function groupTriage(tri, fresh, known = []) {
  const groups = new Map();
  for (const r of Array.isArray(tri?.items) ? tri.items : []) {
    const it = fresh[r?.n - 1];
    if (!it || r.level === 'ignore' || !r.cluster || typeof r.cluster !== 'string') continue;
    const g = groups.get(r.cluster) ?? { key: r.cluster, title: r.cluster_title || it.title, level: 'notable', leak: false, major: false, score: null, items: [] };
    if (!g.items.includes(it)) g.items.push(it);
    if (r.level === 'urgent') g.level = 'urgent';
    // Note de l'événement : la meilleure de ses éléments. Sans note lisible, l'événement est gardé.
    const score = Number(r.score);
    if (r.level === 'notable' && Number.isFinite(score) && score > 0) g.score = Math.max(g.score ?? 0, Math.min(5, score));
    g.leak ||= !!r.leak;
    g.major ||= !!r.major;
    groups.set(r.cluster, g);
  }
  // Un notable noté sous le seuil n'a pas de carte. Un urgent passe toujours. Un événement déjà connu
  // aussi : ses nouvelles sources vont sur la carte existante.
  const kept = new Set(known);
  return [...groups.values()].filter((g) => g.level === 'urgent' || g.score === null || g.score >= MIN_NOTABLE_SCORE || kept.has(g.key));
}

/** Nombre de cartes notables créées depuis `hours` heures (plafond par jour). */
export function recentNotables(state, now = new Date(), hours = 24) {
  const limit = now.getTime() - hours * 3600e3;
  return state.clusters.filter((c) => c.level === 'notable' && Date.parse(c.firstSeen) >= limit).length;
}

/** Événements par importance : urgents, puis annonces majeures, puis les mieux notés, puis les plus repris, puis les plus récents. */
export function sortGroups(groups) {
  const latest = (g) => Math.max(0, ...g.items.map((i) => Date.parse(i.date ?? 0) || 0));
  const sources = (g) => new Set(g.items.map((i) => i.sourceId ?? i.sourceName)).size;
  return [...groups].sort((a, b) =>
    (b.level === 'urgent') - (a.level === 'urgent')
    || !!b.major - !!a.major
    || (b.score ?? 0) - (a.score ?? 0)
    || sources(b) - sources(a)
    || latest(b) - latest(a));
}

/** Titre suivi de la mention de fuite, sans la répéter si le titre la porte déjà. */
export function leakTitle(title = '', leak = false, suffix = ' (fuite non confirmée)') {
  return leak && !/fuite non confirmée/i.test(title) ? `${title}${suffix}` : title;
}

/** Noms de l'employeur (ligne rouge). "aucun" ou vide = pas de filtre. */
export function employerNames(raw = '') {
  if (!raw.trim() || /^aucun$/i.test(raw.trim())) return [];
  return raw.split(',').map((s) => s.trim()).filter((s) => s.length >= 2);
}

export function mentionsEmployer(it, names) {
  const text = `${it.title} ${it.summary} ${it.link}`.toLowerCase();
  return names.some((n) => text.includes(n.toLowerCase()));
}

/** Met à jour la santé d'une source. Renvoie "down" ou "up" quand il faut prévenir. */
export function updateHealth(state, sourceId, ok, error) {
  const h = (state.health[sourceId] ??= { fails: 0, alerted: false, lastError: null });
  if (ok) {
    const recovered = h.alerted;
    Object.assign(h, { fails: 0, alerted: false, lastError: null });
    return recovered ? 'up' : null;
  }
  h.fails += 1;
  h.lastError = error;
  if (h.fails >= FAILS_BEFORE_ALERT && !h.alerted) {
    h.alerted = true;
    return 'down';
  }
  return null;
}

export function recentClusters(state, now = new Date()) {
  const limit = now.getTime() - FRESH_HOURS * 3600e3;
  return state.clusters.filter((c) => Date.parse(c.firstSeen) >= limit);
}

export function pruneClusters(state, now = new Date()) {
  const limit = now.getTime() - 14 * 24 * 3600e3;
  state.clusters = state.clusters.filter((c) => Date.parse(c.firstSeen) >= limit);
}

export function parisTime(iso) {
  return new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
}

/** Sources d'un brouillon : uniquement des URL http(s) en texte, quel que soit ce que le modèle a renvoyé. */
export function urlList(sources) {
  return Array.isArray(sources) ? sources.filter((s) => typeof s === 'string' && /^https?:\/\//i.test(s)) : [];
}

/**
 * Sources d'un brouillon tiré des flux : les liens des éléments, jamais une URL
 * choisie par le modèle (faille F4 : une URL injectée deviendrait « Source : »).
 */
export function feedSources(items) {
  return [...new Set(urlList(items.map((i) => i.link)))];
}

/** Lignes listées sous le titre « ### Sources » d'une carte (X ou LinkedIn), telles quelles. */
export function sectionSources(desc = '') {
  const lines = desc.split('\n');
  const start = lines.findIndex((l) => /^###\s+Sources\b/i.test(l));
  if (start < 0) return [];
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^(###|---)/.test(l)) break;
    const m = l.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (m) out.push(m[1]);
  }
  return out;
}

/**
 * Sources d'une carte réécrite : celles de la carte d'origine. Une URL renvoyée
 * par le modèle n'est gardée que si elle figurait déjà dans la carte.
 */
export function rewriteSources(modelSources, desc = '') {
  return [...new Set([...sectionSources(desc), ...urlList(modelSources).filter((u) => desc.includes(u))])];
}

// ---------- Relecture d'un brouillon ----------
export const TWEET_MAX = 280;

/**
 * Longueur d'un tweet comme X la compte : un lien vaut 23 caractères ; le latin
 * et la ponctuation courante valent 1, tout le reste (« … », « → », « € », emoji) vaut 2.
 */
export function tweetLength(text = '') {
  let n = 0;
  for (const ch of text.normalize('NFC').replace(/https?:\/\/\S+/g, 'x'.repeat(23))) {
    const c = ch.codePointAt(0);
    n += c <= 0x10ff || (c >= 0x2000 && c <= 0x200d) || (c >= 0x2010 && c <= 0x201f) || (c >= 0x2032 && c <= 0x2037) ? 1 : 2;
  }
  return n;
}

/** Tweet cité : seul lien permis dans un tweet. */
const QUOTED_TWEET = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/[^/\s]+\/status\/\d+/i;

/** Liens externes d'un tweet (tout lien qui n'est pas un tweet cité). */
export function externalLinks(text = '') {
  return (text.match(/https?:\/\/\S+/gi) ?? []).filter((u) => !QUOTED_TWEET.test(u));
}

const FORBIDDEN = [
  [/(?![™©®])\p{Extended_Pictographic}/u, 'emoji'],
  [/(^|\s)#[\p{L}_][\p{L}\d_]*/u, 'hashtag'],
  [/game[\s-]?chang/i, '« game changer »'],
  [/r[ée]volution/i, '« révolution »'],
  [/(what do you think|thoughts|qu['’]en pensez-vous|et (toi|vous))\s*\?\s*$/i, 'question générique en fin de post'],
];

/** Défauts vérifiables sans modèle (règles de VOICE.md et de la spec). Liste vide = rien à redire. */
export function draftProblems(draft) {
  const texts = [
    ...(draft.variants ?? []).map((v, i) => [`Variante ${i + 1}`, v.text, false]),
    ...(Array.isArray(draft.thread) ? draft.thread : []).map((t, i) => [`Fil, tweet ${i + 1}`, t, true]),
  ];
  const out = [];
  for (const [where, text, inThread] of texts) {
    if (typeof text !== 'string') continue;
    const n = tweetLength(text);
    if (n > TWEET_MAX) out.push(`${where} : ${n} caractères (maximum ${TWEET_MAX})`);
    for (const [re, label] of FORBIDDEN) if (re.test(text)) out.push(`${where} : ${label}`);
    if (externalLinks(text).length) out.push(`${where} : lien externe dans le tweet (le lien de la source va dans une réponse du même fil, jamais dans le tweet)`);
    if (inThread && /^\s*\d+\s*\/(\d+)?(\s|$)/.test(text)) out.push(`${where} : numérotation « 1/ »`);
  }
  return out;
}

/** Remarques du relecteur (réponse d'un modèle, donc non fiable) : texte court, nombre borné. */
export function factProblems(res) {
  const clean = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, 200) : '');
  return (Array.isArray(res?.problems) ? res.problems : [])
    .map((p) => ({ where: clean(p?.where), claim: clean(p?.claim), why: clean(p?.why) }))
    .filter((p) => p.claim)
    .slice(0, 6)
    .map((p) => `${p.where || 'Brouillon'} : « ${p.claim} »${p.why ? ` (${p.why})` : ''}`);
}

/** Bloc « Relecture automatique » d'une carte ('' s'il n'y a rien à signaler). */
export function renderReview(review) {
  if (!review) return '';
  const lines = [];
  if (review.rules?.length) lines.push('Règles non respectées, à corriger :', ...review.rules.map((r) => `- ${r}`), '');
  if (review.facts?.length) {
    lines.push(review.fixed
      ? 'Faits que le relecteur n\'a pas trouvés dans les sources. Le brouillon a été corrigé une fois : à revérifier.'
      : 'Faits que le relecteur n\'a pas trouvés dans les sources, NON corrigés :', ...review.facts.map((r) => `- ${r}`), '');
  }
  if (review.unread) lines.push('Source non relue : la page n\'a pas pu être ouverte, les faits n\'ont pas été vérifiés.', '');
  if (review.unchecked) lines.push('Relecteur indisponible : les faits n\'ont pas été vérifiés.', '');
  return lines.length ? `### Relecture automatique\n\n${lines.join('\n')}` : '';
}

/** Description Markdown d'une carte Trello de brouillon X. */
export function renderCard({ draft, level, leak, lang, model, detectedAt, read, review, langNote }) {
  const parts = [];
  if (leak) parts.push('**Fuite non confirmée** : à présenter comme telle.\n');
  const reviewBlock = renderReview(review);
  if (reviewBlock) parts.push(reviewBlock);
  draft.variants.forEach((v, i) => parts.push(`### Variante ${i + 1} (${v.angle})\n\n${v.text}\n`));
  if (draft.thread?.length) parts.push(`### Fil\n\n${draft.thread.join('\n\n---\n\n')}\n`);
  // Règle de l'Auteur : jamais de lien dans le tweet, la source part en réponse du même fil.
  const reply = urlList(draft.sources)[0];
  if (reply) parts.push(`Réponse programmée (2e post du même fil) : Source: ${reply}\n`);
  parts.push(`### Sources\n\n${urlList(draft.sources).map((s) => `- ${s}`).join('\n')}\n`);
  parts.push(`---\nNiveau : ${level} · Langue : ${lang === 'fr' ? 'français' : 'anglais'} · Rédigé par : ${model}${read ? ` · Articles lus : ${read.done}/${read.total}` : ''} · Détecté le ${parisTime(detectedAt)}`);
  if (langNote) parts.push(langNote); // relecture de langue des tweets en français
  return parts.join('\n');
}

export const NO_DRAFT = 'Sans brouillon';

/** Carte d'un événement notable, sans brouillon ni appel au modèle : résumés des flux et liens. */
export function renderNotableCard({ items, leak, lang, detectedAt }) {
  const parts = [];
  if (leak) parts.push('**Fuite non confirmée** : à présenter comme telle.\n');
  parts.push(`${NO_DRAFT}. Pour en demander un, pose l'étiquette « Rédiger » sur la carte : il sera rédigé et relu au passage suivant de la veille.\n`);
  parts.push(`### Résumé\n\n${items.map((i) => `- [${i.sourceName}] ${i.title}${i.summary ? ` : ${i.summary.slice(0, 300)}` : ''}`).join('\n')}\n`);
  parts.push(`### Sources\n\n${feedSources(items).map((s) => `- ${s}`).join('\n')}\n`);
  parts.push(`---\nNiveau : notable · Langue : ${lang === 'fr' ? 'français' : 'anglais'} · ${NO_DRAFT} · Détecté le ${parisTime(detectedAt)}`);
  return parts.join('\n');
}

/** Carte sans brouillon (créée pour un notable) ? */
export function isDraftless(card) {
  return (card.name ?? '').startsWith('[X]') && (card.desc ?? '').includes(NO_DRAFT) && !/^### Variante/m.test(card.desc ?? '');
}

/** Ce qu'on garde d'un élément dans l'état, pour rédiger plus tard à la demande. */
export const slimItem = (i) => ({ sourceId: i.sourceId, sourceName: i.sourceName, category: i.category, title: i.title, link: i.link, summary: (i.summary ?? '').slice(0, 600) });

/**
 * Éléments à partir desquels rédiger une carte à la demande : ceux gardés dans
 * l'état, sinon les liens listés sous « ### Sources » de la carte.
 */
export function cardItems(card, cluster) {
  if (cluster?.items?.length) return cluster.items;
  const title = (card.name ?? '').replace(/^\[X\]\s*/, '');
  const category = /Langue : français/i.test(card.desc ?? '') ? 'fr' : '';
  return urlList(sectionSources(card.desc)).map((link) => ({ sourceName: 'Source', category, title, link, summary: '' }));
}

/** Texte de l'alerte Telegram, prêt à copier. */
export function renderAlert({ draft, cardUrl, leak }) {
  const lines = [`URGENT : ${leakTitle(draft.title, leak)}`, ''];
  draft.variants.forEach((v, i) => lines.push(`Variante ${i + 1} (${v.angle}) :`, v.text, ''));
  if (draft.thread?.length) lines.push(`Un fil de ${draft.thread.length} tweets est sur la carte.`, '');
  lines.push(`Source : ${urlList(draft.sources)[0] ?? '-'}`, `Carte : ${cardUrl}`);
  return lines.join('\n');
}

export function validDraft(d) {
  return d && Array.isArray(d.variants) && d.variants.length > 0 && d.variants.every((v) => typeof v.text === 'string' && v.text.trim());
}
