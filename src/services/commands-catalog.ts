/**
 * CARDOSO AI — Single Source of Truth for ALL Platform Rules & WhatsApp Commands.
 *
 * Powers:
 * 1. Live PDF Generation (`user-guide-pdf.service.ts` -> `!rules` / `!pdf` / `/api/rules/pdf`)
 * 2. CLI PDF Generator (`scripts/generate-commands-pdf.js`)
 * 3. Admin Dashboard, Client Portal Dashboard & Standalone `/rules` Modern Web UI
 */

export type CommandAudience = 'admin' | 'public' | 'owner';

export interface PlatformRule {
  id: string;
  icon: string;
  badge: string;
  accent: 'cyan' | 'emerald' | 'amber' | 'violet' | 'red';
  title: string;
  summary: string;
  points: string[];
}

export interface CommandEntry {
  cmd: string;
  role: CommandAudience;
  roleLabel: string;
  desc: string;
  example: string;
  note?: string;
  isNew?: boolean;
}

export interface CommandCategory {
  id: string;
  icon: string;
  title: string;
  subtitle: string;
  accent: 'cyan' | 'emerald' | 'amber' | 'violet' | 'red';
  commands: CommandEntry[];
}

export const PLATFORM_RULES: PlatformRule[] = [
  {
    id: 'security_permissions',
    icon: '🛡️',
    badge: 'AMNI 100%',
    accent: 'red',
    title: 'Kala Saaridda Awoodaha (Admin vs Dadweyne)',
    summary: 'Amarrada maamulka waxaa fulin kara oo keliya mulkiilaha taleefanka iyo Staff Admins-ka diiwaangashan.',
    points: [
      'Taleefanka WhatsApp-ku ku xidhan yahay (Host / isFromMe) iyo ADMIN_PHONE_NUMBERS ayaa leh awoodda buuxda.',
      'Qof kasta oo kale oo isku daya amarro maamul (sida !status, !kick, !dir-group, !off group) isla markiiba waa la xannibayaa.',
      'Xogta wada-hadalka qof kasta (Memory) waa mid gooni u xidhan oo aysan dad kale arki karin.',
    ],
  },
  {
    id: 'group_human_stealth',
    icon: '🤫',
    badge: 'HUMAN STEALTH',
    accent: 'cyan',
    title: 'Xeerarka Group-yada & Jawaabta Bani-aadamka',
    summary: 'Group-ka dhexdiisa bot-ku wuxuu u dhaqmaa sidii qof caadi ah oo hadallo gaagaaban ku jawaaba.',
    points: [
      'Marka laguu @tag gareeyo ama lambarkaaga la xuso (PN, LID, 063..., 252...), wuxuu ku jawaabaa hadal gaaban oo dabiici ah.',
      'Marka @all, @everyone, @dhammaan, ama 4+ qof hal mar la wada tag gareeyo — 100% wuu aamusayaa (xitaa "Typing..." ma muujinayo).',
      'Qor !off group gudaha group-ka si group-kaas kaliya loo damiyo, ama DM-kaaga si dhammaan group-yada loo damiyo (!on group dib u fur).',
    ],
  },
  {
    id: 'anti_ban_broadcast',
    icon: '🚀',
    badge: 'ANTI-BAN SHIELD',
    accent: 'emerald',
    title: 'Xeerarka Fariin-Wadareedka Badbaadada Leh (!dir-group & !fariin)',
    summary: 'Ilaalinta lambarkaaga WhatsApp si aan loogu xayirin spam ama diris degdeg ah.',
    points: [
      '!dir-group wuxuu diraa 20 qof dufcaddiiba iyadoo hakad 12–22s ah iyo nasasho qofka 10-aad u dhaxayso.',
      '20-ka fariin mid walba xaga hore iyo xaga dambe qoraal is-bedbeddelaya ayuu yeeshaa, qofna mar labaad looma celiyo.',
      'Haddii 3 fariin oo isxiga ay fashilmaan, Emergency Auto-Stop ayaa joojinaya. Wakhti kasta ku jooji !jooji-group ama 1jooji-group.',
    ],
  },
  {
    id: 'human_chat_silence',
    icon: '💬',
    badge: 'ZERO BOT LOOP',
    accent: 'violet',
    title: 'Edebta Wada-hadalka & Bot-to-Bot Shield',
    summary: 'Sheeko dabiici ah oo aan dhammaanayn, stickers aamusan, iyo joojinta laba bot oo is-weydaarsada.',
    points: [
      'Stickers iyo reaction emojis (👍, 😂, ❤️) qoraal looguma jawaabo (100% aamusnaan).',
      'Fariimaha xidhitaanka ("waan fiicanahay", "alx", "ok", "haye") su\'aal la\'aan waa la dejiyaa si aysan sheekadu u jiitamin.',
      'Laba bot oo CARDOSO ah ama bot dibadda ah marnaba iskuma jawaabaan (4-Layer Bot-to-Bot Loop Shield).',
    ],
  },
  {
    id: 'privacy_optout',
    icon: '🔒',
    badge: 'PRIVACY & OPT-OUT',
    accent: 'amber',
    title: 'Xuquuqda Qofka, Opt-Out & Ka-Hortagga Tuugada',
    summary: 'Ixtiraamka rabitaanka macmiilka iyo hubinta rasiidhada lacag-bixinta.',
    points: [
      'Qofkii qora "jooji" ama "stop" toos ayaa looga saarayaa dhammaan liisaska broadcast-ka (!fariin & !dir-group).',
      'Qofkii qora "!tirtir" ama "!clear" dhammaan taariikhda sheekadiisa waa laga masaxayaa database-ka.',
      'Rasiidhada Zaad/eDahab waxaa lagu hubiyaa SLSH vs USD, magaca meheradda, iyo Tix-ka si hal rasiid aan 2 jeer loo marin.',
    ],
  },
  {
    id: 'rules_pdf_access',
    icon: '📘',
    badge: 'LIVE PDF & WEB',
    accent: 'cyan',
    title: 'Helidda Xeerarka & Buugga Amarrada (WhatsApp & Web)',
    summary: 'Mar kasta oo amar cusub lagu daro koodhka, PDF-ka iyo Dashboard-ku isku mar ayay is-cusboonaysiiyaan.',
    points: [
      'WhatsApp-kaaga (Self-Chat/DM) ku qor !rules ama !pdf si bot-ku isla markiiba kuugu soo diro Buugga PDF-ka oo dhammaystiran.',
      'Web Dashboard-ka (/admin, /client, ama /rules) ka baadh amar kasta, hal gujis ku koobi, ama PDF ka soo degso.',
    ],
  },
];

