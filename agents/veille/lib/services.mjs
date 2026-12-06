// Accès aux services externes : Claude (Haiku, Sonnet), Trello, Telegram.
// Partagé par la veille (agents/veille) et la synthèse (agents/synthese).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ---------- JSON depuis une réponse de modèle ----------
export function extractJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error(`pas de JSON dans la réponse : ${text.slice(0, 200)}`);
  return JSON.parse(text.slice(start, end + 1));
}

// ---------- Claude via le CLI Claude Code (jeton d'abonnement) ----------
// Le modèle lit du contenu web (flux, pages, recherches) : il peut recevoir des
// instructions piégées. On le cloisonne donc (faille F6 du scan Claude Security) :
// - seuls les outils demandés existent (--tools), aucun accès aux fichiers ;
// - il tourne dans un dossier temporaire vide, pas dans le checkout ;
// - il ne reçoit aucun secret, sauf son propre jeton.
let claudeInstalled = false;
// Version épinglée : une mise à jour du CLI ne change pas la veille sans qu'on l'ait décidé.
export const CLAUDE_CLI_VERSION = '2.1.331';

/** Limite d'usage de l'abonnement atteinte : cas prévu, pas une panne. `resetAt` : heure de reprise lisible, ou null. */
export class QuotaError extends Error {
  constructor(message, resetAt = null) {
    super(message);
    this.name = 'QuotaError';
    this.resetAt = resetAt;
  }
}

/** Heure de reprise dans le message du CLI (« resets 3pm (Europe/Paris) » ou « …|1796212800 »), sinon null. */
function resetTime(text) {
  const epoch = text.match(/\|(\d{10})\b/);
  if (epoch) {
    return new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }).format(new Date(Number(epoch[1]) * 1000));
  }
  const m = text.match(/\bresets?(?:\s+at)?\s+([^\n]{1,60}?)[\s.]*$/im);
  return m ? m[1].trim() : null;
}

/** QuotaError si la réponse du CLI (JSON déjà lu) est une limite d'usage, sinon null. */
export function quotaFrom(wrapper) {
  if (!wrapper || typeof wrapper !== 'object' || !wrapper.is_error) return null;
  const text = String(wrapper.result ?? '');
  if (wrapper.api_error_status !== 429 && !/hit your\b.{0,40}\blimit|usage limit reached/i.test(text)) return null;
  return new QuotaError(`Quota Claude atteint : ${text.slice(0, 200)}`, resetTime(text));
}

export const quotaMessage = (e) => `Quota Claude atteint, reprise à ${e.resetAt ?? 'une heure inconnue'}`;

/** Erreur à lever quand le CLI sort en erreur : le JSON de sa sortie dit pourquoi, quand il y en a un. */
export function cliFailure(e) {
  let wrapper = null;
  try { wrapper = JSON.parse(String(e?.stdout ?? '')); } catch { /* sortie illisible : erreur générique */ }
  const quota = quotaFrom(wrapper);
  if (quota) return quota;
  const detail = wrapper?.is_error && wrapper.result ? String(wrapper.result) : String(e?.message ?? e);
  return new Error(`Claude : ${detail.slice(0, 300)}`);
}

const SECRET_NAME = /TOKEN|SECRET|KEY|PASSWORD|CHAT_ID|EMPLOYER/i;

/** Environnement sans secrets ; `keep` réintroduit les variables nommées. */
export function childEnv(env = process.env, keep = []) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (!SECRET_NAME.test(k) || keep.includes(k)) out[k] = v;
  }
  return out;
}

/** Arguments du CLI : `tools` est la liste complète des outils disponibles. */
export function claudeArgs(model, tools = []) {
  const args = ['-p', '--model', model, '--output-format', 'json', '--tools', tools.join(',')];
  if (tools.length) args.push('--allowedTools', ...tools);
  return args;
}

