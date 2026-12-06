import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, takeNew, employerNames, mentionsEmployer, updateHealth, renderCard, renderAlert, validDraft, feedSources, urlList, rewriteSources, tweetLength, draftProblems, factProblems, renderReview, pruneSeen, deferItems, releaseItems, groupTriage, sortGroups, recentNotables, MIN_NOTABLE_SCORE, leakTitle, externalLinks, renderNotableCard, isDraftless, cardItems, itemKey, MAX_TRIES } from '../lib/logic.mjs';

const now = new Date('2026-11-28T12:00:00Z');
const item = (id, date) => ({ sourceId: 's', id, title: id, link: `https://x/${id}`, summary: '', date });

// F4 : la source affichée vient du flux, jamais du modèle.
test('feedSources : liens des éléments, dédoublonnés, sans URL du modèle', () => {
  assert.deepEqual(feedSources([item('a'), item('a'), item('b')]), ['https://x/a', 'https://x/b']);
});

test('rewriteSources : garde les sources de la carte, refuse une nouvelle URL du modèle', () => {
  const desc = `### Variante 1 (a)\n\ntexte https://dans-le-texte\n\n### Sources\n\n- https://x/a\n- https://x/b\n\n---\nNiveau : notable`;
  assert.deepEqual(rewriteSources(['https://evil', 'https://x/a', 'https://dans-le-texte'], desc), ['https://x/a', 'https://x/b', 'https://dans-le-texte']);
  const li = `Texte\n\n### Sources (à mettre en premier commentaire)\n\n- https://li/1\n- Rapport UNESCO 2025 : https://unesco/r\n\n---\nType : cas`;
  assert.deepEqual(rewriteSources({ url: 'https://evil' }, li), ['https://li/1', 'Rapport UNESCO 2025 : https://unesco/r']);
  const opinion = `Texte\n\n### Sources (à mettre en premier commentaire)\n\n- (aucune : post d'opinion)\n\n---\nType : opinion`;
  assert.deepEqual(rewriteSources(['https://evil'], opinion), ["(aucune : post d'opinion)"]);
});