export const COMMAND_CATEGORIES: CommandCategory[] = [
  {
    id: 'ai_controls',
    icon: '🤖',
    title: 'Kantaroolka AI, Group Tag & Xeerarka (Human AI Controls)',
    subtitle: 'Xakamee goorta uu bot-ku hadlayo, qofka uu ka aamusayo, group-yada, caafimaadka bot-ka & buugga PDF-ka.',
    accent: 'cyan',
    commands: [
      {
        cmd: '!rules / !pdf / !amarada',
        role: 'public',
        roleLabel: 'QOF KASTA / ADMIN',
        desc: 'Soo dir Buugga Rasmiga ah ee Xeerarka & Dhammaan Amarrada (PDF dhammaystiran oo toos loogu soo diro WhatsApp).',
        example: '!rules   ama   !pdf   ama   !buug',
        note: 'Group-yada !maamul shidan yahay waxay dadka u tustaa xeerarka kooxda; DM/Self-Chat ama "!rules pdf" waxay soo dirtaa PDF-ka buuxa.',
        isNew: true,
      },
      {
        cmd: '!off group / !on group',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Ka dami ama dib u fur jawaabta group-ka. Gudaha group = group-kaas kaliya (xaqiijintu DM-kaaga ayay kuu timaaddaa); DM/Self-Chat = dhammaan group-yada.',
        example: '!off group   ama   !on group',
        note: 'Wuxuu ku kaydsamaa disk-ga — xitaa haddii bot-ku restart noqdo wuu xasuusanayaa.',
        isNew: true,
      },
      {
        cmd: '!off groups / !on groups / !off group status',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Hal mar ka dami ama dib u fur dhammaan group-yada, ama eeg liiska group-yada xidhan.',
        example: '!off groups   /   !on groups   /   !off group status',
        isNew: true,
      },
      {
        cmd: '@Tag / Lambarka Group-ka (Human Stealth)',
        role: 'public',
        roleLabel: 'AUTO HUMAN AI',
        desc: 'Marka group lagaa soo @tag gareeyo (PN/LID) ama lambarkaaga la qoro (063.../252...), wuxuu ugu jawaabaa hadal gaaban oo bani-aadam u eg. @all/@everyone/@dhammaan wuu ka aamusaa!',
        example: '@252634xxxxxx xagee joogtaa?   ama   0634xxxxxx ii waran',
        isNew: true,
      },
      {
        cmd: '!on / !off',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Shid ama dami AI Chatbot-ka guud ahaan (Master AI Switch).',
        example: '!off   (aamusnaan guud)   /   !on   (shid AI)',
      },
      {
        cmd: '!off <lambar> / !on <lambar>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Qof gaar ah ka dami ama dib ugu fur AI-ga, jawaabta status-ka, iyo call-reject-ga (Chat aamusan).',
        example: '!off 252634xxxxxx   ama   quote fariintooda + !off',
      },
      {
        cmd: '!off list',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Soo bandhig liiska dhammaan lambarrada AI-gu hadda ka xidhan yahay.',
        example: '!off list',
      },
      {
        cmd: '!info / !info errors / !info clear',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Eeg xaaladda bot-ka (WhatsApp, RAM, Uptime, Group AI, Auto-View) iyo dhammaan khaladaadka oo wata faylka & line-ka.',
        example: '!info   /   !info errors   /   !info clear',
      },
      {
        cmd: '!maamul / !bot-help',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Soo bandhig liiska degdegga ah ee amarrada maamulka gudaha WhatsApp.',
        example: '!maamul',
      },
      {
        cmd: '!botchat on / off / <lambar> <fariin>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Shid ama xidh sheekada dabiiciga ah ee laba bot (sidii dadka — 0% hadal celcelin, ilaa 8 wareeg oo macasalaamo dabiici ah ku xidhma), ama toos u bilow sheeko.',
        example: '!botchat on   /   !botchat off   /   !botchat 25263xxxxxxx Asc waran?',
        isNew: true,
      },
      {
        cmd: '!cardoso on / off / stats',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Shid/dami bot-ka guud ahaan ama group-kan oo keliya, ama eeg stats-ka.',
        example: '!cardoso off   /   !cardoso on   /   !cardoso stats',
      },
    ],
  },
  {
    id: 'group_dm_broadcast',
    icon: '📨',
    title: 'Dirista Private DM Group (!dir-group) & Smart Broadcast',
    subtitle: 'U dir fariimo shakhsiyeed xubnaha group-yada (20 qof dufcaddiiba) ama contacts-kaaga iyadoo Anti-Ban ilaalinayso.',
    accent: 'emerald',
    commands: [
      {
        cmd: '!dir-group <Magaca Group-ka> | <Fariinta>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'U dir Private DM 20 qof dufcaddiiba oo group-kaas ku jira (Self-Chat-kaaga ka dir). Qof walba xaga hore & dambe qoraal is-bedbeddelaya ayuu helaa, mar labaadna looma diro!',
        example: '!dir-group Ardayda Tech | Berri 8:00 kulan baa jira   (ama + halkii |)',
        note: 'Anti-Ban: Hakad 12–22s qofkiiba + nasasho 30–45s qofka 10-aad + Emergency Stop.',
        isNew: true,
      },
      {
        cmd: '!dir-group list / !dir-group 1 | <Fariinta>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Soo saar liiska group-yadaada oo lambarsan iyo tirada dadka hore loogu diray, kadibna lambarka liiska wax ku dir.',
        example: '!dir-group list   kadib   !dir-group 1 | Fariintaada',
        isNew: true,
      },
      {
        cmd: '!jooji-group / 1jooji-group',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Isla markiiba jooji dirista !dir-group ee socota (intii baxday way kaydsan yihiin mana lagu celinayo).',
        example: '!jooji-group   ama   1jooji-group',
        isNew: true,
      },
      {
        cmd: '!dir-group reset <Magaca Group-ka>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Nadiifi liiska dadkii hore fariinta loogu diray ee group-kaas marka aad fariin cusub oo kale bilaabayso.',
        example: '!dir-group reset Ardayda Tech',
        isNew: true,
      },
      {
        cmd: '!fariin <qoraal> / !broadcast <qoraal>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'U dir fariin shakhsiyeed (Personalized) ilaa 50 qof oo cusub oo contacts-kaaga ah.',
        example: '!fariin Salaan {name}, waxaan haynaa ogeysiis cusub!',
      },
      {
        cmd: '!barasho [Magacaaga]',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Olole barasho Soomaali ah oo kala saara contacts-ka magacoodu kaydsan yahay iyo kuwa aan magac lahayn.',
        example: '!barasho Maxamed',
      },
      {
        cmd: '!jooji',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Isla markiiba jooji fariin-wadareedka (!fariin, !barasho, ama !dir-group) ee hadda socota.',
        example: '!jooji',
      },
      {
        cmd: '!contacts / !fariin stats / !fariin reset',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Eeg wadarta contacts-ka, inta fariinta gaadhay & inta hadhay, ama dib u bilow liiska broadcast-ka.',
        example: '!contacts   /   !fariin stats   /   !fariin reset',
      },
      {
        cmd: '!fariin-test <qoraal>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Tijaabi sida fariintaadu qofka ugu muuqanayso (Preview) ka hor inta aadan dadka u dirin.',
        example: '!fariin-test Salaan dhammaan, qiime dhimis baa jirta!',
      },
      {
        cmd: '!dar <lambarro> / !shub (ama .vcf)',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Gacanta ku dar lambarro cusub, ka soo gali faylasha kaydsan (!shub), ama toos u soo dir fayl contacts .vcf/.csv.',
        example: '!dar 252634111111, 252634222222   /   !shub',
      },
      {
        cmd: '!bclist / !bc cod / !bc podcast',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Maamul WhatsApp Broadcast Lists (list/add/sync) una dir Cod Voice Note ama Podcast toos ah liiskaas.',
        example: '!bclist   /   !bc cod 1 Salaan dhammaan   /   !bc podcast 1 Mawduuc',
      },
    ],
  },
  {
    id: 'status_stories',
    icon: '📱',
    title: 'WhatsApp Status (Stories), Auto-View & Link Campaign',
    subtitle: 'Soo dhig status qoraal/sawir/video/cod, daawo status-yada dadka 24/7, kuna maamul is-dhaafsiga link-yada.',
    accent: 'violet',
    commands: [
      {
        cmd: '!view on / !view off',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'HAL AMAR OO WADA JIRA: Daawashada Status-ka (Seen) + Emoji Reaction + Faallada AI hal mar wada shid ama dami.',
        example: '!view on   ama   view off',
      },
      {
        cmd: '!status <qoraal / media>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'WhatsApp Status cusub soo dhig: qoraal midabbo leh, ama sawir/video/cod wata caption !status.',
        example: '!status Maalin wanaagsan dhammaan asxaabta!',
      },
      {
        cmd: '!status-ai [mawduuc]',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'AI ayaa si dabiici ah u curinaysa status xikmad, dhiirigelin, ama ganacsi ah kadibna toos u dhigaysa.',
        example: '!status-ai dhiirigelin   ama   !status-ai ganacsi',
      },
      {
        cmd: '!statusviews / !daawadeyaasha',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Soo saar liiska dadka daawatay status-kaaga (magaca, lambarka & waqtiga).',
        example: '!statusviews   ama   !daawadeyaasha',
      },
      {
        cmd: '!deletestatus [id / all]',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Tirtir status-kii ugu dambeeyay, mid gaar ah, ama dhammaan status-yada (Delete for everyone).',
        example: '!deletestatus   /   !deletestatus all',
      },
      {
        cmd: '!autoview / !statusreact / !statuscomment on|off',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Si kala gaar ah u shid/dami Auto-Seen, Emoji Reactions, ama Faallada AI ee status-yada dadka.',
        example: '!autoview on   /   !statusreact on   /   !statuscomment off',
      },
      {
        cmd: '!statusmode / !statuscooldown / !statusinfo',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Dooro nooca falcelinta (reaction/comment/both), deji saacadaha cooldown, ama eeg warbixinta Status AI.',
        example: '!statusmode both   /   !statuscooldown 4   /   !statusinfo',
      },
      {
        cmd: '!link on / !link off / !link set',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Status Link Campaign Mode: Deji flyer + WhatsApp link si dadka link soo dira status loogu dhigo looguna celiyo kaaga.',
        example: '!link set https://wa.me/252634xxxxxx   /   !link on   /   !link off',
      },
    ],
  },
  {
    id: 'group_governor',
    icon: '👥',
    title: 'Maamulka Kooxaha & Autonomous AI Governor (Groups 100%)',
    subtitle: 'Xakamee groups-kaaga oo dhan: Anti-Link, 3-Strike Profanity, Polls, Curfew, Ghost Vault & Auto-Add.',
    accent: 'amber',
    commands: [
      {
        cmd: '!maamul on [magaca] / !maamul off',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Autonomous Takeover: Bot-ku 24/7 ha ilaaliyo kooxda (Anti-Link Auto-Kick, Anti-Cay 3-Strikes, Auto-Welcome).',
        example: '!maamul on   ama   !maamul on Jaamacadda',
      },
      {
        cmd: '!maamul enhance / topic / rules / status',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'AI Logo & Description u samee kooxda, soo dhig doodda maalinta, xeerarka kooxda, ama eeg liiska groups-ka la maamulo.',
        example: '!maamul enhance   /   !maamul topic   /   !maamul rules   /   !maamul status',
      },
      {
        cmd: '!maamul lock / unlock / strikes / clearstrikes',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Xidh/fur beddelista xogta kooxda, eeg xubnaha qaba digniinaha (Strikes 1–3), ama ka tirtir digniinaha qof gaar ah.',
        example: '!maamul strikes   /   !maamul clearstrikes @user',
      },
      {
        cmd: '!tagall [fariin] / !dhammaan',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Dhammaan xubnaha kooxda hal mar @tag ku wada dhufo ogeysiis muhiim ah.',
        example: '!tagall Shir degdeg ah caawa 8:00 PM!',
      },
      {
        cmd: '!add <lambar> / !kick @user',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Xubin cusub ku dar kooxda (+ soo dhawayn) ama qof ka saar kooxda (+ sagootin).',
        example: '!add 252634xxxxxx   /   !kick @user',
      },
      {
        cmd: '!promote @user / !demote @user',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Xubin ka dhig Group Admin (!dalacsii) ama ka qaad maamulnimada (!hoos-u-dhig).',
        example: '!promote @user   /   !demote @user',
      },
      {
        cmd: '!mute / !unmute',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Xidh kooxda (Admins oo kaliya ayaa qori kara) ama dib u fur dhammaan xubnaha.',
        example: '!mute   (ama !xidh)   /   !unmute   (ama !fur)',
      },
      {
        cmd: '!grouplink / !groupinfo',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Soo qaad WhatsApp Invite Link-ga kooxda ama xogta xubnaha & admins-ka kooxda.',
        example: '!grouplink   /   !groupinfo',
      },
      {
        cmd: '!poll +<mawduuc> [+<tirada>] [waqtiga]',
        role: 'admin',
        roleLabel: 'GROUP ADMIN',
        desc: 'Tartan Aqoon AI ah oo toos ah: Mawduuc kasta wuxuu ka diyaariyaa ilaa 10 su\'aalood oo WhatsApp Poll ah, wuxuu dhigaa waqti (default 10 daqiiqo), markuu dhammaadona wuxuu shaacinayaa magacyada, lambarrada & hambalyada cidda saxday!',
        example: '!poll +Diinta Islaamka   /   !poll Taariikhda Soomaalida +10   /   !poll +Sayniska +5 5m',
        note: 'Ku jooji oo natiijada isla markiiba soo saar: !poll stop  •  Eeg waqtiga hadhay: !poll status',
        isNew: true,
      },
      {
        cmd: '!poll <su\'aal> | <opt1> | <opt2>',
        role: 'admin',
        roleLabel: 'GROUP ADMIN',
        desc: 'Samee codbixin WhatsApp Poll ah oo gacan-ku-samays ah gudaha group-ka.',
        example: '!poll Goormaynu kulannaa? | Caawa 8PM | Berri 4PM',
      },
      {
        cmd: '!curfew on/off / !hurdo',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Smart Night Curfew: Group-ka habeenkii saacad cayiman si toos ah u xidh, subaxdiina u fur.',
        example: '!curfew on 23 6   /   !curfew off',
      },
      {
        cmd: '!ghost / !deleted',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Ghost Vault: Soo saar fariimihii la tirtiray (Delete for everyone) ee kooxda dhexdeeda.',
        example: '!ghost',
      },
      {
        cmd: '!autoadd on/off/run/status',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Maalin walba xubno cusub oo contacts-kaaga ah si toos ah ugu dar group-ka (Auto-Growth).',
        example: '!autoadd on 5   /   !autoadd run   /   !autoadd status',
      },
      {
        cmd: '!schedule HH:MM <fariin> / list / cancel',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Deji xayeysiis ama ogeysiis waqti go\'an si toos ah loogu diro group-ka.',
        example: '!schedule 20:00 Casharkii wuu bilaabmayaa!   /   !schedule list',
      },
      {
        cmd: '!leaderboard / !inactive [days]',
        role: 'admin',
        roleLabel: 'ADMIN / GROUP',
        desc: 'Eeg xididdada quiz-ka kooxda (!leaderboard) ama soo saar xubnaha aamusan ee aan wax qorin (!inactive 7).',
        example: '!leaderboard   /   !inactive 14',
      },
    ],
  },
  {
    id: 'podcast_voice_media',
    icon: '🎙️',
    title: 'Podcast Studio, Codka Soomaaliga, Sawirrada & Code',
    subtitle: 'Soo saar Podcast 2-qof ah, codad dabiici ah, sawirro AI ah, qoraal u beddelista codka & JavaScript runner.',
    accent: 'violet',
    commands: [
      {
        cmd: '!podcast [mawduuc / daqiiqado]',
        role: 'admin',
        roleLabel: 'ADMIN / CREATOR',
        desc: 'NotebookLM-style Somali Podcast Studio: Samee barnaamij cod ah oo Safa & Maxamed kaga doodaan mawduuc, PDF, Sawir, Link, ama fariin aad quote ku qabatay!',
        example: '!podcast 2m Mustaqbalka AI ee Soomaaliya   (ama Reply PDF + !podcast)',
        isNew: true,
      },
      {
        cmd: '!cod <lambar> <fariin>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Qoraalkaaga u rog Cod Soomaali dabiici ah (WhatsApp PTT Voice Note) oo toos ugu dir lambarkaas.',
        example: '!cod 252634xxxxxx Asc walaal, dalabkaagii waa diyaar!',
      },
      {
        cmd: '!safa / !maxamed / !voice',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Dooro ama beddel codka aad rabto inuu bot-ku kugula hadlo — Safa 👩 (Gabadh) ama Maxamed 👨 (Wiil). Admin-ku wuxuu default guud uga dhigi karaa !setvoice safa / !setvoice maxamed.',
        example: '!safa   /   !maxamed   /   @cod safa ii sharax casharkan',
        isNew: true,
      },
      {
        cmd: '@cod <su\'aal> / Soo Duub Cod',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Cod soo duub (xitaa View-Once 1) ama qor @cod si bot-ku cod Soomaali dabiici ah kuugu soo jawaabo.',
        example: '@cod ii sharax sida ganacsi online ah loo bilaabo',
      },
      {
        cmd: '!4k / !photoshop / !quruxi / !blur / !passport / !restore',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Studio-ga 4K Photoshop: Sawir soo dir (ama reply ku qabo) si uu 4K Ultra-HD (3840px) ugu qurxiyo sida Adobe Photoshop — nadiifinta maqaarka dabiiciga ah, iftiin studio 85mm, DSLR background blur, beddelka dharka/background-ka, passport photo, soo-nooleynta sawirrada duugga ah, iyo dirista faylka 4K ee aan WhatsApp yarayn!',
        example: '(Sawir) !4k   /   !photoshop suit madow ii gali   /   !blur   /   !passport   /   !restore',
        note: 'Haddii aad qorto "4k" ama "!photoshop", wuxuu kuu soo dirayaa Preview + Faylka 4K ee aan la yarayn (Zero-Compression Document). Reply ku qabo sawirka si aad wax kale uga saxdo!',
        isNew: true,
      },
      {
        cmd: '@sawir <sharaxaad> / !sawir',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'U sheeg AI-ga sawirka aad rabto — isla markiiba wuu kuu sawirayaa tayo sare leh.',
        example: '@sawir dukaanka casriga ah ee Hargeysa',
      },
      {
        cmd: '!transcribe / !rogcodka',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Voice Note quote ku qabo oo qor !transcribe si codka loogu beddelo qoraal nadiif ah.',
        example: '(Quote Voice Note) !transcribe',
      },
      {
        cmd: '!code js <koodh> / !run',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Sandboxed Live Code Runner: Ku dhex fuli JavaScript toos ah gudaha WhatsApp oo hel natiijada.',
        example: '!code js console.log(15 * 24)',
      },
    ],
  },
  {
    id: 'direct_profile_calls',
    icon: '⚙️',
    title: 'Fariimo Toos ah, Auto-Reply, Profile & Wicitaannada (Calls)',
    subtitle: 'Maamul profile-kaaga WhatsApp, jawaabaha degdegga ah, contacts-ka & xidhidda wicitaannada.',
    accent: 'cyan',
    commands: [
      {
        cmd: '!reply <lambar> <fariin> / (Quote)',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Fariin toos ah u dir qof kasta (qoraal ama sawir), ama fariin quote ku qabo oo qor !reply <jawaab>.',
        example: '!reply 252634xxxxxx Waan helnay fariintaada!',
      },
      {
        cmd: '!autoreply add <erey> | <jawaab>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Samee jawaab degdeg ah oo AI la\'aan ah (0ms) mar kasta oo ereygaas la soo qoro.',
        example: '!autoreply add zaad | Zaad: 0634xxxxxx (Magaca: ...)',
      },
      {
        cmd: '!autoreply list / !autoreply delete <erey>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Eeg dhammaan auto-replies-ka kaydsan ama mid gaar ah tirtir.',
        example: '!autoreply list   /   !autoreply delete zaad',
      },
      {
        cmd: '!reject all / !unreject all',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Xidh dhammaan wicitaannada WhatsApp ee soo dhaca (Auto-Reject ON + Voice Note) ama dib u fur dhammaan.',
        example: '!reject all   /   !unreject all',
      },
      {
        cmd: '!reject <lambar> / !unreject <lambar>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Wicitaannada ka xidh ama dib ugu fur lambar gaar ah.',
        example: '!reject 252634xxxxxx   /   !unreject 252634xxxxxx',
      },
      {
        cmd: '!setname / !setbio / !setpp',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Beddel magaca WhatsApp-ka, Bio/About-ka, ama sawirka profile-ka (sawir wata caption !setpp).',
        example: '!setname CARDOSO PRO   /   !setbio Adeeg 24/7',
      },
      {
        cmd: '!save <lambar> <magac>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Qofka toos ugu kaydi WhatsApp Contacts-ka taleefankaaga.',
        example: '!save 252634xxxxxx Nimco Cali',
      },
      {
        cmd: '!block <lambar> / !unblock <lambar>',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Block saar ama ka qaad lambar dhib badan.',
        example: '!block 252634xxxxxx   /   !unblock 252634xxxxxx',
      },
      {
        cmd: '!delete / !react <emoji> / !pin (Quote)',
        role: 'admin',
        roleLabel: 'ADMIN ONLY',
        desc: 'Fariin quote ku qabo si aad u tirtirto (Delete for everyone), emoji ugu dhufato, ama u pin garayso.',
        example: '(Quote) !delete   /   (Quote) !react ❤️   /   (Quote) !pin',
      },
    ],
  },
  {
    id: 'islamic_views_saas',
    icon: '🕌',
    title: 'Salaadda & Eedanka, Views Hub (.vcf) & SaaS Onboarding',
    subtitle: 'Waqtiyada salaadda Somaliland, kordhinta status views-ka (.vcf), iyo diiwaangelinta macmiisha cusub.',
    accent: 'emerald',
    commands: [
      {
        cmd: '!salaad / !eedan / !prayer',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Eeg waqtiyada salaadda ee maanta, maqal Eedanka codka ah & Ducada Eedanka.',
        example: '!salaad   ama   !eedan',
      },
      {
        cmd: '!views / !vcf / !views-group',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Ku biir CARDOSO Views Hub oo hel fayl .vcf ah oo contacts diyaar ah si status views-kaagu u bato (Zero-Ban).',
        example: '!views   /   !vcf   /   !views-group on',
      },
      {
        cmd: '!join / !isdiiwaangeli',
        role: 'public',
        roleLabel: 'MACMIIL CUSUB',
        desc: 'Bilow is-diiwaangelinta WhatsApp-ka si aad u hesho bot-kaaga gaarka ah & bisha bilaashka ah.',
        example: '!join',
      },
      {
        cmd: '!pair',
        role: 'admin',
        roleLabel: 'MACMIIL / ADMIN',
        desc: 'Soo saar 8-lambar WhatsApp Pairing Code cusub oo hal taleefan lagu xidho.',
        example: '!pair',
      },
      {
        cmd: '!pending / !approve <id> / !reject <id>',
        role: 'owner',
        roleLabel: 'OWNER ADMIN',
        desc: 'Eeg codsiyada cusub ee sugaya, ogolow (!approve -> toos ugu dir 8-lambar & PDF), ama diid (!reject).',
        example: '!pending   /   !approve 252634xxxxxx',
      },
    ],
  },
  {
    id: 'public_users',
    icon: '✨',
    title: 'Adeegyada & Amarrada Dadweynaha (Public & Students)',
    subtitle: 'Wax kasta oo qof caadi ah, arday, ama macmiil u isticmaali karo si xor ah 24/7.',
    accent: 'cyan',
    commands: [
      {
        cmd: 'Chat Caadi ah (1-on-1 DM)',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Weydii su\'aal kasta (casharro, xisaab, koodh, ganacsi, talo) — wuu akhriyaa sawirro, PDF, video, cod, iyo View-Once 1.',
        example: 'Asc walaal, ii sharax sida Python For Loop u shaqeeyo.',
      },
      {
        cmd: '@cardoso <su\'aal>',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Groups-ka dhexdeeda kula hadal bot-ka adigoo ku bilaabaya @cardoso (mar walba qoraal ayuu ku jawaabaa).',
        example: '@cardoso qiimaha koorsada waa imisa?',
      },
      {
        cmd: 'Xasuusin (Reminder)',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Ku dheh bot-ka inuu waqti gaar ah ku xasuusiyo hawl ama ballan muhiim ah.',
        example: '30 daqiiqo kadib igu xasuusi inaan casharka akhriyo',
      },
      {
        cmd: 'jooji / stop',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Ka bax fariimaha broadcast-ka (Opt-out) — dib dambena fariin wadareed laguma soo dirayo.',
        example: 'jooji   ama   stop',
      },
      {
        cmd: '!tirtir / !clear',
        role: 'public',
        roleLabel: 'QOF KASTA',
        desc: 'Tirtir dhammaan taariikhda wada-hadalkaaga ee ku jirta database-ka (Right-to-be-Forgotten Privacy).',
        example: '!tirtir   ama   !clear',
      },
    ],
  },
];

export function getAllCommandsFlat(): Array<CommandEntry & { categoryId: string; categoryTitle: string }> {
  const out: Array<CommandEntry & { categoryId: string; categoryTitle: string }> = [];
  for (const cat of COMMAND_CATEGORIES) {
    for (const c of cat.commands) {
      out.push({ ...c, categoryId: cat.id, categoryTitle: cat.title });
    }
  }
  return out;
}

export function getCommandsCatalogSummary(): {
  totalRules: number;
  totalCategories: number;
  totalCommands: number;
  adminCommands: number;
  publicCommands: number;
} {
  const flat = getAllCommandsFlat();
  return {
    totalRules: PLATFORM_RULES.length,
    totalCategories: COMMAND_CATEGORIES.length,
    totalCommands: flat.length,
    adminCommands: flat.filter((c) => c.role === 'admin' || c.role === 'owner').length,
    publicCommands: flat.filter((c) => c.role === 'public').length,
  };
}