/** Appelle Claude ("haiku" ou "sonnet") et renvoie le JSON de sa réponse. */
export function claude(prompt, { model = 'haiku', tools = [], timeoutMs = 300000 } = {}) {
  if (!process.env.CLAUDE_CODE_OAUTH_TOKEN) throw new Error('CLAUDE_CODE_OAUTH_TOKEN absent');
  if (!claudeInstalled) {
    execFileSync('npm', ['install', '-g', `@anthropic-ai/claude-code@${CLAUDE_CLI_VERSION}`], { stdio: 'ignore', env: childEnv() });
    claudeInstalled = true;
  }
  const cwd = mkdtempSync(join(tmpdir(), 'claude-'));
  try {
    let out;
    try {
      out = execFileSync('claude', claudeArgs(model, tools), {
        input: prompt,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        cwd,
        env: childEnv(process.env, ['CLAUDE_CODE_OAUTH_TOKEN']),
      });
    } catch (e) {
      // Le CLI sort en erreur (quota, panne de l'API) : sa sortie JSON dit laquelle.
      throw cliFailure(e);
    }
    const wrapper = JSON.parse(out);
    if (wrapper.is_error) throw quotaFrom(wrapper) ?? new Error(`Claude : ${String(wrapper.result).slice(0, 300)}`);
    return extractJson(wrapper.result);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export const claudeHaiku = (prompt, opts = {}) => claude(prompt, { ...opts, model: 'haiku' });
export const claudeSonnet = (prompt, opts = {}) => claude(prompt, { timeoutMs: 600000, ...opts, model: 'sonnet' });

// ---------- Trello ----------
const TRELLO = 'https://api.trello.com/1';

async function trello(method, path, body) {
  const url = new URL(TRELLO + path);
  url.searchParams.set('key', process.env.TRELLO_API_KEY);
  url.searchParams.set('token', process.env.TRELLO_TOKEN);
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Trello ${method} ${path} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

export const LABELS = {
  urgent: { name: 'Urgent', color: 'red' },
  notable: { name: 'Notable', color: 'yellow' },
  fond: { name: 'Fond', color: 'blue' },
  leak: { name: 'Non confirmé', color: 'orange' },
  rewrite: { name: 'Réécrire', color: 'purple' },
  // Posée par l'Auteur sur une carte sans brouillon. Jamais créée par le code : sans elle, la rédaction à la demande est inactive.
  draft: { name: 'Rédiger', color: 'lime', optional: true },
  agent: { name: 'Idée agent', color: 'sky' },
  linkedin: { name: 'LinkedIn', color: 'blue_dark' },
  synthese: { name: 'Synthèse', color: 'green' },
  voice: { name: 'Suggestion de voix', color: 'pink' },
};

export const LIST_NAMES = { ideas: 'Idées de sujets', review: 'À relire', ready: 'Prêt', published: 'Publié' };

/** Identifiants des étiquettes connues. `missing` : celles à créer ; une étiquette `optional` absente vaut null. */
export function labelIds(existing) {
  const ids = {};
  const missing = [];
  for (const [key, def] of Object.entries(LABELS)) {
    const found = existing.find((l) => l.name === def.name);
    ids[key] = found ? found.id : null;
    if (!found && !def.optional) missing.push(key);
  }
  return { ids, missing };
}

/** Charge le tableau : listes et étiquettes (créées si absentes, sauf les étiquettes `optional`). */
export async function loadBoard(boardRef) {
  if (!boardRef) throw new Error('TRELLO_BOARD absent : identifiant du tableau Trello (voir .env.example)');
  const board = await trello('GET', `/boards/${boardRef}?fields=id,name`);
  const lists = await trello('GET', `/boards/${board.id}/lists?fields=id,name`);
  const listId = (name) => {
    const l = lists.find((x) => x.name === name);
    if (!l) throw new Error(`colonne Trello « ${name} » introuvable`);
    return l.id;
  };
  const existing = await trello('GET', `/boards/${board.id}/labels?fields=id,name,color&limit=100`);
  const { ids: labels, missing } = labelIds(existing);
  for (const key of missing) {
    labels[key] = (await trello('POST', '/labels', { name: LABELS[key].name, color: LABELS[key].color, idBoard: board.id })).id;
  }
  return {
    id: board.id,
    lists: Object.fromEntries(Object.entries(LIST_NAMES).map(([k, n]) => [k, listId(n)])),
    labels,
  };
}

export const createCard = (b, { list, name, desc, labels = [] }) =>
  trello('POST', '/cards', { idList: b.lists[list], name: name.slice(0, 500), desc: desc.slice(0, 16000), idLabels: labels.map((l) => b.labels[l]).filter(Boolean) });

export const commentCard = (cardId, text) => trello('POST', `/cards/${cardId}/actions/comments`, { text: text.slice(0, 16000) });
export const updateCard = (cardId, fields) => trello('PUT', `/cards/${cardId}`, fields);
export const removeLabel = (cardId, labelId) => trello('DELETE', `/cards/${cardId}/idLabels/${labelId}`);
export const cardComments = (cardId) => trello('GET', `/cards/${cardId}/actions?filter=commentCard&fields=data,date`);
export const boardCards =(b) => trello('GET', `/boards/${b.id}/cards?fields=id,name,desc,idLabels,idList,url,dateLastActivity,shortUrl`);

// ---------- Telegram ----------
export async function telegram(text) {
  const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: text.slice(0, 4000), disable_web_page_preview: true }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Telegram HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}
