// Relecture de langue d'un brouillon en français : un second passage du modèle,
// qui ne corrige que la langue (grammaire, mots mal placés, typographie).
// Règles : LANGUE.md. Le fond, les faits et la voix ne changent pas.

import { readFileSync } from 'node:fs';
import { checkFrench, renderSignals } from '../../langue/lib/regles.mjs';

const URL_RE = /https?:\/\/[^\s)>\]]+/g;

/** Motifs du contrôle sans modèle (calques, mots de rapport, tics) : agents/langue/motifs.json. */
export const MOTIFS = JSON.parse(readFileSync(new URL('../../langue/motifs.json', import.meta.url), 'utf8')).motifs;

/**
 * Chiffres et adresses web d'un texte : ils doivent survivre à la relecture.
 * Les chiffres sont comparés à la suite, sans séparateur : « 18000 » corrigé en
 * « 18 000 » ou « 67.4 » en « 67,4 » reste le même nombre. La ponctuation collée
 * à la fin d'une adresse n'en fait pas partie.
 */
export function facts(text) {
  const urls = (text.match(URL_RE) ?? []).map((u) => u.replace(/[.,;:!?»"']+$/, ''));
  return { urls: urls.sort(), digits: text.replace(URL_RE, ' ').replace(/\D/g, '') };
}

/**
 * Accepte ou refuse le texte corrigé. Un correcteur ne touche ni aux chiffres,
 * ni aux liens, ni à la longueur (10 % de marge). Sinon on garde l'original.
 * `maxLength` (tweet) : un texte qui tenait dans la limite doit y tenir encore.
 * Renvoie { text, corrections, refused, unlisted } : `refused` dit pourquoi, ou
 * null ; `unlisted` = le texte a des retouches que la liste n'explique pas.
 */
export function acceptProofread(original, result, { maxLength = 0 } = {}) {
  const kept = (refused) => ({ text: original, corrections: [], refused, unlisted: false });
  const text = typeof result?.text === 'string' ? result.text.trim() : '';
  if (!text) return kept('réponse vide');
  const a = facts(original);
  const b = facts(text);
  if (a.urls.join(' ') !== b.urls.join(' ')) return kept('un lien a changé');
  if (a.digits !== b.digits) return kept('un chiffre a changé');
  if (Math.abs(text.length - original.length) > original.length * 0.1) return kept('la longueur a trop changé');
  if (maxLength && original.length <= maxLength && text.length > maxLength) return kept(`le texte dépasse ${maxLength} caractères`);
  // Seules les corrections réellement présentes dans le texte rendu sont annoncées.
  const corrections = (Array.isArray(result.corrections) ? result.corrections : [])
    .filter((c) => c && typeof c.before === 'string' && typeof c.after === 'string' && c.before !== c.after && c.after && text.includes(c.after))
    .map((c) => ({ before: c.before, after: c.after, why: String(c.why ?? '') }));
  const replayed = corrections.reduce((t, c) => t.split(c.before).join(c.after), original.trim());
  return { text, corrections, refused: null, unlisted: replayed !== text };
}

/**
 * Consigne du correcteur. `langue` = contenu de LANGUE.md ; `kind` = ce qui est relu ;
 * `signals` = signalements du contrôle sans modèle (agents/langue), à vérifier un par un.
 */
export function proofreadPrompt({ text, langue, kind = 'post LinkedIn', signals = [] }) {
  const found = signals.length ? `
=== SIGNALEMENTS DU CONTRÔLE AUTOMATIQUE ===
Un script a relevé ces points. Vérifie chacun dans le texte. Corrige ceux marqués [faute]. Pour ceux marqués [à voir], ne corrige que si la phrase est fautive ou ne se comprend pas ; sinon laisse-la telle quelle.
${renderSignals(signals)}
` : '';
  return `Tu es correcteur professionnel de langue française. Tu relis un ${kind} avant publication. Tu n'as pas écrit ce texte : tu le lis comme le lira son lecteur, sans rien savoir d'autre.

=== RÈGLES DE LANGUE (LANGUE.md) ===
${langue || '(fichier absent : applique les règles du français écrit soigné)'}

=== TEXTE À RELIRE ===
${text}
${found}
Méthode : relis phrase par phrase. Pour chacune, trouve le sujet et le verbe (accord, temps, mode), puis cherche un mot en trop, un mot manquant, un mot à la mauvaise place, un mot qui n'existe pas ou qui est mal employé, un calque de l'anglais, une faute de typographie française.
Pour chaque pronom ou renvoi (« il », « elle », « ça », « le même », « ce dernier »), trouve le mot déjà écrit qu'il désigne. S'il n'y en a pas, ou s'il y en a deux possibles, remplace le pronom par le nom.
Pour chaque verbe, vérifie qu'il a son complément (« comprendre ce changement », pas « savoir pourquoi » tout seul).

Tu corriges UNIQUEMENT la langue :
- grammaire, conjugaison, accords, orthographe ;
- ordre des mots, mot en trop ou manquant, mot mal employé ;
- typographie française (espaces avant : ; ? !, guillemets « », apostrophes, accents sur les majuscules).

Tu ne changes PAS : les faits, les chiffres, les noms, les liens, les citations, l'ordre des idées, le ton, le tutoiement, les sauts de ligne, les termes anglais du métier. Tu ne raccourcis pas, tu n'ajoutes rien, tu ne « améliores » pas le style. Une phrase correcte reste telle quelle, au mot près.
S'il n'y a aucune faute, renvoie le texte identique et une liste vide. N'invente pas de faute.

Réponds uniquement en JSON :
{"text":"le texte complet corrigé","corrections":[{"before":"passage fautif, cité","after":"passage corrigé","why":"la règle, en quelques mots"}]}`;
}

/**
 * Relit un texte. `claude` = fonction (prompt) → JSON. Ne lève jamais d'erreur :
 * une panne ou un quota garde l'original (le brouillon n'est pas perdu). Sur
 * quota, l'erreur est rendue dans `quota` pour que l'appelant arrête ses appels ;
 * `skip` = ne pas appeler le modèle (quota déjà atteint).
 */
export function proofread(text, { langue, claude, log = () => {}, skip = false, kind, maxLength = 0, motifs = MOTIFS }) {
  // `signals` = ce que le contrôle sans modèle voit encore dans le texte rendu.
  const kept = (refused, quota = null) => ({ text, corrections: [], refused, unlisted: false, quota, signals: checkFrench(text, { motifs }) });
  if (skip) return kept('quota atteint');
  try {
    const out = acceptProofread(text, claude(proofreadPrompt({ text, langue, kind, signals: checkFrench(text, { motifs }) })), { maxLength });
    if (out.refused) log(`Relecture de langue refusée (${out.refused}) : texte d'origine gardé`);
    return { ...out, quota: null, signals: checkFrench(out.text, { motifs }) };
  } catch (e) {
    log(`Relecture de langue KO (${e.message}) : texte d'origine gardé`);
    return e?.name === 'QuotaError' ? kept('quota atteint', e) : kept('relecture en panne');
  }
}

/** Délai d'un appel de relecture : court, pour ne pas dépasser le temps des workflows. */
export const PROOFREAD_TIMEOUT_MS = 120000;

/**
 * Relit les tweets d'un brouillon X en français (variantes et fil), un par un, et
 * remplace chaque texte par sa version corrigée. Renvoie { note, quota } : la note
 * va sur la carte. Après un quota atteint, les textes restants ne sont plus envoyés.
 */
export function proofreadTweets(draft, opts) {
  const parts = [
    ...(draft.variants ?? []).map((v, i) => ({ where: `Variante ${i + 1}`, get: () => v.text, set: (t) => { v.text = t; } })),
    ...(draft.thread ?? []).map((_, i) => ({ where: `Fil, tweet ${i + 1}`, get: () => draft.thread[i], set: (t) => { draft.thread[i] = t; } })),
  ];
  let quota = null;
  const notes = [];
  for (const p of parts) {
    const out = proofread(p.get(), { ...opts, kind: 'tweet en français', skip: !!quota });
    quota ??= out.quota;
    p.set(out.text);
    notes.push(`${p.where}. ${proofreadNote(out)}`);
  }
  return { note: notes.join('\n'), quota };
}

/** Lignes ajoutées en bas de la carte Trello. */
export function proofreadNote(out) {
  const auto = out.signals?.length ? `\nContrôle automatique, à voir par l'Auteur :\n${renderSignals(out.signals)}` : '';
  return proofreadLines(out) + auto;
}

function proofreadLines(out) {
  if (out.refused) return `Relecture de langue : non faite (${out.refused}). À relire de près.`;
  const extra = out.unlisted ? '\nDes retouches ne sont pas détaillées ci-dessus : à relire de près.' : '';
  if (!out.corrections.length) return out.unlisted ? 'Relecture de langue : texte retouché sans détail des corrections. À relire de près.' : 'Relecture de langue : aucune faute relevée.';
  return [`Relecture de langue : ${out.corrections.length} correction(s) déjà appliquée(s).`,
    ...out.corrections.map((c) => `- « ${c.before.replace(/\s+/g, ' ')} » → « ${c.after.replace(/\s+/g, ' ')} »${c.why ? ` (${c.why})` : ''}`)].join('\n') + extra;
}
