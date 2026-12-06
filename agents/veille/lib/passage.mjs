// Boucles d'un passage de veille. Les services (modèle, Trello, Telegram, lecture
// des articles, journal, horloge) arrivent en paramètres : tout se teste sans réseau.
import {
  renderCard, renderNotableCard, renderAlert, validDraft, feedSources, urlList, draftProblems, factProblems,
  releaseItems, deferItems, sortGroups, slimItem, cardItems, isDraftless, recentNotables, MAX_TRIES,
} from './logic.mjs';
import { draftPrompt, sourcesBlock, verifyPrompt, fixPrompt } from './prompts.mjs';
import { QuotaError } from './services.mjs';

export const LIMITS = {
  maxUrgent: 3, // brouillons urgents par passage
  maxNotable: 3, // cartes notables (sans brouillon) par passage
  maxNotablePerDay: 5, // cartes notables par 24 h glissantes : l'Auteur publie une quinzaine de posts par semaine
  maxOnDemand: 3, // rédactions à la demande (étiquette « Rédiger ») par passage
  maxArticles: 3, // articles lus en entier par événement
  maxKeptItems: 6, // éléments gardés dans l'état par événement, pour rédiger à la demande
  // Budget de temps (le job est coupé à 25 min) : passé ce délai, on ne commence plus de brouillon.
  draftBudgetMs: 10 * 60e3,
  extraBudgetMs: 15 * 60e3, // rédactions à la demande, réécritures et post de fond
};

/**
 * Brouillon rédigé par Haiku, puis relu :
 * 1. règles vérifiables en code (longueur, emoji, hashtag, mots interdits, lien dans un tweet) ;
 * 2. si `sources` est fourni, un relecteur (Haiku) cherche les faits absents des sources.
 *    `sources` : le texte des sources, ou une fonction (brouillon) → texte, pour une source
 *    connue seulement après la rédaction. Sans texte, la carte porte « Source non relue » ;
 * 3. s'il y a un défaut, le rédacteur corrige une fois. Ce qui reste est noté sur la carte.
 *
 * Quota atteint : pas de second essai. Sans brouillon, l'erreur remonte ; avec un brouillon
 * déjà rédigé, il est rendu tel quel avec `quota` renseigné (l'appelant arrête ses rédactions).
 */
export async function writeDraft(prompt, { tools, sources } = {}, { claude, log }) {
  const ask = (p, label) => {
    try {
      const d = claude(p, { tools });
      if (validDraft(d)) return d;
      log(`Haiku : brouillon invalide (${label})`);
    } catch (e) {
      if (e instanceof QuotaError) throw e;
      log(`Haiku KO (${label}) :`, e.message);
    }
    return null;
  };
  let draft = ask(prompt, 'essai 1') ?? ask(prompt, 'essai 2');
  if (!draft) return null;

  const review = { rules: draftProblems(draft), facts: [], fixed: false, unchecked: false, unread: false };
  let quota = null;
  let text = sources;
  if (typeof sources === 'function') {
    try { text = await sources(draft); } catch (e) { text = null; log('Source illisible :', e.message); }
    if (!text) review.unread = true;
  }
  if (text) {
    try { review.facts = factProblems(claude(verifyPrompt({ draft, sources: text }))); } catch (e) {
      review.unchecked = true;
      if (e instanceof QuotaError) quota = e;
      else log('Relecteur KO :', e.message);
    }
  }
  if (!quota && (review.rules.length || review.facts.length)) {
    log(`Relecture : ${review.rules.length} règle(s), ${review.facts.length} fait(s) à corriger`);
    let fixed = null;
    try { fixed = ask(fixPrompt(prompt, draft, [...review.rules, ...review.facts]), 'correction'); } catch (e) { quota = e; }
    // Une correction qui perd le fil ou une variante n'est pas gardée.
    if (fixed && fixed.variants.length >= draft.variants.length && (!draft.thread?.length || fixed.thread?.length)) {
      // Les sources restent celles du premier jet : la correction ne refait pas de recherche.
      draft = { ...fixed, sources: draft.sources };
      review.fixed = true;
      review.rules = draftProblems(draft);
    }
  }
  return { draft, model: 'Claude Haiku', review, quota };
}

