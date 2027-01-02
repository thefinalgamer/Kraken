/**
 * The FAQ, and the text of Kraken's home page.
 *
 * Lives in shared/ because both halves need it: the job that publishes the home
 * message, and the Worker that answers when somebody picks from the dropdown.
 *
 * WHY A DROPDOWN RATHER THAN PINNED POSTS. Four walls of text pinned in a
 * channel is four walls of text. A select menu is one tidy message that answers
 * privately, so the channel stays readable and nobody scrolls past the bit they
 * needed. The cost is Discord search — text inside a component is not indexed —
 * which is why the plain-text version is still worth pinning underneath for
 * anyone searching "private profile" at midnight.
 *
 * THE SCORING SECTION IS GENERATED, NOT WRITTEN. Those numbers changed three
 * times in the first day. A hand-written table would have been confidently
 * wrong within hours and nobody would have noticed for weeks — so it reads the
 * same config the scoring uses, and cannot disagree with the board.
 */

import { TIME_BOOST } from './times.mjs';
import { trophyPoints, DEFAULT_SCORING, LOCAL_RARITY, localMultiplier } from './scoring.mjs';

const scoringTable = () => {
  const rows = [
    ['Over 50% of players have it', 0],
    ['25% - a decent platinum', trophyPoints(25)],
    ['10%', trophyPoints(10)],
    ['5%', trophyPoints(5)],
    ['1%', trophyPoints(1)],
    ['0.1% - proper ultra rare', trophyPoints(0.1)],
  ];
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows
    .map(([label, points]) => `${label.padEnd(width)}  →  ${points} points`)
    .join('\n');
};

