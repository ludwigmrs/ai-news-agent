// Boucle d'un passage, avec de faux services : aucun appel réel (modèle, Trello, Telegram).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processEvents, processRequests, writeDraft, evergreenSources, proofreadFrench } from '../lib/passage.mjs';
import { emptyState, takeNew, itemKey, MAX_TRIES } from '../lib/logic.mjs';
import { QuotaError } from '../lib/services.mjs';
import { triagePrompt, draftPrompt } from '../lib/prompts.mjs';

const now = new Date('2026-12-02T10:00:00Z');
const voice = { voice: 'voix', example: 'exemple', learned: '' };
const item = (id, extra = {}) => ({ id, sourceId: 's', sourceName: 'Source', category: 'officiel', title: `Titre ${id}`, link: `https://exemple.test/${id}`, date: '2026-12-02T09:00:00Z', summary: `Résumé ${id}`, ...extra });
const group = (key, level, items, extra = {}) => ({ key, title: `Événement ${key}`, level, leak: false, major: false, items, ...extra });
const goodDraft = () => ({ title: 'Titre du brouillon', variants: [{ angle: 'factuelle', text: 'Un fait.' }, { angle: 'réaction', text: 'Un avis.' }], thread: [], sources: ['https://modele.invalid/x'] });
const board = { labels: { urgent: 'L-urgent', notable: 'L-notable', leak: 'L-leak', rewrite: 'L-rewrite', draft: 'L-draft', fond: 'L-fond' } };

/** Faux services : note tout ce qui est appelé. `claude` : fonction appelée à chaque demande au modèle. */
function fakes({ claude = () => goodDraft(), elapsed = () => 0 } = {}) {
  const calls = { claude: [], cards: [], comments: [], updates: [], removed: [], alerts: [], logs: [], saves: 0, read: 0 };
  return {
    calls,
    deps: {
      claude: (prompt, opts) => { calls.claude.push(prompt); return claude(prompt, opts, calls.claude.length); },
      createCard: async (_b, card) => { calls.cards.push(card); return { id: `card-${calls.cards.length}`, shortUrl: 'https://trello.test/c' }; },
      commentCard: async (id, text) => { calls.comments.push({ id, text }); },
      updateCard: async (id, fields) => { calls.updates.push({ id, ...fields }); },
      removeLabel: async (id, label) => { calls.removed.push({ id, label }); },
      readArticles: async () => { calls.read++; return {}; },
      notify: async (text) => { calls.alerts.push(text); },
      log: (...a) => { calls.logs.push(a.join(' ')); },
      saveState: () => { calls.saves++; },
      elapsed,
    },
  };
}

/** État où les éléments des groupes ont été marqués « vus », comme après takeNew. */
function seenState(groups) {
  const state = emptyState();
  state.bootstrapped = true;
  takeNew(state, groups.flatMap((g) => g.items), now);
  return state;
}