/** Reporte un événement au passage suivant (un essai compté par élément) et l'écrit au journal. */
function defer(state, g, now, why, log) {
  const r = deferItems(state, g.items, now);
  if (r.released.length) log(`${why} : ${g.key} reporté au prochain passage (essai ${r.tries}/${MAX_TRIES})`);
  if (r.dropped.length) log(`${why} : ${g.key} abandonné après ${MAX_TRIES} essais (${r.dropped.length} élément(s))`);
}

/**
 * Traite les événements du tri, par ordre d'importance.
 * - Déjà connu : les nouvelles sources vont sur la carte existante.
 * - Notable : carte sans brouillon et sans appel au modèle (l'étiquette « Rédiger » en demande un).
 * - Urgent : articles lus, brouillon, relecture, carte, alerte.
 * Rien n'est perdu en silence : un événement non traité redevient « non vu ».
 * Renvoie { quota } : l'erreur de quota si elle a arrêté les rédactions, sinon null.
 */
export async function processEvents({ groups, state, now, board, voice, dry = false, limits = {} }, deps) {
  const { createCard, commentCard, readArticles, notify, log, saveState, elapsed } = deps;
  const L = { ...LIMITS, ...limits };
  let urgentCount = 0;
  let notableCount = 0;
  let quota = null;
  const dayCount = recentNotables(state, now); // compté avant le passage

  for (const g of sortGroups(groups)) {
    // Doublon : événement déjà connu → on ajoute les sources à la carte existante
    const existing = state.clusters.find((c) => c.key === g.key);
    if (existing) {
      if (existing.cardId && !dry) await commentCard(existing.cardId, `Nouvelle(s) source(s) :\n${g.items.map((i) => `- [${i.sourceName}] ${i.title} : ${i.link}`).join('\n')}`);
      existing.sources.push(...g.items.map((i) => i.link));
      if (existing.items) existing.items = [...existing.items, ...g.items.map(slimItem)].slice(0, L.maxKeptItems);
      log(`Doublon ${g.key} : sources ajoutées`);
      continue;
    }

    const lang = g.items.some((i) => i.category === 'fr') ? 'fr' : 'en';
    const urgent = g.level === 'urgent' && urgentCount < L.maxUrgent;

    if (!urgent) {
      if (g.level === 'urgent') log(`Plafond de ${L.maxUrgent} urgents atteint : ${g.key} traité comme notable (carte sans brouillon)`);
      const perDay = dayCount + notableCount >= L.maxNotablePerDay;
      if (perDay || notableCount >= L.maxNotable) {
        // Plafond : simple report, sans compter d'essai. Un sujet n'est jamais abandonné parce que le passage était chargé.
        // Il repasse au tri tant qu'il a moins de 72 h (FRESH_HOURS) : les mieux notés prennent les places qui se libèrent.
        releaseItems(state, g.items);
        log(perDay
          ? `Plafond de ${L.maxNotablePerDay} notables par 24 h atteint : ${g.key} reporté au prochain passage`
          : `Plafond de ${L.maxNotable} notables atteint : ${g.key} reporté au prochain passage`);
        continue;
      }
      notableCount++;
      const cluster = {
        key: g.key, title: g.title, level: 'notable', firstSeen: now.toISOString(), sources: g.items.map((i) => i.link), cardId: null,
        lang, leak: g.leak, items: g.items.slice(0, L.maxKeptItems).map(slimItem),
      };
      const desc = renderNotableCard({ items: g.items, leak: g.leak, lang, detectedAt: now.toISOString() });
      if (dry) log(`[DRY] carte notable sans brouillon : ${cluster.title}\n${desc}`);
      else cluster.cardId = (await createCard(board, { list: 'review', name: `[X] ${cluster.title}`, desc, labels: ['notable', ...(g.leak ? ['leak'] : [])] })).id;
      state.clusters.push(cluster);
      saveState(state); // évite les doublons de cartes si le passage plante ensuite
      log(`Carte notable (sans brouillon) : ${cluster.title}`);
      continue;
    }

    if (quota) {
      releaseItems(state, g.items);
      log(`Quota Claude atteint : ${g.key} reporté au prochain passage`);
      continue;
    }
    if (elapsed() > L.draftBudgetMs) {
      // Plus le temps : l'événement redevient « non vu » et repassera au prochain passage.
      releaseItems(state, g.items);
      log(`Budget de temps dépassé : ${g.key} reporté au prochain passage`);
      continue;
    }

    const articles = await readArticles(g.items);
    const read = { done: Object.keys(articles).length, total: Math.min(g.items.length, L.maxArticles) };
    const prompt = draftPrompt({ voice, cluster: g, items: g.items, lang, withThread: g.major, articles });
    let out;
    try {
      out = await writeDraft(prompt, { sources: sourcesBlock(g.items, articles) }, deps);
    } catch (e) {
      if (!(e instanceof QuotaError)) throw e;
      quota = e;
      releaseItems(state, g.items);
      log(`Quota Claude atteint : ${g.key} reporté au prochain passage`);
      continue;
    }
    if (!out) { defer(state, g, now, `Brouillon impossible pour ${g.key}`, log); continue; }
    quota = out.quota ?? null;
    urgentCount++;

    const { draft, model, review } = out;
    draft.sources = feedSources(g.items); // jamais les URL proposées par le modèle (F4)
    const checked = proofreadFrench(draft, lang, deps);
    quota ??= checked.quota;
    const cluster = { key: g.key, title: draft.title || g.title, level: 'urgent', firstSeen: now.toISOString(), sources: g.items.map((i) => i.link), cardId: null };
    const desc = renderCard({ draft, level: 'urgent', leak: g.leak, lang, model, detectedAt: now.toISOString(), read, review, langNote: checked.note });
    if (dry) {
      log(`[DRY] carte urgent : ${cluster.title}\n${desc}`);
    } else {
      const card = await createCard(board, { list: 'review', name: `[X] ${cluster.title}`, desc, labels: ['urgent', ...(g.leak ? ['leak'] : [])] });
      cluster.cardId = card.id;
      await notify(renderAlert({ draft, cardUrl: card.shortUrl, leak: g.leak }));
    }
    state.lastUrgentAt = now.toISOString();
    state.clusters.push(cluster);
    saveState(state);
    log(`Carte urgent : ${cluster.title} (${model})`);
  }
  return { quota };
}

