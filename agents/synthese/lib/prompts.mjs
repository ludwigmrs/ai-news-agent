// Consignes de l'agent synthèse. Règles de style : VOICE.md.

function voiceBlock(voice) {
  return `=== VOIX DE L'AUTEUR (VOICE.md) ===
${voice.voice}

=== CONSIGNES APPRISES (analyse des performances) ===
${voice.learned || '(aucune pour l\'instant)'}

=== RÈGLES DE LANGUE (LANGUE.md) ===
${voice.langue || '(fichier absent)'}`;
}

const LINKEDIN_RULES = `Règles absolues pour LinkedIn :
- Français. Public : non-techniciens (dirigeants, écoles, organismes de formation). Vulgarise : aucun jargon sans explication.
- TUTOIEMENT OBLIGATOIRE : écris « tu », « ton », « toi », jamais « vous » pour t'adresser au lecteur (y compris dans une question). Ton détendu mais professionnel.
- Les 2 premières lignes sont l'accroche (c'est ce que LinkedIn affiche avant « voir plus ») : une thèse claire, pas de putaclic.
- Structure type : thèse, explication concrète, UNE seule liste courte si utile, conclusion affirmée.
- Longueur dictée par l'idée, jamais plus de 3 000 caractères.
- Aucun emoji, aucune phrase par ligne en rafale, jamais « game changer » ni « révolution », aucun gain chiffré promis.
- Pas de question générique en fin de post (« et toi ? »). Une question seulement si elle est précise et vraiment ouverte.
- HONNÊTETÉ : n'invente JAMAIS d'expérience personnelle, d'anecdote, de client, de chiffre ou de citation. L'Auteur n'a fourni aucune anecdote : n'écris pas « j'ai testé », « chez un client », etc. Chaque fait vient d'une source citée. Ce qui vient d'un tiers est attribué (« d'après… »).
- Un avis est permis s'il est clairement présenté comme l'avis de l'Auteur.
- Jamais de politique, jamais l'employeur de l'Auteur.
- Pas de lien dans le texte : les sources vont dans "sources" (l'Auteur les mettra en premier commentaire).
- LANGUE : français écrit correct, sans aucune faute. Applique les règles de langue ci-dessus (LANGUE.md). Avant de répondre, relis chaque post phrase par phrase : sujet et verbe accordés, bon mode (subjonctif après « sans que », « pour que », « bien que »), aucun mot en trop, manquant ou mal placé, aucun mot inventé, aucun calque de l'anglais, typographie française (espace avant : ; ? !, guillemets « »). Une phrase dont tu doutes : récris-la plus simplement.`;

export function recapPrompt({ clusters, from, to }) {
  const list = clusters.length
    ? clusters.map((c) => `- [${c.level}] ${c.title}\n  ${c.sources.slice(0, 4).join('\n  ')}`).join('\n')
    : '(aucun événement relevé par la veille sur la période)';
  return `Tu prépares la synthèse de veille IA de l'Auteur pour la période du ${from} au ${to}.

Événements relevés par la veille rapide (urgent = grosse annonce, notable = intéressant) :
${list}

Étapes :
1. Choisis les 5 infos les plus marquantes de la période. Tu peux lire les sources (WebFetch) pour vérifier ou préciser. N'ajoute rien qui ne soit pas dans une source.
2. Dégage 2 ou 3 tendances de fond (ce qui revient souvent).
3. Indique ce qu'il faut surveiller ensuite.
4. Fais une recherche web rapide (WebSearch) sur l'actu de la période concernant l'IA dans l'éducation et la formation en France (UNESCO, ministère de l'Éducation nationale). Garde au plus 2 éléments, seulement s'ils sont datés de la période et sourcés. Sinon, laisse la liste vide.

Écris en français, simplement, pour un public non technique.

Réponds uniquement en JSON :
{"top":[{"title":"...","why":"1 ou 2 phrases : ce qui s'est passé et pourquoi ça compte","sources":["url"]}],
 "trends":[{"title":"...","explanation":"..."}],
 "watch":["..."],
 "education":[{"title":"...","source":"url"}]}`;
}

