// Contrôle de langue sans modèle : ce qui se vérifie par une règle fixe dans un
// brouillon en français (typographie, calques connus, question mal formée, mélange
// tu/vous, phrase trop longue, style nominal). Règles : LANGUE.md et VOICE.md.
// Ne corrige rien : renvoie des signalements, que le rédacteur ou le correcteur
// (agents/synthese/lib/relecture.mjs) traite ensuite.

const URL_RE = /https?:\/\/[^\s)>\]]+/g;
const FINE = '  '; // espaces insécables

/** Phrases d'un texte (coupe après . ? ! … et aux sauts de ligne). */
export function sentences(text) {
  return text.replace(URL_RE, 'URL').split(/(?<=[.?!…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

const words = (s) => s.split(/[\s  ]+/).filter((w) => /[\p{L}\d]/u.test(w));
const excerpt = (s, n = 90) => (s.length > n ? `${s.slice(0, n).trim()}…` : s);

export const PHRASE_MAX = 24; // mots : seuil des guides de langage clair
const NOMINAL_RE = /^[\p{L}'’-]*(tion|sion|isation|ité|ance|ence)s?$/u;
const NOMINAL_MAX = 3; // noms abstraits dans une même phrase

/** Règles de typographie française. */
function typography(text) {
  const out = [];
  const add = (passage, conseil) => out.push({ id: 'typographie', niveau: 'faute', passage, conseil });
  for (const line of text.split('\n')) {
    if (/^\s*Source: /.test(line)) continue; // réponse « Source: <lien> » sur X, forme fixée par l'Auteur
    const bare = line.replace(URL_RE, 'URL');
    if (/"/.test(bare)) add(excerpt(bare), 'guillemets droits : utiliser « »');
    const noSpace = bare.match(new RegExp(`[^\\s${FINE}?!][;?!]|[^\\s${FINE}:\\d][:](?!\\d)`));
    if (noSpace) add(excerpt(bare), `espace manquante avant « ${noSpace[0].slice(-1)} »`);
    if (/«[^\s  ]|[^\s  ]»/.test(bare)) add(excerpt(bare), 'espace manquante à l\'intérieur des guillemets « »');
    if (/\d%/.test(bare)) add(excerpt(bare), 'espace manquante avant « % »');
    if (/\p{Extended_Pictographic}/u.test(bare)) add(excerpt(bare), 'emoji (interdit par VOICE.md)');
  }
  return out;
}

/** Tutoiement et vouvoiement dans le même texte. */
function address(text) {
  const tu = /(^|[^\p{L}-])(tu|toi|ton|tes|t')(?![\p{L}])/iu.test(text);
  const vous = /(^|[^\p{L}-])(vous|votre|vos)(?![\p{L}])/iu.test(text);
  return tu && vous ? [{ id: 'tu-vous', niveau: 'faute', passage: '', conseil: 'tutoiement et vouvoiement mélangés dans le même texte' }] : [];
}

/** Règles phrase par phrase. */
function perSentence(text) {
  const out = [];
  const list = sentences(text);
  list.forEach((s, i) => {
    const n = words(s).length;
    if (n > PHRASE_MAX) out.push({ id: 'phrase-longue', niveau: 'a-voir', passage: excerpt(s), conseil: `${n} mots (repère : ${PHRASE_MAX}) : une phrase, une idée, la couper` });
    if (/\?$/.test(s) && /(^|[^\p{L}-])tu(?![\p{L}])/iu.test(s) && !/-tu(?![\p{L}])/iu.test(s) && !/est-ce qu/i.test(s)) {
      out.push({ id: 'question-tu', niveau: 'faute', passage: excerpt(s), conseil: 'question avec « tu » : inversion (« aurais-tu ») ou « est-ce que tu »' });
    }
    const abstract = words(s).filter((w) => w.length >= 8 && NOMINAL_RE.test(w.replace(/[.,;:!?»)]+$/, '')));
    if (abstract.length >= NOMINAL_MAX) out.push({ id: 'style-nominal', niveau: 'a-voir', passage: excerpt(s), conseil: `${abstract.length} noms abstraits (${abstract.join(', ')}) : préférer le verbe` });
    // Question très courte suivie de sa réponse (« Le résultat ? Un gain de temps. »)
    if (/\?$/.test(s) && n <= 4 && list[i + 1] && !/\?$/.test(list[i + 1])) out.push({ id: 'tic', niveau: 'a-voir', passage: excerpt(`${s} ${list[i + 1]}`), conseil: 'question suivie de sa réponse : dire le fait directement' });
  });
  // Morale finale : dernière phrase très courte qui conclut (« Donc patience. »)
  const last = list.at(-1) ?? '';
  if (list.length > 1 && words(last).length <= 4 && /^(donc|bref|moralité|conclusion|à méditer)\b/i.test(last)) {
    out.push({ id: 'fin-morale', niveau: 'a-voir', passage: last, conseil: 'morale finale : finir sur le dernier fait, une limite ou la suite prévue' });
  }
  return out;
}

/** Expressions de motifs.json (calques, mots de rapport, tics de structure). */
function patterns(text, motifs) {
  const out = [];
  const bare = text.replace(URL_RE, 'URL').replace(/’/g, '\'');
  for (const m of motifs) {
    const hit = bare.match(new RegExp(m.motif, m.casse ? 'u' : 'iu'));
    if (hit) out.push({ id: m.id, niveau: m.niveau, passage: hit[0].trim(), conseil: m.conseil });
  }
  return out;
}

/**
 * Contrôle un texte en français. `motifs` = tableau de motifs.json.
 * Renvoie [{ id, niveau: 'faute' | 'a-voir', passage, conseil }], fautes d'abord.
 */
export function checkFrench(text, { motifs = [] } = {}) {
  if (!text?.trim()) return [];
  const all = [...typography(text), ...address(text), ...patterns(text, motifs), ...perSentence(text)];
  return all.sort((a, b) => (a.niveau === b.niveau ? 0 : a.niveau === 'faute' ? -1 : 1));
}

/** Signalements en lignes lisibles (terminal, carte Trello, consigne du correcteur). */
export function renderSignals(signals) {
  return signals.map((s) => `- [${s.niveau === 'faute' ? 'faute' : 'à voir'}] ${s.id}${s.passage ? ` : « ${s.passage} »` : ''} → ${s.conseil}`).join('\n');
}