/**
 * Relecture de langue des tweets d'un brouillon en français (`deps.proofreadTweets`,
 * absent des tests). Un brouillon en anglais n'est pas relu.
 */
export function proofreadFrench(draft, lang, deps) {
  if (lang !== 'fr' || !deps.proofreadTweets) return { note: '', quota: null };
  return deps.proofreadTweets(draft);
}

/**
 * Rédactions à la demande : cartes qui portent l'étiquette « Rédiger » (ou « Réécrire »
 * alors qu'elles n'ont pas encore de brouillon). Même chaîne que pour un urgent :
 * articles lus, brouillon, relecture des faits, carte mise à jour, étiquette retirée.
 * En cas d'échec, l'étiquette reste : nouvel essai au passage suivant, après les autres cartes.
 * Au bout de MAX_TRIES échecs, l'étiquette est retirée et la raison est écrite en commentaire sur la carte.
 */
export async function processRequests({ cards, state, now, board, voice, limits = {} }, deps) {
  const { readArticles, updateCard, removeLabel, commentCard, log, elapsed } = deps;
  const L = { ...LIMITS, ...limits };
  const { draft: draftLabel, rewrite } = board.labels;
  if (!draftLabel) log('Étiquette « Rédiger » absente du tableau Trello : à créer à la main (« Réécrire » sur une carte sans brouillon fait le même effet)');
  // Échecs par carte, gardés dans l'état : une carte qui échoue passe après les autres, pour ne pas bloquer la file.
  state.requestFails ??= {};
  const fails = state.requestFails;
  const asked = cards.filter((c) => (draftLabel && c.idLabels.includes(draftLabel)) || (rewrite && c.idLabels.includes(rewrite) && isDraftless(c)));
  for (const id of Object.keys(fails)) if (!asked.some((c) => c.id === id)) delete fails[id];
  const wanted = asked.map((c, i) => ({ c, i })).sort((a, b) => (fails[a.c.id] ?? 0) - (fails[b.c.id] ?? 0) || a.i - b.i).map((x) => x.c);
  if (wanted.length > L.maxOnDemand) log(`${wanted.length - L.maxOnDemand} rédaction(s) à la demande reportée(s) au prochain passage (plafond de ${L.maxOnDemand})`);

  let quota = null;
  for (const card of wanted.slice(0, L.maxOnDemand)) {
    if (elapsed() > L.extraBudgetMs) { log('Budget de temps dépassé : rédactions à la demande reportées'); break; }
    try {
      const cluster = state.clusters.find((c) => c.cardId === card.id);
      const items = cardItems(card, cluster);
      if (!items.length) throw new Error('aucune source sur la carte');
      const lang = items.some((i) => i.category === 'fr') || /Langue : français/i.test(card.desc) ? 'fr' : 'en';
      const leak = !!board.labels.leak && card.idLabels.includes(board.labels.leak);
      const title = card.name.replace(/^\[X\]\s*/, '');
      const articles = await readArticles(items);
      const read = { done: Object.keys(articles).length, total: Math.min(items.length, L.maxArticles) };
      const prompt = draftPrompt({ voice, cluster: { title, leak }, items, lang, withThread: false, articles });
      const out = await writeDraft(prompt, { sources: sourcesBlock(items, articles) }, deps);
      if (!out) throw new Error('brouillon invalide');
      const { draft, review } = out;
      draft.sources = feedSources(items); // jamais les URL proposées par le modèle (F4)
      const checked = proofreadFrench(draft, lang, deps);
      const level = card.idLabels.includes(board.labels.urgent) ? 'urgent' : card.idLabels.includes(board.labels.fond) ? 'fond' : 'notable';
      await updateCard(card.id, {
        name: `[X] ${draft.title || title}`,
        desc: renderCard({ draft, level, leak, lang, model: 'Claude Haiku (à la demande)', detectedAt: cluster?.firstSeen ?? now.toISOString(), read, review, langNote: checked.note }),
      });
      for (const label of [draftLabel, rewrite]) if (label && card.idLabels.includes(label)) await removeLabel(card.id, label);
      if (cluster) { cluster.title = draft.title || cluster.title; delete cluster.items; }
      delete fails[card.id];
      log(`Rédigé à la demande : ${card.name}`);
      if (out.quota ?? checked.quota) { quota = out.quota ?? checked.quota; break; }
    } catch (e) {
      if (e instanceof QuotaError) { quota = e; break; }
      fails[card.id] = (fails[card.id] ?? 0) + 1;
      log(`Rédaction à la demande KO (${card.name}), essai ${fails[card.id]}/${MAX_TRIES} :`, e.message);
      if (fails[card.id] >= MAX_TRIES) {
        // Abandon dit sur la carte : l'étiquette est retirée, l'Auteur peut la reposer après avoir corrigé la carte.
        try {
          await commentCard(card.id, `Rédaction à la demande abandonnée après ${MAX_TRIES} essais : ${e.message}. Étiquette retirée. Pour réessayer : corriger la carte (une source lisible sous « Sources »), puis reposer l'étiquette.`);
          for (const label of [draftLabel, rewrite]) if (label && card.idLabels.includes(label)) await removeLabel(card.id, label);
          delete fails[card.id];
        } catch (err) { log(`Abandon non noté sur la carte (${card.name}) :`, err.message); }
      }
    }
  }
  return { quota };
}

/**
 * Texte des sources d'un post de fond, pour la relecture des faits : les pages
 * citées par le brouillon, ouvertes par code. null si aucune n'a pu être lue.
 */
export async function evergreenSources(draft, readArticles) {
  const items = urlList(draft.sources).map((link) => ({ sourceName: 'Source citée', title: link, link, summary: '' }));
  if (!items.length) return null;
  const articles = await readArticles(items);
  const read = items.filter((i) => articles[i.link]);
  return read.length ? sourcesBlock(read, articles) : null;
}
