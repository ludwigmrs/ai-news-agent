// Agent veille rapide : un passage (lancé toutes les 2 h par GitHub Actions).
// Fonctionnement d'ensemble : README.md.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchSource, fetchArticle } from './lib/feeds.mjs';
import {
  emptyState, takeNew, employerNames, mentionsEmployer, updateHealth, recentClusters, pruneClusters, pruneSeen,
  renderCard, parisTime, rewriteSources, releaseItems, groupTriage, isDraftless, MIN_NOTABLE_SCORE,
  TWEET_MAX,
} from './lib/logic.mjs';
import { triagePrompt, rewritePrompt, evergreenPrompt } from './lib/prompts.mjs';
import { linkedinRewritePrompt } from '../synthese/lib/prompts.mjs';
import { proofread, proofreadNote, proofreadTweets, PROOFREAD_TIMEOUT_MS } from '../synthese/lib/relecture.mjs';
import { claudeHaiku, claudeSonnet, loadBoard, createCard, commentCard, updateCard, removeLabel, boardCards, telegram, QuotaError, quotaMessage } from './lib/services.mjs';
import { LIMITS, writeDraft as draftAndReview, processEvents, processRequests, evergreenSources, proofreadFrench } from './lib/passage.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const STATE_DIR = process.env.STATE_DIR || path.join(ROOT, '.state');
const STATE_FILE = path.join(STATE_DIR, 'veille.json');
const ALERTS = process.env.ALERTS_ENABLED === 'true';
const DRY = process.env.DRY_RUN === 'true';
const MAX_TRIAGE = 60;
const MAX_REWRITES = 3;
const EVERGREEN_HOURS = 24;
// Plafonds et budgets de temps des boucles : LIMITS, dans lib/passage.mjs.
const MAX_ARTICLES = LIMITS.maxArticles;
const EXTRA_BUDGET_MS = LIMITS.extraBudgetMs;
const STARTED = Date.now();
const elapsed = () => Date.now() - STARTED;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');

function loadState() {
  try { return { ...emptyState(), ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) }; } catch { return emptyState(); }
}
function saveState(state) {
  // Passage d'essai : rien n'est créé dans Trello, donc l'état n'est pas écrit. Sinon le vrai passage
  // suivant prendrait ces événements pour des doublons et ne créerait jamais leur carte.
  if (DRY) return;
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1));
}

const voice = {
  voice: read(path.join(ROOT, 'VOICE.md')),
  example: read(path.join(ROOT, 'examples', 'post-reference-01.md')),
  learned: read(path.join(ROOT, 'agents', 'consignes.md')),
  langue: read(path.join(ROOT, 'LANGUE.md')),
};

async function notify(text, { force = false } = {}) {
  if (DRY) return log('[DRY] Telegram :', text.split('\n')[0]);
  if (!ALERTS && !force) return log('(rodage) alerte non envoyée :', text.split('\n')[0]);
  try { await telegram(text); } catch (e) { log('Telegram KO', e.message); }
}

/** Lit le texte complet des articles d'un événement (les premiers seulement). Renvoie lien → texte. */
async function readArticles(items) {
  const articles = {};
  await Promise.all(items.slice(0, MAX_ARTICLES).map(async (it) => {
    try {
      const text = await fetchArticle(it.link);
      if (text) articles[it.link] = text;
    } catch (e) { log(`Article non lu (${it.link}) : ${e.message}`); }
  }));
  return articles;
}

// Services réels passés aux boucles de lib/passage.mjs (remplacés par des faux dans les tests).
const deps = {
  claude: claudeHaiku, createCard, commentCard, updateCard, removeLabel, readArticles, notify, log, saveState, elapsed,
  // Tweets en français : relus par Sonnet (un autre modèle que le rédacteur), sans dépasser la limite des agents.
  proofreadTweets: (draft) => proofreadTweets(draft, { langue: voice.langue, claude: (q) => claudeSonnet(q, { timeoutMs: PROOFREAD_TIMEOUT_MS }), log, maxLength: TWEET_MAX }),
};
const writeDraft = (prompt, opts) => draftAndReview(prompt, opts, deps);

