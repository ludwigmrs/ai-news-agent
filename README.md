# Agent de veille IA

Un agent qui lit l'actualité de l'IA toutes les 2 heures et trie ce qui compte avec Claude. Il prépare des brouillons de posts X sourcés dans un tableau Trello et prévient sur Telegram quand une info urgente tombe. **Il ne publie jamais rien seul** : chaque brouillon est relu et publié par un humain.

*An AI news-watch agent: reads ~20 feeds every 2 hours, triages with Claude Haiku, drafts fact-checked X posts into Trello, alerts on Telegram. Never publishes on its own.*

Extrait de mon outil personnel de production de contenu, où il tourne chaque jour depuis novembre 2026. Cette version ne garde que le fonctionnement : ma voix, mes données et mes identifiants n'y sont pas.

## Ce qu'il fait

```mermaid
flowchart LR
    A[19 sources<br/>RSS, pages HTML,<br/>Hacker News] --> B[Nouveautés<br/>déjà vues écartées]
    B --> C[Tri par Claude Haiku<br/>urgent / notable / ignoré]
    C -->|urgent| D[Alerte Telegram]
    C -->|urgent ou notable| E[Lecture des articles]
    E --> F[Brouillon X<br/>2 variantes + fil]
    F --> G[Relecture des faits<br/>par un 2e appel]
    G -->|défaut| F
    G --> H[Carte Trello<br/>« À relire »]
    H --> I[Un humain relit,<br/>corrige, publie]
```

À chaque passage :

1. **Lecture** de 19 sources (laboratoires d'IA, notes de version de Claude Code et Codex, Hacker News, blogs et chaînes YouTube de personnalités). La liste est dans [`agents/veille/sources.json`](agents/veille/sources.json).
2. **Tri** des nouveautés par Claude Haiku : « urgent » (nouveau modèle de premier plan, grosse mise à jour, panne majeure), « notable » (noté de 1 à 5) ou « ignoré ». Les articles qui parlent du même événement sont regroupés.
3. **Rédaction** de brouillons X à partir du texte complet des articles : une variante factuelle, une variante avis, et un fil pour les infos urgentes.
4. **Relecture des faits** : un second appel relève chaque chiffre, nom ou citation absent des sources. Le brouillon est corrigé, et les défauts restants sont écrits sur la carte.
5. **Rédaction et réécriture à la demande** : l'étiquette « Rédiger » ou « Réécrire » posée sur une carte Trello relance l'agent au passage suivant. L'ancienne version est gardée en commentaire.
6. **Post de fond** : sans actu urgente depuis 24 h, l'agent cherche une source sur un thème de la colonne « Idées » et propose un post.

## Les garde-fous

- **Aucun fait inventé.** Le modèle n'a droit qu'aux faits présents dans les sources, et un second appel le vérifie. Les liens des sources sont repris par le code : le modèle ne peut pas en ajouter.
- **Contenu web traité comme une donnée.** Les articles peuvent contenir des instructions piégées (injection de prompt). Claude tourne donc dans un dossier temporaire vide, sans accès aux fichiers, avec la seule liste d'outils nécessaire et sans aucun secret à part son propre jeton ([`services.mjs`](agents/veille/lib/services.mjs)). Dans GitHub Actions, le jeton git n'est pas laissé sur le disque.
- **Flux piégés.** La taille de ce qui est lu est plafonnée et l'analyse se fait en temps linéaire : un flux malveillant ne peut pas bloquer la veille.
- **Quota.** Si la limite d'usage de Claude est atteinte, le passage s'arrête proprement et reprend au suivant, sans rien perdre.
- **Lignes rouges.** Les noms listés dans `EMPLOYER_NAME` sont écartés dès la lecture. La politique est exclue au tri.
- **Sources en panne.** Après 6 échecs de suite, une alerte part sur Telegram. Une autre part quand la source revient.

## Organisation du code

| Fichier | Rôle |
|---|---|
| [`agents/veille/run.mjs`](agents/veille/run.mjs) | Un passage complet, étape par étape |
| [`agents/veille/lib/feeds.mjs`](agents/veille/lib/feeds.mjs) | Lecture des flux RSS/Atom, des pages HTML et de Hacker News, sans dépendance |
| [`agents/veille/lib/logic.mjs`](agents/veille/lib/logic.mjs) | Logique pure : état, regroupement, contrôles des brouillons, rendu des cartes |
| [`agents/veille/lib/passage.mjs`](agents/veille/lib/passage.mjs) | Boucles de rédaction et de relecture, services passés en paramètres (testables sans réseau) |
| [`agents/veille/lib/prompts.mjs`](agents/veille/lib/prompts.mjs) | Consignes envoyées au modèle |
| [`agents/veille/lib/services.mjs`](agents/veille/lib/services.mjs) | Claude (via le CLI Claude Code), Trello, Telegram |
| [`agents/synthese/lib/relecture.mjs`](agents/synthese/lib/relecture.mjs) | Correcteur de français des brouillons |
| [`.github/workflows/veille.yml`](.github/workflows/veille.yml) | Lancement toutes les 2 h, état gardé sur une branche `veille-state` |

JavaScript (Node 20+), **aucune dépendance npm**. 75 tests : `npm test`.

## L'installer chez toi

1. Fais un fork du dépôt.
2. Remplis [`VOICE.md`](VOICE.md) (ta voix) et [`examples/post-reference-01.md`](examples/post-reference-01.md) (un de tes posts réussis). Adapte [`sources.json`](agents/veille/sources.json) si tu veux.
3. Crée un tableau Trello avec les colonnes « Idées de sujets », « À relire », « Prêt », « Publié ». Les étiquettes sont créées par l'agent.
4. Dans *Settings → Secrets and variables → Actions* du dépôt, ajoute les secrets listés dans [`.env.example`](.env.example) et la variable `TRELLO_BOARD`.
5. Lance le workflow « Veille rapide » à la main avec `dry_run` coché pour un essai. Le premier vrai passage mémorise l'existant sans rien rédiger.

Pour un essai en local : copie `.env.example` en `.env`, puis `node --env-file=.env agents/veille/run.mjs` (avec `DRY_RUN=true`, rien n'est écrit).

GitHub saute parfois les crons des petits dépôts : [`declencheur.ps1`](agents/veille/declencheur.ps1) relance la veille depuis un PC Windows si aucun passage n'a eu lieu depuis 90 minutes.

## Limites

- Le tri et la rédaction dépendent du modèle : un brouillon peut rester imprécis. C'est pour ça que rien ne part sans relecture humaine.
- La relecture des faits ne voit que les sources lues. Une page illisible est signalée sur la carte (« Source non relue »).
- Les comptes X ne sont pas lus (pas d'API ni de scraping) : la veille suit les blogs et les chaînes des mêmes personnes.

## Voir aussi

- [synthese-linkedin-agent](https://github.com/ludwigmrs/synthese-linkedin-agent) : l'agent qui fait la synthèse de la semaine et propose des posts LinkedIn à partir de cette veille.
- [x-analytics-agent](https://github.com/ludwigmrs/x-analytics-agent) : l'analyse des statistiques X, sans API (résumé et post-mortem).

## Licence

MIT
