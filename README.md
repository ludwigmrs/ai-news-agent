# AI news-watch agent

An agent that reads AI news every 2 hours and uses Claude to sort out what matters. It prepares sourced X post drafts in a Trello board and sends a Telegram alert when urgent news breaks. **It never publishes anything on its own**: every draft is reviewed and posted by a human.

Extracted from my personal content production tool, where it has been running daily since November 2026. This version keeps only the mechanics: my voice, my data and my credentials are not included.

## What it does

```mermaid
flowchart LR
    A[19 sources<br/>RSS, HTML pages,<br/>Hacker News] --> B[New items<br/>already seen dropped]
    B --> C[Triage by Claude Haiku<br/>urgent / notable / ignored]
    C -->|urgent| D[Telegram alert]
    C -->|urgent or notable| E[Read full articles]
    E --> F[X draft<br/>2 variants + thread]
    F --> G[Fact-check<br/>by a 2nd call]
    G -->|issue| F
    G --> H["Trello card<br/>À relire (to review)"]
    H --> I[A human reviews,<br/>edits, publishes]
```

On each run:

1. **Reading** 19 sources (AI labs, Claude Code and Codex release notes, Hacker News, blogs and YouTube channels of well-known people). The list lives in [`agents/veille/sources.json`](agents/veille/sources.json).
2. **Triage** of new items by Claude Haiku: "urgent" (new frontier model, major update, major outage), "notable" (scored 1 to 5) or "ignored". Articles about the same event are grouped together.
3. **Drafting** X posts from the full text of the articles: a factual variant, an opinion variant, and a thread for urgent news.
4. **Fact-check**: a second call flags every number, name or quote not found in the sources. The draft is corrected, and any remaining issues are written on the card.
5. **Drafting and rewriting on demand**: putting the "Rédiger" (draft) or "Réécrire" (rewrite) label on a Trello card triggers the agent on the next run. The previous version is kept as a comment.
6. **Evergreen post**: with no urgent news for 24 hours, the agent looks for a source on a topic from the "Idées" (ideas) column and suggests a post.

## Safeguards

- **No made-up facts.** The model may only use facts found in the sources, and a second call checks it. Source links are inserted by the code: the model cannot add any.
- **Web content treated as data.** Articles may contain hidden instructions (prompt injection). So Claude runs in an empty temporary folder, with no file access, only the tools it needs and no secret other than its own token ([`services.mjs`](agents/veille/lib/services.mjs)). In GitHub Actions, the git token is not left on disk.
- **Malicious feeds.** The size of what is read is capped and parsing runs in linear time: a hostile feed cannot stall the agent.
- **Quota.** If Claude's usage limit is reached, the run stops cleanly and resumes on the next one, with nothing lost.
- **Red lines.** Names listed in `EMPLOYER_NAME` are dropped at read time. Politics is excluded at triage.
- **Broken sources.** After 6 failures in a row, a Telegram alert is sent. Another one is sent when the source comes back.

## Code layout

| File | Role |
|---|---|
| [`agents/veille/run.mjs`](agents/veille/run.mjs) | One full run, step by step |
| [`agents/veille/lib/feeds.mjs`](agents/veille/lib/feeds.mjs) | Reads RSS/Atom feeds, HTML pages and Hacker News, no dependencies |
| [`agents/veille/lib/logic.mjs`](agents/veille/lib/logic.mjs) | Pure logic: state, grouping, draft checks, card rendering |
| [`agents/veille/lib/passage.mjs`](agents/veille/lib/passage.mjs) | Drafting and fact-check loops, services passed as parameters (testable without network) |
| [`agents/veille/lib/prompts.mjs`](agents/veille/lib/prompts.mjs) | Instructions sent to the model |
| [`agents/veille/lib/services.mjs`](agents/veille/lib/services.mjs) | Claude (via the Claude Code CLI), Trello, Telegram |
| [`agents/synthese/lib/relecture.mjs`](agents/synthese/lib/relecture.mjs) | French proofreader for drafts |
| [`.github/workflows/veille.yml`](.github/workflows/veille.yml) | Runs every 2 hours, state kept on a `veille-state` branch |

JavaScript (Node 20+), **no npm dependencies**. 75 tests: `npm test`.

## Set it up yourself

1. Fork the repository.
2. Fill in [`VOICE.md`](VOICE.md) (your voice) and [`examples/post-reference-01.md`](examples/post-reference-01.md) (one of your successful posts). Adapt [`sources.json`](agents/veille/sources.json) if you like.
3. Create a Trello board with the columns "Idées de sujets", "À relire", "Prêt", "Publié" (topic ideas, to review, ready, published). The column names are used by the code as-is. Labels are created by the agent.
4. In the repository's *Settings → Secrets and variables → Actions*, add the secrets listed in [`.env.example`](.env.example) and the `TRELLO_BOARD` variable.
5. Run the "Veille rapide" workflow manually with `dry_run` checked for a test. The first real run records what already exists without drafting anything.

To try it locally: copy `.env.example` to `.env`, then run `node --env-file=.env agents/veille/run.mjs` (with `DRY_RUN=true`, nothing is written).

GitHub sometimes skips cron jobs on small repositories: [`declencheur.ps1`](agents/veille/declencheur.ps1) restarts the agent from a Windows PC if no run has happened in the last 90 minutes.

## Limitations

- Triage and drafting depend on the model: a draft may still be inaccurate. That is why nothing goes out without human review.
- The fact-check only sees the sources that were read. An unreadable page is flagged on the card ("Source non relue", source not checked).
- X accounts are not read (no API, no scraping): the agent follows the blogs and channels of the same people instead.
- Drafts are written in French (the proofreader is French-only).

## See also

- [synthese-linkedin-agent](https://github.com/ludwigmrs/synthese-linkedin-agent): the agent that writes the weekly digest and suggests LinkedIn posts based on this news watch.
- [x-analytics-agent](https://github.com/ludwigmrs/x-analytics-agent): X analytics without the API (summary and post-mortem).

## License

MIT
