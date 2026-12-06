import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptProofread, proofread, proofreadNote, proofreadPrompt, proofreadTweets, facts } from '../lib/relecture.mjs';

const POST = 'Un modèle construit son successeur, sans humain qui comprend ce qui se passe.\n\nPlus de 18 000 failles, 67,4 % : https://exemple.fr/a';
const FIXED = POST.replace('qui comprend', 'qui comprenne');

test('facts : chiffres et liens, sans les chiffres des liens', () => {
  assert.deepEqual(facts('En 2026, 3 posts : https://x.com/a/status/123'), { urls: ['https://x.com/a/status/123'], digits: '20263' });
  assert.deepEqual(facts('18000 et 67.4'), facts('18 000 et 67,4'), 'la typographie d\'un nombre ne le change pas');
  assert.deepEqual(facts('Lu https://x.fr/a?').urls, facts('Lu https://x.fr/a ?').urls, 'ponctuation collée au lien');
});

test('acceptProofread : garde une correction de langue', () => {
  const out = acceptProofread(POST, { text: FIXED, corrections: [{ before: 'qui comprend', after: 'qui comprenne', why: 'subjonctif' }, { before: 'x', after: 'x' }] });
  assert.equal(out.text, FIXED);
  assert.equal(out.refused, null);
  assert.equal(out.corrections.length, 1, 'une correction sans changement est écartée');
  assert.equal(out.unlisted, false);
  const typo = acceptProofread('Il y a 18000 failles, sans humain qui comprend.', { text: 'Il y a 18 000 failles, sans humain qui comprenne.', corrections: [{ before: '18000', after: '18 000' }, { before: 'qui comprend', after: 'qui comprenne' }] });
  assert.equal(typo.refused, null, 'un nombre remis en forme ne fait pas refuser la relecture');
  assert.equal(typo.corrections.length, 2);
});

test('acceptProofread : refuse un chiffre, un lien ou une longueur changés', () => {
  assert.equal(acceptProofread(POST, { text: FIXED.replace('18 000', '19 000') }).refused, 'un chiffre a changé');
  assert.equal(acceptProofread(POST, { text: FIXED.replace('exemple.fr/a', 'exemple.fr/b') }).refused, 'un lien a changé');
  assert.equal(acceptProofread(POST, { text: FIXED + ' Une phrase ajoutée par le correcteur, sans chiffre.' }).refused, 'la longueur a trop changé');
  assert.equal(acceptProofread(POST, { text: '' }).refused, 'réponse vide');
  assert.equal(acceptProofread(POST, { text: FIXED.replace('18 000', '19 000') }).text, POST, 'texte d\'origine gardé');
});

test('acceptProofread : correction non appliquée écartée, retouche non listée signalée', () => {
  const lazy = acceptProofread(POST, { text: FIXED, corrections: [] });
  assert.equal(lazy.unlisted, true);
  assert.match(proofreadNote(lazy), /sans détail/);
  const fake = acceptProofread(POST, { text: POST, corrections: [{ before: 'qui comprend', after: 'qui comprenne' }] });
  assert.equal(fake.corrections.length, 0, 'annoncée mais absente du texte');
  assert.match(proofreadNote(fake), /aucune faute/);
  const partial = acceptProofread(POST, { text: FIXED.replace('Plus de', 'Plus  de'), corrections: [{ before: 'qui comprend', after: 'qui comprenne' }] });
  assert.match(proofreadNote(partial), /1 correction[\s\S]*pas détaillées/);
});

test('proofread : une panne ou un quota garde le texte, sans lever d\'erreur', () => {
  const out = proofread(POST, { langue: '', claude: () => { throw new Error('panne'); } });
  assert.equal(out.text, POST);
  assert.match(proofreadNote(out), /non faite/);
  const quota = Object.assign(new Error('quota'), { name: 'QuotaError' });
  const q = proofread(POST, { langue: '', claude: () => { throw quota; } });
  assert.equal(q.text, POST);
  assert.equal(q.quota, quota, 'le quota est rendu à l\'appelant');
  assert.match(proofreadNote(q), /non faite \(quota atteint\)/);
  let called = false;
  assert.equal(proofread(POST, { langue: '', claude: () => { called = true; }, skip: true }).refused, 'quota atteint');
  assert.equal(called, false, 'skip : aucun appel au modèle');
});