test('notable : carte sans brouillon, sans appel au modèle ni lecture d\'article', async () => {
  const groups = [group('outil', 'notable', [item('a'), item('b')])];
  const state = seenState(groups);
  const { deps, calls } = fakes();
  const res = await processEvents({ groups, state, now, board, voice }, deps);
  assert.equal(calls.claude.length, 0);
  assert.equal(calls.read, 0);
  assert.equal(calls.cards.length, 1);
  const card = calls.cards[0];
  assert.equal(card.name, '[X] Événement outil');
  assert.deepEqual(card.labels, ['notable']);
  assert.match(card.desc, /Sans brouillon/);
  assert.match(card.desc, /Résumé a/);
  assert.match(card.desc, /- https:\/\/exemple\.test\/a\n- https:\/\/exemple\.test\/b/);
  assert.doesNotMatch(card.desc, /### Variante/);
  assert.equal(state.clusters[0].cardId, 'card-1');
  assert.equal(state.clusters[0].items.length, 2, 'les éléments sont gardés pour rédiger à la demande');
  assert.equal(res.quota, null);
  assert.equal(calls.alerts.length, 0);
});

test('urgent : rédigé tout de suite, relu, carte et alerte', async () => {
  const groups = [group('modele', 'urgent', [item('a')])];
  const state = seenState(groups);
  const { deps, calls } = fakes({ claude: (p) => (/Tu es relecteur/.test(p) ? { problems: [] } : goodDraft()) });
  await processEvents({ groups, state, now, board, voice }, deps);
  assert.equal(calls.claude.length, 2, 'un brouillon puis une relecture');
  assert.deepEqual(calls.cards[0].labels, ['urgent']);
  assert.match(calls.cards[0].desc, /### Variante 1/);
  assert.match(calls.cards[0].desc, /Réponse programmée \(2e post du même fil\) : Source: https:\/\/exemple\.test\/a/);
  assert.doesNotMatch(calls.cards[0].desc, /modele\.invalid/, 'jamais une URL choisie par le modèle');
  assert.equal(calls.alerts.length, 1);
  assert.equal(state.lastUrgentAt, now.toISOString());
});

test('brouillon en échec : éléments libérés, essai compté, ligne de journal', async () => {
  const groups = [group('modele', 'urgent', [item('a'), item('b')])];
  const state = seenState(groups);
  const { deps, calls } = fakes({ claude: () => ({ variants: [] }) });
  await processEvents({ groups, state, now, board, voice }, deps);
  assert.equal(calls.cards.length, 0);
  for (const it of groups[0].items) {
    assert.equal(state.seen[itemKey(it)], undefined, 'l\'élément repassera au prochain passage');
    assert.equal(state.retries[itemKey(it)].n, 1);
  }
  assert.ok(calls.logs.some((l) => /Brouillon impossible pour modele.*reporté.*essai 1\/3/.test(l)), calls.logs.join('\n'));
});

test('brouillon en échec : abandon après 3 essais, avec une ligne de journal', async () => {
  const groups = [group('modele', 'urgent', [item('a')])];
  const state = seenState(groups);
  const key = itemKey(groups[0].items[0]);
  const { deps, calls } = fakes({ claude: () => ({ variants: [] }) });
  for (let n = 1; n <= MAX_TRIES; n++) {
    state.seen[key] = now.toISOString(); // l'élément revient au passage suivant
    await processEvents({ groups, state, now, board, voice }, deps);
  }
  assert.ok(state.seen[key], 'abandonné : il reste « vu »');
  assert.equal(state.retries[key], undefined);
  assert.ok(calls.logs.some((l) => /abandonné après 3 essais/.test(l)), calls.logs.join('\n'));
});

test('plafond de notables : éléments libérés et ligne de journal', async () => {
  const groups = [group('n1', 'notable', [item('a')]), group('n2', 'notable', [item('b')]), group('n3', 'notable', [item('c')])];
  const state = seenState(groups);
  const { deps, calls } = fakes();
  await processEvents({ groups, state, now, board, voice, limits: { maxNotable: 2 } }, deps);
  assert.equal(calls.cards.length, 2);
  const kept = new Set(state.clusters.map((c) => c.key));
  const late = groups.find((g) => !kept.has(g.key));
  assert.equal(state.seen[itemKey(late.items[0])], undefined);
  assert.equal(state.retries[itemKey(late.items[0])], undefined, 'le plafond ne compte pas d\'essai');
  assert.ok(calls.logs.some((l) => new RegExp(`Plafond.*${late.key}.*reporté`).test(l)), calls.logs.join('\n'));
});

test('plafond de notables : un sujet reporté autant de fois qu\'il faut n\'est jamais abandonné', async () => {
  const groups = [group('n1', 'notable', [item('a')]), group('n2', 'notable', [item('b')])];
  const { deps, calls } = fakes();
  const state = seenState(groups);
  for (let i = 0; i < MAX_TRIES + 2; i++) {
    state.clusters = [];
    takeNew(state, groups.flatMap((g) => g.items), now);
    await processEvents({ groups, state, now, board, voice, limits: { maxNotable: 1 } }, deps);
    assert.equal(state.seen[itemKey(item('b'))], undefined, `passage ${i + 1} : toujours « non vu »`);
  }
  assert.ok(!calls.logs.some((l) => /abandonné/.test(l)), calls.logs.join('\n'));
});

test('« Rédiger » : une carte en échec passe après les autres, puis l\'étiquette est retirée avec un commentaire', async () => {
  const ok = '### Sources\n\n- https://exemple.test/a\n';
  const bad = { id: 'vide', name: '[X] Sans source', desc: 'Rien ici.', idLabels: ['L-draft'] };
  const cards = [bad, ...['1', '2', '3'].map((id) => ({ id, name: `[X] Carte ${id}`, desc: ok, idLabels: ['L-draft'] }))];
  const state = emptyState();
  const claude = (p) => (/Tu es relecteur/.test(p) ? { problems: [] } : goodDraft());

  const p1 = fakes({ claude });
  await processRequests({ cards, state, now, board, voice }, p1.deps);
  assert.deepEqual(p1.calls.updates.map((u) => u.id), ['1', '2'], 'la carte en échec prend une place au premier passage');
  assert.equal(state.requestFails.vide, 1);

  const p2 = fakes({ claude });
  await processRequests({ cards, state, now, board, voice }, p2.deps);
  assert.deepEqual(p2.calls.updates.map((u) => u.id), ['1', '2', '3'], 'ensuite elle passe après les autres');
  assert.equal(state.requestFails.vide, 1, 'pas essayée ce passage-là');

  const seule = fakes({ claude });
  for (let i = 1; i < MAX_TRIES; i++) await processRequests({ cards: [bad], state, now, board, voice }, seule.deps);
  assert.deepEqual(seule.calls.removed, [{ id: 'vide', label: 'L-draft' }]);
  assert.match(seule.calls.comments[0].text, /abandonnée après 3 essais : aucune source sur la carte/);
  assert.equal(state.requestFails.vide, undefined);
});

test('importance : l\'urgent passe avant les notables, le plus repris avant le reste', async () => {
  const groups = [
    group('petit', 'notable', [item('a')]),
    group('repris', 'notable', [item('b'), item('c', { sourceId: 's2' })]),
    group('gros', 'urgent', [item('d')]),
  ];
  const state = seenState(groups);
  const { deps, calls } = fakes({ claude: (p) => (/Tu es relecteur/.test(p) ? { problems: [] } : goodDraft()) });
  await processEvents({ groups, state, now, board, voice, limits: { maxNotable: 1 } }, deps);
  assert.deepEqual(state.clusters.map((c) => c.key), ['gros', 'repris']);
});

test('quota : pas de second essai, arrêt des rédactions, éléments libérés sans essai compté', async () => {
  const groups = [group('u1', 'urgent', [item('a')]), group('u2', 'urgent', [item('b')]), group('n1', 'notable', [item('c')])];
  const state = seenState(groups);
  const { deps, calls } = fakes({ claude: () => { throw new QuotaError('limite', '15:00'); } });
  const res = await processEvents({ groups, state, now, board, voice }, deps);
  assert.ok(res.quota instanceof QuotaError);
  assert.equal(calls.claude.length, 1, 'un seul appel : ni second essai, ni brouillon suivant');
  assert.equal(state.seen[itemKey(groups[0].items[0])], undefined);
  assert.equal(state.seen[itemKey(groups[1].items[0])], undefined);
  assert.deepEqual(state.retries, {}, 'le quota ne compte pas comme un essai');
  assert.equal(calls.cards.length, 1, 'le notable a sa carte : elle ne demande pas le modèle');
  assert.deepEqual(calls.cards[0].labels, ['notable']);
});

test('quota pendant la relecture : le brouillon déjà rédigé est gardé, marqué non vérifié', async () => {
  const { deps } = fakes({ claude: (p) => { if (/Tu es relecteur/.test(p)) throw new QuotaError('limite'); return goodDraft(); } });
  const out = await writeDraft('consigne', { sources: 'sources' }, deps);
  assert.ok(out.quota instanceof QuotaError);
  assert.equal(out.review.unchecked, true);
  assert.equal(out.draft.variants.length, 2);
});

test('budget de temps dépassé : l\'urgent est reporté sans essai compté, le notable a sa carte', async () => {
  const groups = [group('u1', 'urgent', [item('a')]), group('n1', 'notable', [item('b')])];
  const state = seenState(groups);
  const { deps, calls } = fakes({ elapsed: () => 11 * 60e3 });
  await processEvents({ groups, state, now, board, voice }, deps);
  assert.equal(calls.claude.length, 0);
  assert.equal(state.seen[itemKey(groups[0].items[0])], undefined);
  assert.deepEqual(state.retries, {});
  assert.equal(calls.cards.length, 1);
});

test('doublon : sources ajoutées à la carte existante, gardées pour une rédaction à la demande', async () => {
  const groups = [group('outil', 'notable', [item('a')])];
  const state = seenState(groups);
  const { deps, calls } = fakes();
  await processEvents({ groups, state, now, board, voice }, deps);
  await processEvents({ groups: [group('outil', 'notable', [item('z')])], state, now, board, voice }, deps);
  assert.equal(calls.cards.length, 1);
  assert.equal(calls.comments.length, 1);
  assert.deepEqual(state.clusters[0].items.map((i) => i.link), ['https://exemple.test/a', 'https://exemple.test/z']);
});

test('étiquette « Rédiger » : brouillon, relecture, carte mise à jour, étiquette retirée', async () => {
  const groups = [group('outil', 'notable', [item('a')])];
  const state = seenState(groups);
  const first = fakes();
  await processEvents({ groups, state, now, board, voice }, first.deps);
  const card = { id: 'card-1', name: first.calls.cards[0].name, desc: first.calls.cards[0].desc, idLabels: ['L-notable', 'L-draft'] };

  const { deps, calls } = fakes({ claude: (p) => (/Tu es relecteur/.test(p) ? { problems: [] } : goodDraft()) });
  const res = await processRequests({ cards: [card], state, now, board, voice }, deps);
  assert.equal(res.quota, null);
  assert.equal(calls.read, 1, 'les articles sont lus');
  assert.equal(calls.claude.length, 2, 'brouillon puis relecture des faits');
  assert.match(calls.claude[0], /Résumé a/, 'le rédacteur reçoit les sources gardées dans l\'état');
  assert.equal(calls.updates.length, 1);
  assert.equal(calls.updates[0].name, '[X] Titre du brouillon');
  assert.match(calls.updates[0].desc, /### Variante 1/);
  assert.match(calls.updates[0].desc, /Niveau : notable/);
  assert.match(calls.updates[0].desc, /- https:\/\/exemple\.test\/a/);
  assert.doesNotMatch(calls.updates[0].desc, /modele\.invalid|Sans brouillon/);
  assert.deepEqual(calls.removed, [{ id: 'card-1', label: 'L-draft' }]);
  assert.equal(state.clusters[0].items, undefined, 'plus besoin de garder les éléments');
});

test('« Rédiger » : état perdu → sources lues sur la carte ; plafond par passage ; « Réécrire » sur une carte sans brouillon', async () => {
  const desc = 'Sans brouillon. Pour en demander un…\n\n### Sources\n\n- https://exemple.test/a\n\n---\nNiveau : notable · Langue : français · Sans brouillon';
  const cards = ['1', '2', '3', '4'].map((id) => ({ id, name: `[X] Carte ${id}`, desc, idLabels: ['L-notable', id === '1' ? 'L-rewrite' : 'L-draft'] }));
  const { deps, calls } = fakes({ claude: (p) => (/Tu es relecteur/.test(p) ? { problems: [] } : goodDraft()) });
  await processRequests({ cards, state: emptyState(), now, board, voice }, deps);
  assert.equal(calls.updates.length, 3, 'trois rédactions au plus par passage');
  assert.match(calls.claude[0], /https:\/\/exemple\.test\/a/);
  assert.match(calls.claude[0], /Langue : français/);
  assert.deepEqual(calls.removed[0], { id: '1', label: 'L-rewrite' });
  assert.ok(calls.logs.some((l) => /1 rédaction\(s\) à la demande reportée\(s\)/.test(l)), calls.logs.join('\n'));
});

test('« Rédiger » : étiquette absente du tableau → rien ne plante ; quota → arrêt, étiquette gardée', async () => {
  const card = { id: '1', name: '[X] Carte', desc: '### Sources\n\n- https://exemple.test/a\n', idLabels: ['L-draft'] };
  const none = fakes();
  const res = await processRequests({ cards: [card], state: emptyState(), now, board: { labels: { ...board.labels, draft: null } }, voice }, none.deps);
  assert.equal(res.quota, null);
  assert.equal(none.calls.claude.length, 0);

  const q = fakes({ claude: () => { throw new QuotaError('limite'); } });
  const res2 = await processRequests({ cards: [card, { ...card, id: '2' }], state: emptyState(), now, board, voice }, q.deps);
  assert.ok(res2.quota instanceof QuotaError);
  assert.equal(q.calls.claude.length, 1);
  assert.deepEqual(q.calls.removed, []);
  assert.deepEqual(q.calls.updates, []);
});

test('lien externe dans un tweet : problème signalé, correction demandée, reste noté sur la carte', async () => {
  const withLink = { ...goodDraft(), variants: [{ angle: 'factuelle', text: 'Un fait. https://exemple.test/a' }, { angle: 'réaction', text: 'Un avis.' }] };
  const { deps, calls } = fakes({ claude: () => withLink });
  const out = await writeDraft('consigne', {}, deps);
  assert.equal(calls.claude.length, 2, 'brouillon puis une correction');
  assert.match(calls.claude[1], /lien externe dans le tweet/);
  assert.ok(out.review.rules.some((r) => /Variante 1 : lien externe/.test(r)));
});

test('post de fond : la source du brouillon est ouverte par code ; illisible → « Source non relue »', async () => {
  const read = async (items) => ({ [items[0].link]: 'Texte de la page.' });
  const block = await evergreenSources({ sources: ['https://exemple.test/doc', 'pas-une-url'] }, read);
  assert.match(block, /https:\/\/exemple\.test\/doc/);
  assert.match(block, /Texte de la page\./);
  assert.equal(await evergreenSources({ sources: ['https://exemple.test/doc'] }, async () => ({})), null);
  assert.equal(await evergreenSources({ sources: [] }, read), null);

  const { deps, calls } = fakes({ claude: (p) => (/Tu es relecteur/.test(p) ? { problems: [] } : goodDraft()) });
  const unread = await writeDraft('consigne', { sources: async () => null }, deps);
  assert.equal(unread.review.unread, true);
  assert.equal(calls.claude.length, 1, 'pas de relecture sans texte de source');
  const checked = await writeDraft('consigne', { sources: async (d) => `source de ${d.title}` }, deps);
  assert.equal(checked.review.unread, false);
  assert.match(calls.claude.at(-1), /source de Titre du brouillon/);
});

test('consignes : tri sans champ « reason », notable jugé sur la viralité, pas de lien dans un tweet', () => {
  const tri = triagePrompt([item('a')], []);
  assert.doesNotMatch(tri, /"reason"/);
  assert.match(tri, /potentiel viral sur X/);
  assert.match(tri, /En cas de doute entre "notable" et "ignore", choisis "ignore"/);
  assert.match(tri, /article d'opinion.*n'est jamais une fuite/);
  const draft = draftPrompt({ voice, cluster: { title: 'Sujet (fuite non confirmée)', leak: true }, items: [item('a')], lang: 'en', withThread: false, articles: {} });
  assert.match(draft, /Aucun lien dans un tweet/);
  assert.equal(draft.match(/fuite non confirmée/gi).length, 1, 'la mention de fuite n\'est pas doublée');
});

test('plafond par 24 h : les cartes notables déjà créées dans la journée comptent, le reste est reporté', async () => {
  const groups = [group('n1', 'notable', [item('a')], { score: 4 }), group('n2', 'notable', [item('b')], { score: 5 })];
  const state = seenState(groups);
  state.clusters = [{ key: 'hier', level: 'notable', firstSeen: '2026-12-01T09:00:00Z', sources: [] }, { key: 'matin', level: 'notable', firstSeen: '2026-12-02T06:00:00Z', sources: [] }];
  const { deps, calls } = fakes();
  await processEvents({ groups, state, now, board, voice, limits: { maxNotablePerDay: 2 } }, deps);
  assert.deepEqual(calls.cards.map((c) => c.name), ['[X] Événement n2'], 'une seule place : le mieux noté la prend');
  assert.equal(state.seen[itemKey(item('a'))], undefined, 'reporté : redevient « non vu »');
  assert.equal(state.retries[itemKey(item('a'))], undefined);
  assert.ok(calls.logs.some((l) => /Plafond de 2 notables par 24 h atteint : n1 reporté/.test(l)), calls.logs.join('\n'));
});

test('tri : la consigne demande une note et annonce le seuil', () => {
  const p = triagePrompt([item('a')], []);
  assert.match(p, /"score":0/);
  assert.match(p, /seuls 4 et 5 donnent une carte/);
});

test('proofreadFrench : seuls les brouillons en français sont relus', () => {
  const draft = { variants: [{ text: 'x' }] };
  let n = 0;
  const deps = { proofreadTweets: () => { n++; return { note: 'note', quota: null }; } };
  assert.deepEqual(proofreadFrench(draft, 'en', deps), { note: '', quota: null });
  assert.deepEqual(proofreadFrench(draft, 'fr', {}), { note: '', quota: null });
  assert.equal(proofreadFrench(draft, 'fr', deps).note, 'note');
  assert.equal(n, 1);
});