export const FAQ = [
  {
    value: 'joining',
    label: 'Getting on the board',
    description: 'Registering, verifying, private profiles, first scans',
    body:
      '## Getting on the board\n\n' +
      '**How do I join?**\n' +
      '`/register` with your PSN ID, then prove the account is yours. Two ways. Hit the ' +
      'button to link your PlayStation account through Discord, or paste a short code into ' +
      'your PSN "About Me" for thirty seconds. Either is fine.\n\n' +
      '**Why do I have to verify?**\n' +
      'So nobody can claim your account. Without it, anyone could type your PSN ID and take ' +
      'your score.\n\n' +
      '**"Couldn\'t read your trophies"?**\n' +
      'Your trophy list is private. On PS5: **Settings → Users and Accounts → Privacy → ' +
      'Gaming | Media → Anyone.** Also check *who can see your gaming history* on the same ' +
      'page. Set to No One it hides trophies even when the trophy setting looks right. ' +
      'Give it a few minutes, then `/update`.\n\n' +
      '**My first scan is taking ages.**\n' +
      'It reads your entire library. Minutes for most people, hours if you own thousands of ' +
      'games. It happens once. Every update after is two or three minutes, and you can close ' +
      'Discord while it runs.\n\n' +
      '**How do I get on the Streamers board?**\n' +
      'Run `/twitch`, then earn a trophy while you are live. Nothing from before that ' +
      'counts, because PlayStation does not say what was on screen.\n\n' +
      '**Do I have to keep running /update?**\n' +
      'No. Everyone is refreshed automatically once a week, and the whole board is re-priced ' +
      'every night. `/update` is for when you want your new trophies showing *now*.',
  },
  {
    value: 'movement',
    label: 'Why my points did that',
    description: 'Went up, went down, and why we disagree with PSNProfiles',
    body:
      '## Why my points did that\n\n' +
      '**They went UP and I didn\'t play anything.**\n' +
      'Someone else started a game you have finished, and got stuck on it. Trophies are worth ' +
      'more while people here are still working on them. Your score moving because of what ' +
      'other people do is the whole point of this board.\n\n' +
      '**They went DOWN.**\n' +
      '▫️ Somebody finished a game you both own, so it is back to its normal value\n' +
      '▫️ You earned your first trophy in a new game. That is when it joins your completion ' +
      'denominator, and your % dips until you make progress in it\n' +
      '▫️ A game you own got new DLC. Sony adding trophies is the same thing as you ' +
      'starting a game: they join your completion denominator, so your % dips until you ' +
      'earn them. A game you had at 100% can stop being at 100% overnight, and there is ' +
      'nothing anybody here can do about that\n' +
      '▫️ A trophy you own got more common worldwide\n\n' +
      'Nothing is ever taken away. `/update` shows you the split every time.\n\n' +
      '**This doesn\'t match PSNProfiles.**\n' +
      'It won\'t, and it isn\'t meant to. They count every trophy equally. We don\'t count easy ' +
      'ones at all, and we adjust for how rare something is *in this server*.\n\n' +
      '**My completion % is lower than PSNProfiles.**\n' +
      'Games worth zero points don\'t count toward it. If you have platted 100 cheap games, ' +
      'PSNProfiles counts all 100 and we count none. Buying games shouldn\'t raise your ' +
      'percentage. Only finishing real ones should.\n\n' +
      '**What about games I have never played?**\n' +
      'They do not count at all, in either direction. A game you have never earned a trophy ' +
      'in does not lower your completion, does not raise it, and deleting it off PSN does ' +
      'nothing to your score. Your backlog is yours; it costs you nothing to keep it.\n\n' +
      'One trophy is enough to start counting, even if PlayStation still shows the game at ' +
      '0%. Their percentage is weighted, so a single bronze in a long list can read as ' +
      'nothing. We go by whether you have earned something, not by the number.',
  },
  {
    value: 'scoring',
    label: 'How scoring works',
    description: 'The four rules, with the current numbers',
    body: () =>
      '## How scoring works\n\n' +
      'Four rules.\n\n' +
      '**1. Only hard trophies pay.**\n' +
      'A trophy is worth what its worldwide rarity says.\n' +
      '```\n' + scoringTable() + '\n```\n' +
      'A shelf full of cheap auto-plats gets you **nothing**, not "a bit", nothing. If no ' +
      'trophy in a game is hard for anyone, the whole game is worth zero.\n\n' +
      '**2. Your mates make your games worth more.**\n' +
      'Every trophy is worth more while people here are still stuck on it, and settles back ' +
      'to normal once everyone who owns it has finished. You have platted Bloodborne, someone ' +
      'else starts it and gets stuck → **your Bloodborne is worth more.** They finish it → ' +
      'back to normal. A game plenty of us own and nobody has beaten is worth up to ' +
      `**${LOCAL_RARITY.cap}×**.\n\n` +
      '**3. Long games pay a time boost.**\n' +
      `A game that takes ${TIME_BOOST.from} hours or more pays **${TIME_BOOST.points} extra points for ` +
      `every full ${TIME_BOOST.every} hours**, shared across its main game trophies. The time comes ` +
      'from people here who finished it, so your own hours never change it. **Your ' +
      'completion % never touches it**, you get all of it. DLC and idle games get no boost. PS4 ' +
      'and PS5 for now, PS3 and Vita later.\n' +
      'Play a game on PS4 and PS5 and you get it on both. **Trophies you auto popped from the ' +
      'other version pay no time boost**, only their normal points.\n\n' +
      '**4. Your completion % multiplies everything else.**\n' +
      'At 60% you bank 60% of what your trophies are worth. At 61% you bank 61%, and that ' +
      'extra point applies to **every game you have ever touched**, including ones you have ' +
      'not opened in years.\n' +
      'It pays in **whole percentage points**, so it lands as one lump when you cross 61%, ' +
      'not a trickle while you climb towards it. Nothing happens at 60.1%, 60.4% or 60.9%; ' +
      'everything happens at 61%. `/rank` tells you which one you are chasing.\n' +
      'Finishing old games is the fastest way up this board. Starting things and walking away ' +
      'drags the multiplier down across your whole library.\n\n' +
      '**What about "Not published"?**\n' +
      'Sony publishes a rarity figure for most trophies, but not straight away, and a new ' +
      'game can have some trophies priced and others still blank. A blank one is not an easy ' +
      'one, it is an unmeasured one, so in a game that already pays properly it is worth a ' +
      'holding **2 points** (5 for a platinum) until Sony publishes. The real price lands on ' +
      'the next rescore and is backdated to everyone who earned it. A game where nothing is ' +
      'hard gets nothing, blank figures included.\n\n' +
      '-# These figures are read live from the scoring config, so they are always current.',
  },
  {
    value: 'board',
    label: 'The board, roles and commands',
    description: 'Where the leaderboard is, how roles work, what to type',
    body: (env) =>
      '## The board, roles and commands\n\n' +
      '**Where is the leaderboard?**\n' +
      (env?.DISCORD_LEADERBOARD_CHANNEL_ID
        ? `<#${env.DISCORD_LEADERBOARD_CHANNEL_ID}>`
        : 'The pinned board channel') +
      '. Everyone is on it, split across as many messages as it takes, and it updates ' +
      'itself. `/leaderboard` gives you a private look at the five people either side of you.\n\n' +
      '**Why am I not on the Vita board?**\n' +
      'A game with one trophy list across several consoles counts once: on PS5 first, then ' +
      'PS4, then PS3, then Vita. So a PS4 and Vita game is on your PS4 board. Games worth ' +
      '0 points do not put you on any board.\n\n' +
      '**Why can\'t people see my `/rank`?**\n' +
      'Everything except the board is private to you, so nobody\'s chat gets buried. There is ' +
      'a **Share to channel** button on `/rank` when you want to show off.\n\n' +
      '**How do the roles work?**\n' +
      'Automatically, from where you are on the board.\n' +
      '🏆 **Platinum** - 1st, one person only\n' +
      '🏆 **Gold** - top 10%\n' +
      '🏆 **Silver** - the next third\n' +
      '🏆 **Bronze** - everyone else\n' +
      'They update themselves. Nothing to ask for.\n\n' +
      '**Someone has claimed my PSN ID / I typed mine wrong.**\n' +
      'Ask a mod - `/unlink` frees it, then `/register` again.\n\n' +
      '**What does the ⚠️ on a game mean?**\n' +
      'Some of its trophies cannot be earned any more. Usually the online servers ' +
      'were switched off, sometimes an event ended or a patch broke something. The ' +
      'note tells you which. On the website it is a gold label saying how many are ' +
      'unobtainable, or a red one when they all are.\n' +
      'PlayStation does not publish this, so it comes from **PSNP+**, a list ' +
      'crowd-sourced by trophy hunters who hit the wall and wrote it down: ' +
      'psnp-plus.huskycode.dev. Mods can add or clear a flag with `/flag`, and a mod ' +
      'always overrules the list.\n\n' +
      '**And the ⏳ or 🕒?**\n' +
      'That game is still finishable, but not for ever. A mod has put a date on it ' +
      '(servers closing, a licence expiring) and the clock counts down to it.\n' +
      '⏳ means **under a month left**. 🕒 means further out. When the date passes it ' +
      'becomes ⚠️ on its own, overnight. On the website it is a red countdown.\n' +
      'The difference matters: ⚠️ is a closed door, ⏳ is an invitation with a deadline. ' +
      'Closing games sort to the top of `/contested`, because a deadline beats a ' +
      'difficulty ranking every time.\n\n' +
      '**Commands**\n' +
      '`/rank` - where you are, and who you are chasing\n' +
      '`/leaderboard` - find yourself on the board\n' +
      '`/backlog` - what to play next, ranked by what finishing it is worth\n' +
      '`/game` - what any game is worth, and who here has played it\n' +
      '`/contested` - what we are all still stuck on, and paying the most for right now\n' +
      '`/update` - rescan now\n' +
      '`/register` - put your PSN ID on the board\n' +
      '`/verify` - prove the account is yours and start your first scan\n' +
      '`/faq` - this menu, from anywhere\n\n' +
      '**Mods only**\n' +
      '`/flag` - mark a game as having trophies nobody can earn any more, or put a ' +
      'closing date on one\n' +
      '`/supporter` - give somebody the supporter star\n' +
      '`/unlink` - free somebody\'s PSN link so it can be claimed again\n' +
      '`/addmember` - put somebody on the board by hand, skipping verification',
  },
  {
    value: 'website',
    label: 'The website',
    description: 'The board, game pages, the dice, and your rivals',
    body:
      '## The website\n\n' +
      'Everything the bot knows, with room to breathe. Discord is still the hub. You ' +
      'join here, you update here, the board posts here. The site is the window.\n\n' +
      '**Where is it?**\n' +
      'platinumintel.co.uk\n\n' +
      '**Do I need an account?**\n' +
      'No, and there is nothing to sign up for. If you are on the board you are already ' +
      'on the site. Nobody joins from there.\n\n' +
      '**What is on it?**\n' +
      '▫️ **Leaderboards** - all-time, PS5, PS4, PS3, Vita and streamers\n' +
      '▫️ **Your page** - every game you own, what each is worth, and what finishing it ' +
      'would pay. Click any name on the board\n' +
      '▫️ **Game pages** - every trophy in a game, how rare it is worldwide AND how many ' +
      'of us have it, split into the main game and each DLC\n' +
      '▫️ **Contested** - what we are all stuck on, and what is about to close for good\n' +
      '▫️ **The dice** - stuck for something to play? Three from your backlog, two from ' +
      'games you have never touched\n' +
      '▫️ **Head to head** - put your library next to anybody else\'s, down to the ' +
      'individual trophy\n' +
      '▫️ **Live now** - who from here is streaming at this moment, and what they are ' +
      'playing\n\n' +
      '**"How many of us have it". What is that?**\n' +
      'The column no other trophy site can show you. Every trophy says how many people ' +
      '*on this server* have earned it. "Four of us have this" is a different fact from ' +
      '"2% of the world has this", and it is usually the more interesting one.\n\n' +
      '**Secret trophies?**\n' +
      'Hidden until you ask. One button at the top of the list reveals the lot, so you ' +
      'cannot be spoiled by accident scrolling a game you have not played.\n\n' +
      '**Why is half the trophy list faded?**\n' +
      'Because you clicked through from somebody\'s page, so it is showing *their* ' +
      'trophies, earned ones lit and the rest dimmed. The bar at the top says whose. ' +
      'Click the ✕ to see the plain list.\n\n' +
      '**What are rivals?**\n' +
      'Up to five hunters you want to keep an eye on. Set them in Discord with ' +
      '`/rivals add`, and they show on your page as a little board of just them and ' +
      'you: rank, points, and how far ahead or behind each one is. Everyone can see ' +
      'everybody\'s, so being chased is part of it.\n\n' +
      '**How do goals work?**\n' +
      '`/goal` in Discord: pick points, completion, platinums, completed games or ' +
      'trophies, a target, and a date if you want one. The Goals tab on your page counts ' +
      'from where you were when you set it, and says whether you are on pace. ' +
      'The bot posts it when you get there.\n\n' +
      '**The points on a game page look lower than the game is worth. Why?**\n' +
      'Because they are *yours*, not the game\'s. A game worth 1,400 pays you 1,400 ' +
      'at 100% completion and 980 at 70%, so the number beside your name is what it ' +
      'actually adds to your score. Two people with the same trophies and different ' +
      'completions see different numbers, and that is the multiplier doing its job.\n\n' +
      '**How does head to head work?**\n' +
      'Type a name into the VS box on anybody\'s page, or on a game page for just that ' +
      'game. You get the two of you side by side, then three lists: games where they are ' +
      'further along, games where you are, and games only they have, biggest points ' +
      'first. Click any game and you get it trophy by trophy: one list, each row split ' +
      'down the middle, one colour a side.\n\n' +
      '**Why does head to head not compare points game by game?**\n' +
      'Because the same trophies are worth different amounts to different people. Every ' +
      'game is multiplied by your own completion, so a points column beside one game ' +
      'would read as a bug to anybody who did not already know that. Progress and trophy ' +
      'counts mean the same thing for both of you, so those are what the rows show.\n\n' +
      '**What do the colours on a progress bar mean?**\n' +
      'How far through the game you are. Bronze up to 39%, silver to 69%, gold to 99%, ' +
      'teal at 100%, when the whole card lights up too. A platinum turns the bar platinum blue at any percentage, because ' +
      'having the plat with DLC still outstanding is a different thing from the same ' +
      'number without it. Purple is separate, and it is the next section.\n\n' +
      '**Can I see it on my phone?**\n' +
      'Yes. All of it.',
  },
  /**
   * THE OVERLAY HAD NO DOCUMENTATION AT ALL, which is how JFL__Leon and Martin
   * lost a morning to a stray question mark and an OBS transform. Every answer
   * below is one of the questions actually asked in the server while it was
   * being built, in the order somebody hits them.
   */
  {
    value: 'streaming',
    label: 'Streaming and the overlay',
    description: 'The bar, the trophy pop, and what the purple means',
    body:
      '## Streaming and the overlay\n\n' +
      '**What is it?**\n' +
      'Two browser sources for OBS. A bar across the top or bottom of your stream with ' +
      'the game you are on, how far through it you are, your rank and your cabinet. And ' +
      'a trophy card that pops when you earn one, then gets out of the way.\n\n' +
      '**How do I get it?**\n' +
      '`/overlay` in Discord. It hands you both links privately, with the sizes to set.\n\n' +
      '**Does it brand my channel?**\n' +
      'No. There is no server name or website address anywhere on it, and no logo on the ' +
      'bar. Ours shows for about a second as a trophy pops, then turns into the trophy.\n\n' +
      '**How do I make it bigger?**\n' +
      'Add `&scale=125` to the end of the bar link for a quarter bigger, anything up to ' +
      '`&scale=200`. Set the browser source to the same size as your canvas, 1920 by ' +
      '1080 for most people, and the bar pins itself to the edge, so there is no height ' +
      'to work out and nothing to redo when you change the size.\n\n' +
      '**It looks exactly the same afterwards.**\n' +
      'OBS is still holding the old size. Right click the source, Transform, Reset ' +
      'Transform.\n\n' +
      '**Things vanish off the bar when I make it bigger.**\n' +
      'On purpose. At 150% there is more on the bar than fits across a 1920 canvas, so ' +
      'it drops the least useful things first: your console rank, then your completion, ' +
      'then this stream. The game, your progress, your points and your rank never go.\n\n' +
      '**The bar is showing the wrong game.**\n' +
      'Run `/setgame` and pick the right one. It changes on the next refresh, about ten ' +
      'seconds, and you can run it before you go live. This happens when you go back to ' +
      'a game you have not touched in a while, usually for DLC: the bar follows ' +
      'PlayStation, and PlayStation does not move a game up your recently played list ' +
      'until you earn something in it. So until your first trophy of the session lands, ' +
      'it still thinks you are on whatever you played last.\n\n' +
      '**What is Playing next on my page?**\n' +
      'Games you mean to play next, set with `/wishlist add` in Discord. Each one shows what ' +
      'it pays on this board, how many of us own it and how many have finished it, so it is a ' +
      'shortlist with prices rather than a pile of names. Twelve maximum, on purpose: a list ' +
      'of fifty is a library and nobody reads one.\n\n' +
      '**Do I have to undo `/setgame`?**\n' +
      'No. It comes off by itself the moment you earn a trophy in something else. It no ' +
      'longer comes off when your stream ends, so setting it before you go live sticks. ' +
      '`/setgame` on its own takes it off early.\n\n' +
      '**Does it use my Twitch category?**\n' +
      'No, and this is worth knowing because it surprises people. The bar reads what ' +
      'PlayStation says you are playing, not what your stream is labelled. Changing your ' +
      'category does nothing to it either way.\n\n' +
      '**What is the purple?**\n' +
      'Trophies earned in front of an audience. On the overlay it means this stream; on the ' +
      'website it means ever, on your progress bars and on the trophy cards themselves. ' +
      'It is the one colour here that means nothing else.\n\n' +
      '**How does it know I am live?**\n' +
      '`/twitch` with your channel name. The bot checks Twitch every few minutes, and ' +
      'while you are on air it asks PlayStation for new trophies every ten seconds, so a ' +
      'trophy pops seconds after the console chimes instead of waiting for your next ' +
      'update.\n\n' +
      '**Do I have to be streaming to use it?**\n' +
      'No. The bar works whenever it is on screen. The purple and the fast pops are the ' +
      'parts that need `/twitch`.\n\n' +
      '**Does it work on PS3?**\n' +
      'Yes, with one catch that is PlayStation\'s and not ours: a PS3 only uploads ' +
      'trophies when you sync, so nothing moves until you do. Sync as you go and it ' +
      'behaves like a PS5. Sync once at the end and everything lands at once, which ' +
      'still scores properly but only pops the newest one.\n\n' +
      '**Nothing pops at all.**\n' +
      'The card only announces trophies from the last half hour, so a backlog that ' +
      'arrives hours late is skipped rather than queued through your whole stream. If it ' +
      'is a fresh trophy and still nothing, check the pop is its own browser source and ' +
      'that "Shutdown source when not visible" is unticked.',
  },
  {
    value: 'panel',
    label: 'The Twitch panel and votes',
    description: 'Installing the panel, and letting chat pick your next game',
    body:
      '## The Twitch panel and votes\n\n' +
      '**Is there a Twitch panel?**\n' +
      'Yes. Search for **Platinum Intel** in your Twitch creator dashboard under ' +
      'Extensions, install it and activate it as a panel. Run `/twitch` first so it knows ' +
      'the channel is yours. It shows what you are playing, your list, your cabinet, your ' +
      'goals and the board, with no links anywhere on it.\n\n' +
      '**How do votes work?**\n' +
      'Your chat votes on what you play next, right on the panel. `/vote start` and pick ' +
      'where the games come from: **My list** (your `/wishlist` games, which is where ' +
      'channel-point requests go), **Backlog** (games you add with `/vote add`), or ' +
      '**Random 5** unfinished games from your library. Backlog and Random never pick a ' +
      'game with trophies you cannot get any more.\n\n' +
      'There is no timer: it stays open until you run `/vote end`, and the result is ' +
      'posted in the Discord. Viewers only see the results once they have voted, so nobody just ' +
      'follows the crowd, and it is one vote each for anybody logged in to Twitch. The ' +
      'winner does not go on your overlay by itself, because plenty of people vote on ' +
      'the next stream; `/setgame` it when you start.',
  },
  {
    value: 'supporting',
    label: 'Supporting Platinum Intel',
    description: 'Costs, the star, and what it does not buy',
    body:
      '## Supporting Platinum Intel\n\n' +
      'Platinum Intel is free and always will be. There is nothing behind a paywall, no board ' +
      'you cannot see, and no advantage anybody can buy.\n\n' +
      '**So why is there a link?**\n' +
      'Hosting costs real money every month and somebody pays it. If you want to chip ' +
      'in there is a Ko-fi link at the bottom of the site. If you do not, nothing about ' +
      'the board changes for you. That is the deal.\n\n' +
      '**What is the star next to some names?**\n' +
      'A thank-you. Bronze from the first month, silver at three, gold at six, platinum ' +
      'at a year. Once you have it you keep it, even if you stop. It says *you helped*, ' +
      'not *you are currently paying*.\n\n' +
      '**Does it get me anything?**\n' +
      '**No.** Not points, not rank, not tier, not a nudge up the board, not early ' +
      'access to anything. It is a small star beside your name and that is the entire ' +
      'feature. The board is a record of what people earned; the day it becomes ' +
      'something you can buy into, it is worth nothing to anybody.\n\n' +
      '**Do you see my card details?**\n' +
      'No. Ko-fi handles all of it. The only thing that reaches us is a number of ' +
      'months, typed in by a mod. There is no payment information in the database at ' +
      'all.',
  },
];

/** The body for one section. Some are functions so they can read live config. */
export const faqSection = (value, env) => {
  const entry = FAQ.find((f) => f.value === value);
  if (!entry) return null;
  return typeof entry.body === 'function' ? entry.body(env) : entry.body;
};

export const faqOptions = () =>
  FAQ.map(({ value, label, description }) => ({ value, label, description }));

/**
 * The home page blurb. Kept short on purpose — it is the first thing a new
 * member reads, and the detail is one click away in the dropdown.
 */
export const HOME_BLURB =
  'The trophy leaderboard is back.\n\n' +
  'Platinum Intel scores your PlayStation trophies on how **hard** they are, not how many you have. ' +
  'Easy trophies pay nothing, rare ones pay properly, and your overall completion multiplies ' +
  'the lot, so going back and finishing old games is the fastest way up.\n\n' +
  'It also watches the whole server: a game gets **more valuable while people here are still ' +
  'stuck on it**, so your points move when other people play.\n\n' +
  'The full board, every game and every trophy is at **platinumintel.co.uk**. No ' +
  'account needed, you are already on it.';

export { DEFAULT_SCORING, localMultiplier };
