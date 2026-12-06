# Langue : écrire un français correct

À lire avant tout brouillon en français (post LinkedIn, tweet FR, carte, description). Complète `VOICE.md` : la voix dit quel ton prendre, ce fichier dit comment ne pas faire de faute.
Lu aussi par les agents automatiques (`agents/synthese`) à chaque brouillon LinkedIn et à chaque relecture.

## Relecture obligatoire
Un brouillon en français n'est pas fini tant qu'il n'a pas été relu phrase par phrase, pour la langue seulement (pas pour le fond). Pour chaque phrase :
1. Trouver le sujet et le verbe : accord, temps, mode.
2. Lire la phrase à voix haute dans sa tête : un mot en trop, un mot manquant ou un mot à la mauvaise place s'entend.
3. Vérifier chaque mot rare : existe-t-il, et veut-il dire ce que la phrase lui fait dire ?
4. Pour finir, relire le texte entier à la place de celui qui le reçoit et dire en une phrase ce qu'il affirme. Si c'est impossible, ou si la fin ne découle pas du début, réécrire.
5. Le correcteur automatique (`agents/synthese/lib/relecture.mjs`) signale déjà la forme (typographie, calques connus, question mal formée, phrase de plus de 24 mots) avec les motifs de `agents/langue/motifs.json`. Il ne voit pas le sens : les étapes 1 à 4 restent nécessaires.

Une seule passe de correction. Si le texte sonne encore faux après, le défaut est dans le fond : ajouter un fait, une date ou un détail vécu donné par l'Auteur, pas un nouveau polissage.

## Grammaire : les pièges qui reviennent
- Subjonctif après « sans que », « bien que », « pour que », « avant que », « jusqu'à ce que », et dans une relative qui suit une négation ou « sans » : « sans humain qui comprenne », pas « qui comprend ».
- Indicatif après « après que » : « après qu'il a publié ».
- Accord du participe passé : avec « être », accord avec le sujet ; avec « avoir », accord avec le complément d'objet placé avant (« les failles qu'ils ont trouvées »).
- Accord sujet-verbe quand le sujet est loin du verbe ou collectif : « la plupart des mesures sont », « une série de tests a montré ».
- Infinitif ou participe : « il faut vérifier », « j'ai vérifié ». Test : remplacer par « vendre / vendu ».
- « tout » : « ils sont tout prêts », « elles sont toutes prêtes », « tous les tests ».
- Homophones : a / à, ou / où, ce / se, ces / ses, leur / leurs, quel que / quelque, quoique / quoi que.
- Élision et contractions : « de les » devient « des », « à le » devient « au », « que il » devient « qu'il ».
- Impératif à la 2e personne : « vérifie », « garde », « va » sans s, sauf devant « en » et « y » (« vas-y », « parles-en »).
- Le genre des mots courants de l'IA : un prompt, un token, un modèle, un agent, une API, une IA, un LLM, une fenêtre de contexte, un benchmark.

## Les mots à leur place
- Question avec « tu » : le mot interrogatif d'abord, puis une forme correcte. « Laquelle de ces six aurais-tu du mal à expliquer ? » ou « Laquelle de ces six est-ce que tu aurais du mal à expliquer ? », pas « Laquelle de ces six tu aurais eu du mal ».
- La négation est complète à l'écrit : « ne... pas », « ne... plus », « ne... que ». Pas de « c'est pas ».
- L'adverbe se place après le verbe conjugué : « il a déjà publié », « elle écrit souvent ».
- Pas de calque de l'anglais dans l'ordre des mots : « faire sens » devient « avoir du sens », « basé sur » devient « fondé sur » ou « d'après », « adresser un problème » devient « traiter un problème », « supporter » (un format) devient « prendre en charge », « définitivement » ne veut pas dire « definitely » (« vraiment », « sans aucun doute »).
- Pas de mot inventé ou douteux (« reperdre ») : prendre le mot simple (« sans rien perdre »).
- Un pronom doit avoir un seul référent possible. Si « il » peut désigner deux choses, répéter le nom. Le référent est écrit avant le pronom : pas de « ça » qui annonce ce qui n'est pas encore dit.
- Pas de conclusion après un doute : un texte qui commence par « je ne sais pas si » ne peut pas finir par « donc ». Dire d'abord le fait sûr, puis sa limite, en deux phrases.
- Une phrase, une idée. Si une phrase dépasse deux lignes, la couper. Repère : 24 mots, le seuil des guides de langage clair. Le sujet et le verbe arrivent tôt et restent proches.
- Le verbe plutôt que le nom : « j'ai installé », pas « j'ai procédé à l'installation » ; « décider », pas « prendre une décision ». Trois noms en -tion, -ité ou -ance dans une phrase : la refaire avec des verbes et des personnes qui agissent. C'est le défaut le mieux mesuré du français écrit par une IA (trop de noms, trop peu de verbes et de pronoms).
- Les mots qu'on dit, pas les mots de rapport : « pour » (afin de), « mais » ou « pourtant » (néanmoins, toutefois), « et » ou « aussi » (en outre, par ailleurs), « dans » ou « chez » (au sein de, dans le cadre de), « si » (dans la mesure où), « avant » (préalablement). Pas de « il convient de noter que », « force est de constater » : dire la chose.
- « Du coup » : seulement pour une conséquence immédiate, une fois par texte au plus. Pas à la place de « donc », ni en début de phrase pour meubler (avis de l'Académie française).
- Autres calques : « prendre pour acquis » devient « tenir pour acquis », « être en charge de » devient « être chargé de » ou « s'occuper de ».
- Mots anglais : seulement les termes du métier sans équivalent courant (prompt, token, benchmark, « cognitive surrender »). Expliqués à la première occurrence, sans accord fantaisiste.

- Écrire comme on parle à un collègue : « se sentent un peu moins bien », pas « déclarent un bien-être plus faible » ; « à contrecœur », pas « ceux qui s'y résignent ». Pas de vocabulaire d'étude ni de traduction mot à mot de la Source.

## Typographie française
- Espace avant « : », « ; », « ? », « ! » et à l'intérieur des guillemets « comme ceci ».
- Guillemets français « » pour citer, jamais de guillemets droits dans un post.
- Apostrophe : « l'IA », « qu'il », « aujourd'hui ».
- Majuscule en début de phrase et aux noms propres seulement. Pas de majuscule aux jours, aux mois, aux langues (« en anglais »), ni à chaque mot d'un titre.
- Accents sur les majuscules : « À », « É », « Ça ».
- Nombres : espace entre les milliers (« 18 000 »), virgule décimale (« 67,4 »), espace avant « % » et avant l'unité.
- Liste à puces : toutes les puces ont la même forme (toutes un verbe à l'infinitif, ou toutes un nom), et la phrase d'introduction se lit avec chacune.
