import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, parseHtmlLinks, parseHn, stripTags, readCapped, MAX_ITEMS, extractArticle, articleUrl, MAX_ARTICLE_CHARS, HN_MIN_POINTS } from '../lib/feeds.mjs';

// F8 : un flux piégé (balises jamais fermées) doit être traité en temps linéaire.
test('flux piégé : <item>, <a et < non fermés traités vite', () => {
  const big = (s) => s.repeat(200_000);
  for (const [label, fn] of [
    ['items', () => parseFeed(big('<item>'))],
    ['titres', () => parseFeed(`<item>${big('<title ')}</item>`)],
    ['cdata', () => stripTags(big('<![CDATA['))],
    ['chevrons', () => stripTags(big('<a'))],
    ['liens', () => parseHtmlLinks(big('<a href="/x"'), { base: 'https://a.com', linkPattern: '^/x$' })],
    ['attributs', () => parseHtmlLinks(`<a ${big('href="x" ')}`, { base: 'https://a.com', linkPattern: '^/x$' })],
  ]) {
    const t = Date.now();
    fn();
    assert.ok(Date.now() - t < 2000, `${label} trop lent`);
  }
});

test('flux : nombre d\'éléments plafonné', () => {
  const xml = '<item><title>t</title><link>https://ex.com</link></item>'.repeat(MAX_ITEMS + 50);
  assert.equal(parseFeed(xml).length, MAX_ITEMS);
});

test('liens relatifs résolus contre l\'URL du flux, liens absolus inchangés', () => {
  const xml = `<item><title>a</title><link>/blog/a</link></item><item><title>b</title><link>//cdn.ex.com/b</link></item>
    <item><title>c</title><link>https://Ex.com/c?x=1</link></item>`;
  assert.deepEqual(parseFeed(xml, 'https://ex.com/feed.xml').map((i) => i.link),
    ['https://ex.com/blog/a', 'https://cdn.ex.com/b', 'https://Ex.com/c?x=1']);
  assert.deepEqual(parseFeed(xml).map((i) => i.link)[0], '/blog/a');
});

test('readCapped refuse une réponse trop grosse et lit une réponse normale', async () => {
  await assert.rejects(readCapped(new Response('x'.repeat(100)), 10), /trop grosse/);
  assert.equal(await readCapped(new Response('ok'), 10), 'ok');
});

test('RSS : titre, lien, date, résumé', () => {
  const xml = `<rss><channel><item><title><![CDATA[Nouveau modèle &amp; API]]></title>
    <link>https://ex.com/a</link><guid>g1</guid><pubDate>Sat, 28 Nov 2026 10:00:00 GMT</pubDate>
    <description>&lt;p&gt;Résumé&lt;/p&gt;</description></item></channel></rss>`;
  const [i] = parseFeed(xml);
  assert.equal(i.title, 'Nouveau modèle & API');
  assert.equal(i.link, 'https://ex.com/a');
  assert.equal(i.id, 'g1');
  assert.equal(i.date, '2026-11-28T10:00:00.000Z');
  assert.equal(i.summary, 'Résumé');
});

test('Atom : lien alternate et id', () => {
  const xml = `<feed><entry><id>tag:1</id><title>v2.1.0</title>
    <link rel="replies" href="https://ex.com/r"/><link rel="alternate" href="https://ex.com/v2"/>
    <updated>2026-11-27T08:00:00Z</updated><content type="html">Notes</content></entry></feed>`;
  const [i] = parseFeed(xml);
  assert.equal(i.link, 'https://ex.com/v2');
  assert.equal(i.id, 'tag:1');
  assert.equal(i.summary, 'Notes');
});

test('HTML : liens filtrés, absolus, dédoublonnés avec le titre le plus long', () => {
  const html = `<a href="/news/claude-x"><img/></a><a href="/news/claude-x"><h3>Claude X arrive</h3></a>
    <a href="/news/features">Features</a><a href="/careers">Jobs</a>`;
  const items = parseHtmlLinks(html, { base: 'https://a.com', linkPattern: '^/news/(?!features$)[a-z0-9-]+$' });
  assert.deepEqual(items.map((i) => [i.link, i.title]), [['https://a.com/news/claude-x', 'Claude X arrive']]);
});

test('Hacker News : ne garde que les sujets IA', () => {
  const items = parseHn({ hits: [
    { objectID: '1', title: 'Claude 6 released', url: 'https://x', points: 900, num_comments: 300 },
    { objectID: '2', title: 'Rust 2.0 ships', url: 'https://y' },
  ] });
  assert.deepEqual(items.map((i) => i.id), ['hn-1']);
});

test('article : garde le texte de <article>, retire menus, scripts et styles', () => {
  const body = 'Le modèle sort aujourd\'hui. '.repeat(30);
  const html = `<html><head><title>T</title><style>p{color:red}</style></head><body>
    <header><nav>Accueil Produits</nav></header><script>var piege = "</article>";</script>
    <article><h1>Titre</h1><p>${body}</p><aside>Pub</aside></article><footer>Mentions</footer></body></html>`;
  const text = extractArticle(html);
  assert.ok(text.startsWith('Titre Le modèle sort'));
  for (const noise of ['Accueil', 'piege', 'color', 'Pub', 'Mentions']) assert.ok(!text.includes(noise), noise);
  assert.equal(extractArticle(`<main>${'mot '.repeat(5000)}</main>`).length, MAX_ARTICLE_CHARS);
  assert.equal(extractArticle('<article>court</article><p>reste de la page</p>'), 'court reste de la page');
});

test('article : page piégée traitée vite', () => {
  for (const s of ['<script', '<script>', '<nav></nav>', '<article ']) {
    const t = Date.now();
    extractArticle(s.repeat(200_000));
    assert.ok(Date.now() - t < 2000, `${s} trop lent`);
  }
});

test('articleUrl : https public seulement, pas de vidéo', () => {
  for (const ok of ['https://www.anthropic.com/news/x', 'https://simonwillison.net/2026/a/']) assert.ok(articleUrl(ok), ok);
  for (const ko of ['http://ex.com/a', 'https://localhost/a', 'https://127.0.0.1/a', 'https://[::1]/a', 'https://runner.internal/a',
    'https://www.youtube.com/watch?v=1', 'https://youtu.be/1', 'file:///etc/passwd', 'pas une url']) assert.ok(!articleUrl(ko), ko);
});

test('stripTags gère le HTML encodé', () => {
  assert.equal(stripTags('&lt;b&gt;Hello&lt;/b&gt; &amp; bye'), 'Hello & bye');
});

test('Hacker News : seuil de points en plus du filtre par mots', () => {
  const hits = [
    { objectID: '1', title: 'New AI model released', points: HN_MIN_POINTS, url: 'https://a.test' },
    { objectID: '2', title: 'Another LLM agent', points: HN_MIN_POINTS - 1, url: 'https://b.test' },
    { objectID: '3', title: 'A database story', points: 900, url: 'https://c.test' },
    { objectID: '4', title: 'Claude without points' },
  ];
  assert.equal(HN_MIN_POINTS, 150);
  assert.deepEqual(parseHn({ hits }).map((i) => i.id), ['hn-1']);
  assert.deepEqual(parseHn({ hits }, { minPoints: 0 }).map((i) => i.id), ['hn-1', 'hn-2', 'hn-4']);
});
