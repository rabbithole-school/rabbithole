// Words that are never recorded or shown as a scholar's "new word", however
// rare: lib/newWords.ts checks a word and each of its inflection stems here.
const BLOCKED_WORDS_TEXT = [
  // Profanity and crude insults.
  "fuck fucked fucker fuckers fuckhead fuckheads fucking fucks motherfucker motherfuckers motherfucking",
  "shit shits shitted shitting shitty shittier shittiest shitfaced shithead shitheads shitload",
  "bullshit bullshits bullshitted bullshitter bullshitters bullshitting horseshit chickenshit chickenshits",
  "bitch bitched bitches bitching bitchy bitchier bitchiest bitchily bitchiness sonsofbitches",
  "bastard bastards bastardy bastardise bastardised bastardises bastardising bastardisation bastardisations",
  "bastardize bastardized bastardizes bastardizing bastardization bastardizations",
  "cunt cunts cocksucker cocksuckers dicks dickhead dickheads pecker peckers",
  "piss pissed pisser pissers pisses pissing pissoir pissoirs",
  "crap crapped crapper crappers crapping crappy crappier crappiest",
  "damn damned damnedest damnable damnably goddamn goddamned goddammit",
  "bollocks bollocking bollockings bugger buggered buggering buggery",
  "wank wanked wanker wankers wanking wanks twat twats",
  "arse arsed arses arsehole arseholes asshole assholes jackass jackasses",
  "douche douched douches schmuck schmucks putz putzes tosser tossers",
  // Slurs: racial and ethnic.
  "nigger niggers nigga niggas niggaz niggard niggards niggardly niggardliness",
  "negro negroes negroid darkie darkies coon coons spic spics chink chinks gook gooks kike kikes",
  "wetback wetbacks gringo gringos dago dagos dagoes kraut krauts limey limeys honky",
  "redneck rednecks hillbilly gyp gypped gypper gyppers gypping gypster gypsters gypsy gypsies",
  "squaw squaws mulatto mulattoes",
  // Slurs: sexual orientation and gender.
  "fag fags fagged fagging faggot faggots faggoting fagot fagots fagoting dyke dykes homo homos",
  "queer queers queered queering queerer queerest queerly queerness poof poofs poofter poofters",
  "ponce ponced ponces sissy",
  // Slurs: disability.
  "retard retarded retarding retards cripple crippled cripples crippler cripplers midget midgets",
  "imbecile imbeciles moronic moronically mongoloid mongoloids mongolism",
  // Sexual terms and sexual anatomy.
  "sexed sexing sexier sexiest sexily sexiness sexless sexpot sexpots sexting cybersex oversexed",
  "undersexed sexology sexologist sexologists",
  "bisexual bisexuals bisexuality bisexually homosexual homosexuals heterosexual heterosexuals",
  "heterosexuality heterosexually transsexual transsexuals transsexualism lesbian lesbians",
  "lesbianism intersex gayness homoerotic",
  "erotic erotica erotically eroticism orgasm orgasms orgasmic nympho nymphos nymphomania",
  "nymphomaniac nymphomaniacs masturbate masturbated masturbates masturbating masturbation",
  "masturbatory ejaculate ejaculated ejaculates ejaculating ejaculation ejaculations ejaculatory",
  "genital genitals genitalia genitally urogenital penis penises vagina vaginae vaginas vaginal",
  "vaginally vulva vulvae clitoris clitorises clitorides clitoral scrotum scrota scrotal",
  "testicle testicles testicular phallus phallic pubic nipple nipples buttock buttocks",
  "rectum rectums anus anuses anally semen sperm sperms spermatozoa spermatozoon spermicide",
  "spermicides spermicidal condom condoms dildo dildos fellatio cunnilingus blowjob blowjobs",
  "boner boners boobs boobies titty",
  "sodomy sodomite sodomites sodomise sodomised sodomises sodomising sodomize sodomized",
  "sodomizes sodomizing incest incestuous incestuously incestuousness",
  "rape raped rapes raping raper rapers rapist rapists molest molested molesting molests",
  "molestation molester molesters unmolested pedophile pedophiles pedophilia paedophile",
  "paedophiles paedophilia necrophilia necrophiliac necrophiliacs bestiality",
  "porn porno pornographic pornographer pornographers pornographically",
  "whore whores whorehouse whorehouses whoreish whoring harlot harlots harlotry strumpet",
  "strumpets trollop trollops floozy hussy slut sluts slutty sluttier sluttiest sluttish",
  "bimbo bimbos hooker hookers pimp pimps pimped pimping brothel brothels stripper strippers",
  "prostitute prostitutes prostituted prostituting prostitution",
  "copulate copulated copulates copulating copulation coitus fornicate fornicated fornicates",
  "fornicating fornication fornicator fornicators shag shags shagged shagging",
  "horny hornier horniest kinky fetish fetishes fetishism fetishist fetishists fetishistic",
  "lewd lewder lewdest lewdly lewdness smutty smuttier smuttiest smuttiness",
  "libido libidos libidinal libidinous aphrodisiac aphrodisiacs virginity",
  "sadomasochism sadomasochist sadomasochists sadomasochistic",
  // Crude bodily terms.
  "fart farted farting farts turd turds poop poops pooped pooping poopy puke puked pukes puking",
  "barf barfed barfing barfs booger boogers",
  // Drugs.
  "cocaine heroin heroins amphetamine amphetamines methamphetamine marijuana cannabis cannabises",
  "hashish crackhead crackheads junkie junkies druggie druggies stoner stoners",
  "booze boozed boozer boozers boozes boozing",
  // Self-harm.
  "suicide suicides suicidal overdose overdosed overdoses overdosing",
].join(" ");

export const BLOCKED_NEW_WORDS: ReadonlySet<string> = new Set(BLOCKED_WORDS_TEXT.split(" "));

/** Innocent words that strip to a blocked stem ("spices" → "spic"), found by
 *  running every UNCOMMON and RARE word through the stem check. */
export const BLOCKED_STEM_EXCEPTIONS: ReadonlySet<string> = new Set([
  "heroines", "spices", "spiced", "spicing", "pimply", "junkier", "junkiest",
  "chinked", "chinking", "crippling", "crapes", "retarder",
]);