test('urlList : un champ sources mal formé ne fait pas planter le rendu', () => {
  for (const bad of [{ url: 'https://evil' }, 42, true, null, undefined, 'https://evil']) assert.deepEqual(urlList(bad), []);
  assert.deepEqual(urlList(['https://ok', 'javascript:alert(1)', 3]), ['https://ok']);
  const draft = { variants: [{ angle: 'a', text: 't' }], sources: { url: 'https://evil' } };
  assert.match(renderAlert({ draft, cardUrl: 'c' }), /Source : -/);
  assert.match(renderCard({ draft, level: 'fond', lang: 'en', model: 'm', detectedAt: now.toISOString() }), /### Sources/);
});

test('takeNew : ignore le déjà vu et le trop ancien, garde le sans date', () => {
  const state = emptyState();
  state.seen['s:old-seen'] = 'x';
  const fresh = takeNew(state, [item('old-seen', null), item('recent', '2026-11-28T08:00:00Z'), item('ancien', '2026-11-01T00:00:00Z'), item('sans-date', null)], now);
  assert.deepEqual(fresh.map((i) => i.id), ['recent', 'sans-date']);
  assert.ok(state.seen['s:ancien'], 'l\'ancien est marqué vu pour ne pas revenir');
  assert.deepEqual(takeNew(state, [item('recent', '2026-11-28T08:00:00Z')], now), []);
});

test('employeur : "aucun" désactive, les variantes sont détectées sans casse', () => {
  assert.deepEqual(employerNames('aucun'), []);
  const names = employerNames('Acme Corp, Acme');
  assert.ok(mentionsEmployer({ title: 'acme adopte Claude', summary: '', link: '' }, names));
  assert.ok(!mentionsEmployer({ title: 'OpenAI lance GPT-6', summary: '', link: '' }, names));
});

test('santé : alerte au 6e échec, une seule fois, puis retour à la normale', () => {
  const state = emptyState();
  const results = Array.from({ length: 7 }, () => updateHealth(state, 'a', false, 'HTTP 500'));
  assert.deepEqual(results, [null, null, null, null, null, 'down', null]);
  assert.equal(updateHealth(state, 'a', true), 'up');
  assert.equal(updateHealth(state, 'a', true), null);
});

test('rendu de carte et d\'alerte', () => {
  const draft = { title: 'Claude 6', variants: [{ angle: 'factuelle', text: 'A' }, { angle: 'réaction', text: 'B' }], thread: ['t1', 't2'], sources: ['https://s'] };
  const desc = renderCard({ draft, level: 'urgent', leak: true, lang: 'en', model: 'Claude Haiku', detectedAt: now.toISOString() });
  assert.match(desc, /Fuite non confirmée/);
  assert.match(desc, /### Fil/);
  assert.match(desc, /- https:\/\/s/);
  const alert = renderAlert({ draft, cardUrl: 'https://trello/c', leak: false });
  assert.match(alert, /^URGENT : Claude 6/);
  assert.match(alert, /Carte : https:\/\/trello\/c/);
});

test('tweetLength : un lien compte 23 caractères, un caractère accentué 1', () => {
  assert.equal(tweetLength('été'), 3);
  assert.equal(tweetLength(`voir https://exemple.com/${'a'.repeat(200)}`), 5 + 23);
  assert.equal(tweetLength('a — b “c” d’e'), 13, 'tirets et guillemets typographiques valent 1');
  assert.equal(tweetLength('…→€'), 6, 'ces caractères valent 2 sur X');
  assert.deepEqual(draftProblems({ variants: [{ text: 'Gemini™ © 2026' }] }), [], '™ et © ne sont pas des emoji');
});

test('draftProblems : longueur, emoji, hashtag, mots interdits, question générique, fil numéroté', () => {
  const ok = { variants: [{ text: 'Claude Code ships REVIEW.md support. Ranked #1 on the benchmark, per Anthropic.' }], thread: ['First tweet.', '2026 was the year of agents.'] };
  assert.deepEqual(draftProblems(ok), []);
  const bad = {
    variants: [{ text: 'a'.repeat(281) }, { text: 'A real game-changer 🚀 #AI' }, { text: 'Une révolution. What do you think?' }],
    thread: ['1/ Start', 'Fine'],
  };
  assert.deepEqual(draftProblems(bad), [
    'Variante 1 : 281 caractères (maximum 280)',
    'Variante 2 : emoji', 'Variante 2 : hashtag', 'Variante 2 : « game changer »',
    'Variante 3 : « révolution »', 'Variante 3 : question générique en fin de post',
    'Fil, tweet 1 : numérotation « 1/ »',
  ]);
  assert.deepEqual(draftProblems({ variants: [{ text: 'a'.repeat(280) }], thread: 'pas une liste' }), []);
});

test('factProblems : réponse du relecteur bornée et nettoyée', () => {
  for (const bad of [null, {}, { problems: 'x' }, { problems: [null, 3, { claim: '' }] }]) assert.deepEqual(factProblems(bad), []);
  assert.deepEqual(factProblems({ problems: [{ where: 'variante 1', claim: '40 % plus rapide', why: 'absent des sources' }, { claim: 'x\ny' }] }),
    ['variante 1 : « 40 % plus rapide » (absent des sources)', 'Brouillon : « x y »']);
  assert.equal(factProblems({ problems: Array.from({ length: 20 }, () => ({ claim: 'c'.repeat(999) })) }).length, 6);
});

test('carte : bloc de relecture et articles lus, sans gêner la lecture des sources', () => {
  const draft = { variants: [{ angle: 'a', text: 't' }], sources: ['https://s'] };
  const base = { draft, level: 'notable', lang: 'en', model: 'm', detectedAt: now.toISOString() };
  assert.doesNotMatch(renderCard({ ...base, review: { rules: [], facts: [] } }), /Relecture/);
  const desc = renderCard({ ...base, read: { done: 1, total: 2 }, review: { rules: ['Variante 1 : emoji'], facts: ['variante 1 : « x »'], fixed: true } });
  assert.match(desc, /### Relecture automatique/);
  assert.match(desc, /- Variante 1 : emoji/);
  assert.match(desc, /corrigé une fois/);
  assert.match(desc, /Articles lus : 1\/2/);
  assert.deepEqual(rewriteSources([], desc), ['https://s']);
  assert.match(renderReview({ facts: ['f'], fixed: false }), /NON corrigés/);
  assert.match(renderReview({ unchecked: true }), /Relecteur indisponible/);
});

test('validDraft refuse un brouillon vide', () => {
  assert.ok(!validDraft({ variants: [] }));
  assert.ok(!validDraft({ variants: [{ text: ' ' }] }));
  assert.ok(validDraft({ variants: [{ text: 'ok' }] }));
});

test('takeNew : la date d\'un élément déjà vu suit sa présence dans le flux', () => {
  const state = emptyState();
  state.seen['s:a'] = '2026-11-01T00:00:00.000Z';
  assert.deepEqual(takeNew(state, [item('a', null)], now), []);
  assert.equal(state.seen['s:a'], now.toISOString());
});

test('pruneSeen : oublie ce qui a quitté les flux depuis plus de 14 jours, garde le reste', () => {
  const state = emptyState();
  state.seen = { vieux: '2026-11-01T00:00:00.000Z', recent: '2026-11-20T00:00:00.000Z', bizarre: true };
  state.retries = { vieux: { n: 1, at: '2026-11-01T00:00:00.000Z' }, recent: { n: 2, at: '2026-11-27T00:00:00.000Z' }, casse: 2 };
  assert.equal(pruneSeen(state, now), 1);
  assert.deepEqual(Object.keys(state.seen).sort(), ['bizarre', 'recent']);
  assert.equal(state.seen.bizarre, now.toISOString(), 'valeur illisible : gardée et datée');
  assert.deepEqual(Object.keys(state.retries), ['recent']);
  const old = { bootstrapped: true, seen: {}, clusters: [] }; // état d'avant, sans compteur d'essais
  assert.equal(pruneSeen(old, now), 0);
});

test('deferItems : libère et compte, abandonne au 3e essai ; releaseItems ne compte pas', () => {
  const state = emptyState();
  const it = item('a', null);
  const key = itemKey(it);
  for (let n = 1; n < MAX_TRIES; n++) {
    takeNew(state, [it], now);
    const r = deferItems(state, [it], now);
    assert.equal(r.released.length, 1);
    assert.equal(r.tries, n);
    assert.equal(state.seen[key], undefined);
  }
  takeNew(state, [it], now);
  const last = deferItems(state, [it], now);
  assert.deepEqual([last.released.length, last.dropped.length, last.tries], [0, 1, MAX_TRIES]);
  assert.ok(state.seen[key]);
  assert.equal(state.retries[key], undefined);

  releaseItems(state, [it]);
  assert.equal(state.seen[key], undefined);
  assert.deepEqual(state.retries, {});
});

test('groupTriage : regroupe par événement, ignore les réponses mal formées', () => {
  const fresh = [item('a', null), item('b', null), item('c', null)];
  const groups = groupTriage({ items: [
    { n: 1, level: 'notable', cluster: 'x', cluster_title: 'X' },
    { n: 2, level: 'urgent', cluster: 'x', leak: true },
    { n: 3, level: 'ignore', cluster: 'y' },
    { n: 9, level: 'urgent', cluster: 'z' },
    { n: 1, level: 'notable', cluster: 'x' },
    null,
  ] }, fresh);
  assert.equal(groups.length, 1);
  assert.deepEqual([groups[0].key, groups[0].title, groups[0].level, groups[0].leak, groups[0].items.length], ['x', 'X', 'urgent', true, 2]);
  assert.deepEqual(groupTriage({}, fresh), []);
});

test('sortGroups : urgent, puis majeur, puis nombre de sources, puis date', () => {
  const g = (key, level, major, items) => ({ key, level, major, items });
  const d = (id, date, sourceId = 's') => ({ ...item(id, date), sourceId });
  const sorted = sortGroups([
    g('vieux', 'notable', false, [d('1', '2026-11-27T00:00:00Z')]),
    g('recent', 'notable', false, [d('2', '2026-11-28T00:00:00Z')]),
    g('repris', 'notable', false, [d('3', '2026-11-26T00:00:00Z'), d('4', '2026-11-26T00:00:00Z', 's2')]),
    g('majeur', 'urgent', true, [d('5', '2026-11-26T00:00:00Z')]),
    g('urgent', 'urgent', false, [d('6', '2026-11-28T00:00:00Z')]),
  ]);
  assert.deepEqual(sorted.map((x) => x.key), ['majeur', 'urgent', 'repris', 'recent', 'vieux']);
});

test('fuite : la mention n\'est pas répétée quand le titre la porte déjà', () => {
  assert.equal(leakTitle('Claude 6', true), 'Claude 6 (fuite non confirmée)');
  assert.equal(leakTitle('Claude 6 (fuite non confirmée)', true), 'Claude 6 (fuite non confirmée)');
  assert.equal(leakTitle('Claude 6', false), 'Claude 6');
  const draft = { title: 'Claude 6 (Fuite non confirmée)', variants: [{ angle: 'a', text: 't' }], sources: [] };
  assert.equal(renderAlert({ draft, cardUrl: 'c', leak: true }).split('\n')[0], 'URGENT : Claude 6 (Fuite non confirmée)');
});

test('lien dans un tweet : tout lien externe est signalé, un tweet cité est permis', () => {
  assert.deepEqual(externalLinks('Voir https://x.com/karpathy/status/123456 et https://twitter.com/a/status/9?s=20'), []);
  assert.deepEqual(externalLinks('Voir https://exemple.test/a puis http://b.test.'), ['https://exemple.test/a', 'http://b.test.']);
  assert.deepEqual(externalLinks('Profil https://x.com/karpathy'), ['https://x.com/karpathy'], 'un profil n\'est pas un tweet cité');
  const problems = draftProblems({
    variants: [{ angle: 'a', text: 'Cité : https://x.com/a/status/1' }, { angle: 'b', text: 'Lire https://exemple.test/a' }],
    thread: ['Début', 'Source: https://exemple.test/a'],
  });
  assert.deepEqual(problems.map((p) => p.split(' : ')[0]), ['Variante 2', 'Fil, tweet 2']);
  assert.match(problems[0], /lien externe dans le tweet/);
});

test('carte X : la source part en réponse programmée, pas dans le tweet', () => {
  const draft = { variants: [{ angle: 'a', text: 'A' }], sources: ['https://s/1', 'https://s/2'] };
  const desc = renderCard({ draft, level: 'notable', lang: 'en', model: 'm', detectedAt: now.toISOString() });
  assert.match(desc, /^Réponse programmée \(2e post du même fil\) : Source: https:\/\/s\/1$/m);
  assert.deepEqual(rewriteSources([], desc), ['https://s/1', 'https://s/2'], 'la liste des sources reste lisible');
  assert.doesNotMatch(renderCard({ draft: { ...draft, sources: [] }, level: 'fond', lang: 'en', model: 'm', detectedAt: now.toISOString() }), /Réponse programmée/);
  assert.match(renderReview({ rules: [], facts: [], unread: true }), /Source non relue/);
});

test('carte notable sans brouillon : résumé, liens, repérable, relisible pour rédiger', () => {
  const items = [{ ...item('a', null), sourceName: 'Blog', summary: 'Un résumé.' }, { ...item('b', null), sourceName: 'HN', summary: '' }];
  const desc = renderNotableCard({ items, leak: true, lang: 'fr', detectedAt: now.toISOString() });
  assert.match(desc, /Fuite non confirmée/);
  assert.match(desc, /- \[Blog\] a : Un résumé\./);
  assert.match(desc, /« Rédiger »/);
  assert.match(desc, /Langue : français/);
  const card = { name: '[X] Sujet', desc };
  assert.ok(isDraftless(card));
  assert.ok(!isDraftless({ name: '[X] Sujet', desc: '### Variante 1 (a)\n\nSans brouillon ?' }));
  assert.ok(!isDraftless({ name: '[LinkedIn] Sujet', desc }));
  assert.deepEqual(cardItems(card, null).map((i) => [i.link, i.title, i.category]), [['https://x/a', 'Sujet', 'fr'], ['https://x/b', 'Sujet', 'fr']]);
  assert.deepEqual(cardItems(card, { items: [items[0]] }), [items[0]]);
});

test('groupTriage : un notable noté sous le seuil n\'a pas de carte, sauf urgent, sans note ou déjà connu', () => {
  const fresh = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => item(id, null));
  const groups = groupTriage({ items: [
    { n: 1, level: 'notable', cluster: 'faible', score: 3 },
    { n: 2, level: 'notable', cluster: 'bon', score: 4 },
    { n: 3, level: 'urgent', cluster: 'urgent', score: 0 },
    { n: 4, level: 'notable', cluster: 'sans-note' },
    { n: 5, level: 'notable', cluster: 'connu', score: 2 },
    { n: 6, level: 'notable', cluster: 'bon', score: 2 },
  ] }, fresh, ['connu']);
  assert.deepEqual(groups.map((g) => g.key), ['bon', 'urgent', 'sans-note', 'connu']);
  assert.equal(groups[0].score, 4, 'la meilleure note de ses éléments');
  assert.equal(MIN_NOTABLE_SCORE, 4);
});

test('sortGroups : à niveau égal, le mieux noté passe avant le plus repris', () => {
  const g = (key, score, items) => ({ key, level: 'notable', major: false, score, items });
  const sorted = sortGroups([
    g('repris', 4, [{ ...item('1', null), sourceId: 's1' }, { ...item('2', null), sourceId: 's2' }]),
    g('utile', 5, [item('3', null)]),
  ]);
  assert.deepEqual(sorted.map((x) => x.key), ['utile', 'repris']);
});

test('recentNotables : compte les cartes notables des dernières 24 h', () => {
  const state = emptyState();
  state.clusters = [
    { level: 'notable', firstSeen: '2026-11-28T11:00:00Z' },
    { level: 'notable', firstSeen: '2026-11-27T13:00:00Z' },
    { level: 'notable', firstSeen: '2026-11-27T11:00:00Z' },
    { level: 'urgent', firstSeen: '2026-11-28T11:00:00Z' },
  ];
  assert.equal(recentNotables(state, now), 2);
});