export function linkedinPrompt({ voice, recap, ideas }) {
  const top = recap.top.map((t) => `- ${t.title} : ${t.why}\n  ${(t.sources ?? []).join(' ')}`).join('\n');
  const trends = recap.trends.map((t) => `- ${t.title} : ${t.explanation}`).join('\n');
  return `Tu rédiges 3 brouillons de posts LinkedIn pour l'Auteur. Il relira, corrigera et publiera lui-même.

${voiceBlock(voice)}

=== MATIÈRE DE LA PÉRIODE ===
Infos marquantes :
${top || '(aucune)'}

Tendances :
${trends || '(aucune)'}

Idées de sujets de l'Auteur (Trello) :
${ideas.length ? ideas.map((i) => `- ${i}`).join('\n') : '(aucune)'}

=== LES 3 BROUILLONS ===
1. "actu" : une info marquante de la période, vulgarisée (ce qui s'est passé, ce que ça change concrètement pour une entreprise, une école ou un formateur).
2. "fond" : un post de fond ou d'opinion (par exemple sur une tendance ou une idée de sujet). Un avis doit être présenté comme tel.
3. "cas" : un cas d'usage concret de l'IA. Utilise la recherche web pour trouver UN exemple réel et sourcé (documentation, article, retour d'expérience publié). N'invente rien.

Lis les sources (WebFetch) avant d'écrire pour ne citer que des faits vérifiés.

${LINKEDIN_RULES}

Réponds uniquement en JSON :
{"posts":[{"type":"actu|fond|cas","title":"titre court pour la carte","text":"le post complet","sources":["url"]}]}`;
}

export function linkedinRewritePrompt({ voice, card }) {
  return `L'Auteur a demandé une réécriture de ce brouillon LinkedIn. Améliore-le pour qu'il colle à sa voix, sans changer les faits ni retirer les sources.

${voiceBlock(voice)}

=== BROUILLON ACTUEL ===
${card.name}

${card.desc}

${LINKEDIN_RULES}

Réponds uniquement en JSON :
{"posts":[{"type":"même type qu'avant","title":"titre court","text":"le post complet","sources":["url"]}]}`;
}

export function analysisPrompt({ ranked, top, flop, learned, voiceText }) {
  const fmt = (p) => `- [${p.network}] ${p.rate}% (sur ${p.basis}) · ${p.date?.slice(0, 10)} · ${p.likes ?? 0} j'aime, ${p.comments ?? 0} commentaires, ${p.shares ?? 0} partages${p.impressions ? `, ${p.impressions} impressions` : ''}
  Texte publié : ${(p.text ?? '').slice(0, 600)}
  ${p.draft ? `Brouillon d'agent d'origine (${p.draft.name}) : ${p.draft.desc.slice(0, 600)}` : 'Pas de brouillon d\'agent associé.'}`;
  return `Tu analyses les performances des posts de l'Auteur sur la période (${ranked.length} posts).

Meilleurs posts :
${top.map(fmt).join('\n') || '(aucun)'}

Moins bons posts :
${flop.map(fmt).join('\n') || '(aucun)'}

Tous les posts de la période (réseau, taux, date, début du texte) :
${ranked.map((p) => `- [${p.network}] ${p.rate}% · ${p.date?.slice(0, 10)} · ${(p.text ?? '').slice(0, 100)}`).join('\n')}

Consignes apprises actuelles :
${learned || '(aucune)'}

Voix actuelle (VOICE.md, pour référence) :
${voiceText}

Ta mission :
1. Ce qui marche et ce qui ne marche pas : thèmes, formats, longueur, heures de publication. Appuie-toi uniquement sur les chiffres ci-dessus ; dis-le si l'échantillon est trop petit pour conclure.
2. Si des posts viennent d'un brouillon d'agent, compare : les posts retouchés par l'Auteur font-ils mieux que les brouillons publiés tels quels ?
3. 2 recommandations concrètes.
4. Mets à jour la liste des consignes apprises (au plus 10 règles courtes, en français, en gardant celles qui restent valables). Ce sont des règles de rédaction pour les agents.
5. Si une règle de la voix elle-même (VOICE.md) mériterait de changer, propose-la. Ne propose rien si les données ne le justifient pas.

Réponds uniquement en JSON :
{"summary":"3 phrases maximum","patterns":["..."],"draft_comparison":"... ou chaîne vide","recommendations":["...","..."],"consignes":["règle 1","règle 2"],"voice_suggestions":[{"rule":"...","why":"..."}]}`;
}