async function main() {
  const now = new Date();
  const state = loadState();
  const sources = JSON.parse(fs.readFileSync(path.join(HERE, 'sources.json'), 'utf8'));

  // 1. Récupérer toutes les sources en parallèle + santé
  const results = await Promise.all(sources.map(async (s) => {
    try { return { s, items: await fetchSource(s) }; } catch (e) { return { s, error: e.message }; }
  }));
  const all = [];
  for (const { s, items, error } of results) {
    const change = updateHealth(state, s.id, !error, error);
    if (error) log(`KO ${s.id} : ${error}`);
    else all.push(...items);
    if (change === 'down') await notify(`Source en panne : ${s.name} (6 échecs de suite, ~3 h). Dernière erreur : ${error}`, { force: true });
    if (change === 'up') await notify(`Source rétablie : ${s.name}`, { force: true });
  }
  log(`${all.length} éléments lus sur ${results.filter((r) => !r.error).length}/${sources.length} sources`);

  // Test : rejouer les éléments des N dernières heures comme s'ils étaient nouveaux
  const replay = Number(process.env.REPLAY_HOURS || 0);
  if (replay > 0) {
    if (!state.bootstrapped) takeNew(state, all, now);
    state.bootstrapped = true;
    const limit = now.getTime() - replay * 3600e3;
    for (const it of all) if (it.date && Date.parse(it.date) >= limit) delete state.seen[`${it.sourceId}:${it.id || it.link}`];
    log(`Rejeu des ${replay} dernières heures`);
  }

  // 2. Premier passage : on mémorise l'existant sans rien rédiger
  if (!state.bootstrapped) {
    takeNew(state, all, now);
    state.bootstrapped = true;
    saveState(state);
    return log('Premier passage : existant mémorisé, rien rédigé.');
  }

  let fresh = takeNew(state, all, now);
  const employer = employerNames(process.env.EMPLOYER_NAME);
  const before = fresh.length;
  fresh = fresh.filter((it) => !mentionsEmployer(it, employer));
  if (before !== fresh.length) log(`${before - fresh.length} élément(s) écarté(s) (ligne rouge employeur)`);
  fresh.sort((a, b) => (Date.parse(b.date ?? now) || 0) - (Date.parse(a.date ?? now) || 0));
  if (fresh.length > MAX_TRIAGE) { log(`${fresh.length - MAX_TRIAGE} élément(s) au-delà de la limite, ignorés`); fresh = fresh.slice(0, MAX_TRIAGE); }
  log(`${fresh.length} nouveauté(s)`);

  const board = DRY ? null : await loadBoard(process.env.TRELLO_BOARD);

  // Quota Claude atteint : cas prévu. On arrête les appels au modèle, le passage finit normalement.
  let quota = null;
  const hitQuota = (e) => { quota = e; log(`${quotaMessage(e)}. Ce qui n'a pas été traité repassera au prochain passage.`); };

  // 3. Tri par Haiku
  if (fresh.length) {
    const known = recentClusters(state, now);
    let tri = null;
    try { tri = claudeHaiku(triagePrompt(fresh, known)); } catch (e) {
      // Rien n'a été trié : tout redevient « non vu ». Une autre panne remonte (passage rouge, état non sauvé).
      releaseItems(state, fresh);
      if (!(e instanceof QuotaError)) throw e;
      hitQuota(e);
    }
    if (tri) {
      const low = (Array.isArray(tri.items) ? tri.items : []).filter((r) => r?.level === 'notable' && Number(r.score) > 0 && Number(r.score) < MIN_NOTABLE_SCORE).length;
      const groups = groupTriage(tri, fresh, state.clusters.map((c) => c.key));
      if (low) log(`${low} élément(s) notable(s) noté(s) sous ${MIN_NOTABLE_SCORE}/5`);
      log(`Tri : ${groups.map((g) => `${g.level}:${g.key}${g.level === 'notable' && g.score ? `(${g.score}/5)` : ''}`).join(', ') || 'rien à garder'}`);
      const res = await processEvents({ groups, state, now, board, voice, dry: DRY }, deps);
      if (res.quota) hitQuota(res.quota);
    }
  }

  if (!DRY) {
    const cards = await boardCards(board);

    // 4. Rédactions à la demande (étiquette « Rédiger » sur une carte sans brouillon)
    if (!quota) {
      const res = await processRequests({ cards, state, now, board, voice }, deps);
      if (res.quota) hitQuota(res.quota);
    }

    // 5. Réécritures demandées (étiquette « Réécrire »). Une carte sans brouillon relève de l'étape 4.
    const toRewrite = cards.filter((c) => c.idLabels.includes(board.labels.rewrite) && !isDraftless(c) && !(board.labels.draft && c.idLabels.includes(board.labels.draft)));
    for (const card of toRewrite.slice(0, MAX_REWRITES)) {
      if (quota) break;
      if (elapsed() > EXTRA_BUDGET_MS) { log('Budget de temps dépassé : réécritures reportées'); break; }
      try {
        if (card.name.startsWith('[LinkedIn]')) {
          // Brouillon LinkedIn : réécrit par Sonnet avec les règles LinkedIn
          const p = claudeSonnet(linkedinRewritePrompt({ voice, card })).posts?.[0];
          if (!p?.text?.trim()) throw new Error('brouillon LinkedIn invalide');
          const checked = proofread(p.text, { langue: voice.langue, claude: (q) => claudeSonnet(q, { timeoutMs: PROOFREAD_TIMEOUT_MS }), log });
          p.text = checked.text;
          const type = card.desc.match(/Type : (\w+)/)?.[1] ?? p.type;
          await commentCard(card.id, `Version avant réécriture :\n\n${card.desc}`);
          await updateCard(card.id, { name: `[LinkedIn] ${p.title || card.name.replace(/^\[LinkedIn\] /, '')}`, desc: `${p.text}\n\n### Sources (à mettre en premier commentaire)\n\n${rewriteSources(p.sources, card.desc).map((s) => `- ${s}`).join('\n')}\n\n---\nType : ${type} · Rédigé par : Claude Sonnet (réécriture) · Réécrit le ${parisTime(now.toISOString())}
${proofreadNote(checked)}` });
          await removeLabel(card.id, board.labels.rewrite);
          log(`Réécrit (LinkedIn) : ${card.name}`);
          if (checked.quota) hitQuota(checked.quota);
          continue;
        }
        // Réécriture : contrôles en code seulement (le texte des sources n'est plus sous la main).
        const out = await writeDraft(rewritePrompt({ voice, card }));
        if (!out) throw new Error('brouillon invalide');
        const d = out.draft;
        d.sources = rewriteSources(d.sources, card.desc); // pas de nouvelle URL venue du modèle
        const lang = /Langue : français/i.test(card.desc) ? 'fr' : 'en';
        const checked = proofreadFrench(d, lang, deps);
        const level = card.idLabels.includes(board.labels.urgent) ? 'urgent' : card.idLabels.includes(board.labels.fond) ? 'fond' : 'notable';
        await commentCard(card.id, `Version avant réécriture :\n\n${card.desc}`);
        await updateCard(card.id, { name: `[X] ${d.title || card.name.replace(/^\[X\] /, '')}`, desc: renderCard({ draft: d, level, leak: card.idLabels.includes(board.labels.leak), lang, model: 'Claude Haiku (réécriture)', detectedAt: now.toISOString(), review: out.review, langNote: checked.note }) });
        await removeLabel(card.id, board.labels.rewrite);
        log(`Réécrit : ${card.name}`);
        if (out.quota ?? checked.quota) hitQuota(out.quota ?? checked.quota);
      } catch (e) {
        // L'étiquette reste : la réécriture sera refaite au prochain passage.
        if (e instanceof QuotaError) hitQuota(e);
        else log(`Réécriture KO (${card.name}) :`, e.message);
      }
    }

    // 6. Post de fond si rien d'urgent depuis 24 h
    const last = Math.max(Date.parse(state.lastUrgentAt ?? 0) || 0, Date.parse(state.lastEvergreenAt ?? 0) || 0);
    if (!quota && now.getTime() - last >= EVERGREEN_HOURS * 3600e3 && elapsed() <= EXTRA_BUDGET_MS) {
      const ideas = cards.filter((c) => c.idList === board.lists.ideas);
      const mine = ideas.filter((c) => !c.idLabels.includes(board.labels.agent));
      const pool = mine.length ? mine : ideas;
      const idea = pool.sort((a, b) => (state.ideaUses[a.id] ?? 0) - (state.ideaUses[b.id] ?? 0))[0];
      if (idea) {
        // La source est choisie par le rédacteur : elle est rouverte par code, puis les faits sont relus dessus.
        // Page illisible : la carte porte « Source non relue ».
        let out = null;
        try {
          out = await writeDraft(evergreenPrompt({ voice, idea: `${idea.name}${idea.desc ? ` : ${idea.desc}` : ''}` }), {
            tools: ['WebSearch', 'WebFetch'],
            sources: (draft) => evergreenSources(draft, readArticles),
          });
        } catch (e) {
          if (!(e instanceof QuotaError)) throw e;
          hitQuota(e);
        }
        if (out?.quota) hitQuota(out.quota);
        if (out) {
          const card = await createCard(board, {
            list: 'review',
            name: `[X] ${out.draft.title || idea.name}`,
            desc: `Post de fond, thème : ${idea.name}\n\n${renderCard({ draft: out.draft, level: 'fond', leak: false, lang: 'en', model: out.model, detectedAt: now.toISOString(), review: out.review })}`,
            labels: ['fond'],
          });
          state.ideaUses[idea.id] = (state.ideaUses[idea.id] ?? 0) + 1;
          state.lastEvergreenAt = now.toISOString();
          log(`Post de fond : ${card.name}`);
        } else if (!quota) log('Post de fond : pas de brouillon (Claude indisponible ?)');
      }
    }
  }

  pruneClusters(state, now);
  const forgotten = pruneSeen(state, now);
  if (forgotten) log(`${forgotten} élément(s) sorti(s) des flux depuis plus de 14 jours, oublié(s)`);
  saveState(state);
  log(quota ? 'Passage terminé (quota Claude atteint : rédactions reportées).' : 'Passage terminé.');
}

main().catch(async (e) => {
  console.error(e);
  // Une vraie panne (pas un quota, traité plus haut) : l'Auteur est prévenu, le passage sort en rouge.
  await notify(`Veille en panne : ${String(e?.message ?? e).slice(0, 300)}\nLe passage s'est arrêté. Détail dans GitHub Actions.`, { force: true });
  process.exit(1);
});