test('proofreadNote et proofreadPrompt', () => {
  assert.match(proofreadNote({ text: POST, corrections: [], refused: null, unlisted: false }), /aucune faute/);
  assert.match(proofreadNote(acceptProofread(POST, { text: FIXED, corrections: [{ before: 'qui comprend', after: 'qui comprenne', why: 'subjonctif' }] })), /1 correction.*\n- « qui comprend » → « qui comprenne » \(subjonctif\)/);
  const prompt = proofreadPrompt({ text: POST, langue: 'RÈGLE-TEST' });
  assert.ok(prompt.includes('RÈGLE-TEST') && prompt.includes(POST));
});

test('proofread : les signalements du script entrent dans la consigne, ceux qui restent vont sur la carte', () => {
  let seen = '';
  const out = proofread('Ma lecture : ce choix fait sens pour une petite équipe.', { langue: '', claude: (q) => { seen = q; return { text: 'Pour moi, ce choix a du sens pour une petite équipe.', corrections: [] }; } });
  assert.match(seen, /SIGNALEMENTS DU CONTRÔLE AUTOMATIQUE/);
  assert.match(seen, /\[faute\] calque : « Ma lecture »/);
  assert.deepEqual(out.signals, [], 'plus rien à signaler après correction');
  const left = proofread('Ma lecture : ça fait sens.', { langue: '', claude: () => { throw new Error('panne'); } });
  assert.match(proofreadNote(left), /Contrôle automatique, à voir par l'Auteur :\n- \[faute\] calque/);
  assert.doesNotMatch(proofreadPrompt({ text: 'Un texte correct.', langue: '' }), /SIGNALEMENTS/);
  assert.match(proofreadPrompt({ text: 'x', langue: '', kind: 'tweet en français' }), /Tu relis un tweet en français/);
});

test('acceptProofread : un tweet corrigé ne dépasse pas la limite', () => {
  const tweet = 'a'.repeat(275);
  assert.equal(acceptProofread(tweet, { text: 'a'.repeat(285) }, { maxLength: 280 }).refused, 'le texte dépasse 280 caractères');
  assert.equal(acceptProofread(tweet, { text: 'a'.repeat(279) }, { maxLength: 280 }).refused, null);
});

test('proofreadTweets : relit variantes et fil, s\'arrête au quota', () => {
  const draft = { variants: [{ angle: 'a', text: 'Ça fait sens.' }, { angle: 'b', text: 'Un tweet correct.' }], thread: ['Un fil basé sur un test.'] };
  const fix = { 'Ça fait sens.': 'Ça a du sens.', 'Un fil basé sur un test.': 'Un fil fondé sur un test.' };
  let calls = 0;
  const claude = (q) => { calls++; const t = Object.keys(fix).find((k) => q.includes(k)); return { text: t ? fix[t] : 'Un tweet correct.', corrections: [] }; };
  const out = proofreadTweets(draft, { langue: '', claude });
  assert.equal(calls, 3);
  assert.equal(draft.variants[0].text, 'Ça a du sens.');
  assert.equal(draft.thread[0], 'Un fil fondé sur un test.');
  assert.match(out.note, /^Variante 1\. Relecture de langue/);
  assert.match(out.note, /Fil, tweet 1\./);
  assert.equal(out.quota, null);
  const quota = Object.assign(new Error('quota'), { name: 'QuotaError' });
  let n = 0;
  const stopped = proofreadTweets({ variants: [{ text: 'Un.' }, { text: 'Deux.' }] }, { langue: '', claude: () => { n++; throw quota; } });
  assert.equal(n, 1, 'plus d\'appel après le quota');
  assert.equal(stopped.quota, quota);
});
