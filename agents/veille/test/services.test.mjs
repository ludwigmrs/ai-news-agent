import { test } from 'node:test';
import assert from 'node:assert/strict';
import { childEnv, claudeArgs, QuotaError, quotaFrom, cliFailure, quotaMessage, labelIds, LABELS, CLAUDE_CLI_VERSION } from '../lib/services.mjs';

test('childEnv retire les secrets et garde le reste', () => {
  const env = {
    PATH: '/bin', HOME: '/home/x',
    GITHUB_TOKEN: 'g', CLAUDE_CODE_OAUTH_TOKEN: 'c', TRELLO_API_KEY: 'k', TRELLO_TOKEN: 't',
    TELEGRAM_BOT_TOKEN: 'b', TELEGRAM_CHAT_ID: 'i', EMPLOYER_NAME: 'e',
  };
  assert.deepEqual(childEnv(env), { PATH: '/bin', HOME: '/home/x' });
});

test('childEnv réintroduit seulement les variables demandées', () => {
  const env = { PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'c', TRELLO_TOKEN: 't' };
  assert.deepEqual(childEnv(env, ['CLAUDE_CODE_OAUTH_TOKEN']), { PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'c' });
});

test('claudeArgs sans outils désactive tous les outils', () => {
  const args = claudeArgs('haiku');
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.ok(!args.includes('--allowedTools'));
});

test('claudeArgs avec outils web ne rend disponibles que ceux-là', () => {
  const args = claudeArgs('sonnet', ['WebSearch', 'WebFetch']);
  assert.equal(args[args.indexOf('--tools') + 1], 'WebSearch,WebFetch');
  assert.deepEqual(args.slice(args.indexOf('--allowedTools') + 1), ['WebSearch', 'WebFetch']);
});

test('quota : reconnu au code 429 ou au message, avec l\'heure de reprise si elle est lisible', () => {
  const byStatus = quotaFrom({ is_error: true, api_error_status: 429, result: 'You\'ve hit your session limit · resets 3pm (Europe/Paris)' });
  assert.ok(byStatus instanceof QuotaError);
  assert.equal(byStatus.resetAt, '3pm (Europe/Paris)');
  assert.equal(quotaMessage(byStatus), 'Quota Claude atteint, reprise à 3pm (Europe/Paris)');
  const byText = quotaFrom({ is_error: true, result: 'You have hit your weekly limit.' });
  assert.ok(byText instanceof QuotaError);
  assert.equal(byText.resetAt, null);
  assert.equal(quotaMessage(byText), 'Quota Claude atteint, reprise à une heure inconnue');
  assert.match(quotaFrom({ is_error: true, result: 'Claude AI usage limit reached|1796212800' }).resetAt, /\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/);
  assert.equal(quotaFrom({ is_error: true, api_error_status: 500, result: 'Internal error' }), null);
  assert.equal(quotaFrom({ is_error: false, result: 'un post sur « hit your limit »' }), null, 'une réponse normale n\'est jamais un quota');
  assert.equal(quotaFrom(null), null);
});

test('échec du CLI : quota lu dans la sortie, sinon erreur générique', () => {
  const quota = cliFailure({ message: 'Command failed: claude -p', stdout: JSON.stringify({ is_error: true, api_error_status: 429, result: 'You\'ve hit your limit · resets 5:30am (UTC)' }) });
  assert.ok(quota instanceof QuotaError);
  assert.equal(quota.resetAt, '5:30am (UTC)');
  const known = cliFailure({ message: 'Command failed', stdout: JSON.stringify({ is_error: true, api_error_status: 500, result: 'Overloaded' }) });
  assert.ok(!(known instanceof QuotaError));
  assert.match(known.message, /Claude : Overloaded/);
  for (const e of [{ message: 'spawn claude ENOENT' }, { message: 'Command failed', stdout: 'pas du JSON' }, { message: 'Command failed', stdout: Buffer.from('') }]) {
    const generic = cliFailure(e);
    assert.ok(!(generic instanceof QuotaError));
    assert.match(generic.message, /^Claude : /);
  }
});

test('étiquettes : « Rédiger » n\'est jamais créée par le code, les autres le sont si elles manquent', () => {
  assert.equal(LABELS.draft.name, 'Rédiger');
  const existing = Object.entries(LABELS).filter(([k]) => k !== 'draft' && k !== 'fond').map(([k, d]) => ({ id: `id-${k}`, name: d.name }));
  const { ids, missing } = labelIds(existing);
  assert.equal(ids.draft, null);
  assert.equal(ids.urgent, 'id-urgent');
  assert.deepEqual(missing, ['fond']);
  assert.equal(labelIds([...existing, { id: 'id-draft', name: 'Rédiger' }]).ids.draft, 'id-draft');
});

test('version du CLI épinglée', () => {
  assert.match(CLAUDE_CLI_VERSION, /^\d+\.\d+\.\d+$/);
});
