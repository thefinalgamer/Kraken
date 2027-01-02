/**
 * Registers the slash commands with Discord. Run once, and again whenever a
 * command's name, description or options change.
 *
 *   DISCORD_APPLICATION_ID=... DISCORD_BOT_TOKEN=... DISCORD_GUILD_ID=... \
 *     npm run register-commands
 *
 * Passing DISCORD_GUILD_ID registers them to your server only, which applies
 * instantly — right for the soft launch. Leave it out for a global rollout,
 * which Discord takes up to an hour to propagate.
 */

const env = process.env;

const commands = [
  {
    name: 'register',
    description: 'Link your PSN account and join the leaderboard',
    options: [
      {
        name: 'psn-id',
        description: 'Your PSN online ID, exactly as it appears on your profile',
        type: 3,
        required: true,
      },
    ],
  },
  {
    name: 'verify',
    description: 'Confirm the PSN account you registered is really yours',
  },
  {
    name: 'unlink',
    description: 'Mods only. Free a member’s PSN link so it can be claimed again',
    // MANAGE_GUILD. Discord hides the command entirely from anyone without it,
    // so nobody has to discover it exists and then be told no.
    default_member_permissions: '32',
    options: [
      { name: 'member', description: 'The Discord member to unlink', type: 6, required: true },
    ],
  },
  {
    name: 'addmember',
    description: 'Mods only. Put someone on the board yourself, skipping verification',
    // MANAGE_GUILD, same as /unlink. This bypasses the PSN ownership check, so
    // it is the one command where a mod is vouching with their own judgement
    // instead of the member proving anything. Recorded as 'grandfathered'.
    default_member_permissions: '32',
    options: [
      { name: 'member', description: 'The Discord member to add', type: 6, required: true },
      {
        name: 'psn-id',
        description: 'Their PSN online ID, spelled exactly as on their profile',
        type: 3,
        required: true,
      },
    ],
  },
  {
    name: 'contested',
    description: 'What we are all still stuck on, and paying the most for right now',
  },
  {
    // How long a game takes, which decides its time boost. Same people as /flag.
    name: 'time',
    description: 'Mods only. See or set how long a game takes, which decides its time boost',
    default_member_permissions: '8192',
    options: [
      {
        name: 'game', description: 'The game', type: 3, required: true, autocomplete: true,
      },
      {
        name: 'version',
        description: 'Which edition. Needed when a game has more than one',
        type: 3, required: false, autocomplete: true,
      },
      {
        name: 'hours',
        description: 'Hours to finish the main game. 20 or more gets a boost',
        type: 10, required: false, min_value: 1, max_value: 5000,
      },
      {
        name: 'idle',
        description: 'True if it plays itself, so it gets no boost. False takes that off',
        type: 5, required: false,
      },
      {
        name: 'reset',
        description: 'True goes back to the time measured from our own members',
        type: 5, required: false,
      },
    ],
  },
  {
    name: 'flag',
    description: 'Mods only. Mark a game, edition or trophy as no longer earnable, or rename one',
    // MANAGE_MESSAGES (8192), NOT Manage Server like /unlink and /addmember.
    // Those two rewrite who somebody is on the board; this moderates content,
    // which is the same authority as deleting a message. Leon was made a mod
    // and still could not run it, because a normal Mod role does not carry
    // Manage Server and has no reason to.
    default_member_permissions: '8192',
    options: [
      {
        name: 'game',
        description: 'The game to flag',
        type: 3,
        required: true,
        autocomplete: true,
      },
      {
        /**
         * PSN gives every edition its own trophy list, so GTA V on PS3, PS4 and
         * PS5 are three different games that happen to share a name. Leaving
         * this empty flags all of them, which is what a server shutdown usually
         * means and is what /flag has always done. Picking one is how a mod says
         * "only the PS3 list is broken", which they could not say before.
         */
        name: 'version',
        description: 'Which edition. Leave empty to flag every version of the title',
        type: 3,
        required: false,
        autocomplete: true,
      },
      {
        /**
         * Requires a version on any title with more than one edition. Trophy ids
         * are only unique inside one np_comm_id, so guessing which edition a
         * trophy belongs to would silently flag the wrong game's trophy.
         */
        name: 'trophy',
        description: 'One trophy rather than the whole game. Hits every edition unless you pick a version',
        type: 3,
        required: false,
        autocomplete: true,
      },
      {
        name: 'note',
        description: 'What is unobtainable and why. Leave empty to clear the flag',
        type: 3,
        required: false,
      },
      {
        /**
         * OWNER ONLY, enforced in the handler rather than here. Discord's
         * `default_member_permissions` is per COMMAND, not per option, so the
         * only way to gate one option harder than the rest is to check it when
         * it runs. A mod who tries gets told why.
         *
         * It rides on /flag because Martin asked for it there and it is the
         * same shape of job: a human correcting what the scan believes about a
         * game. `reset` puts Sony's name back.
         */
        name: 'namechange',
        description: 'Owner only. Rename the game on the board. Say "reset" to put PSN\'s name back',
        type: 3,
        required: false,
      },
      {
        /*
         * SWITCHING A GAME'S POINTS OFF.
         *
         * The escape hatch for the one thing rarity cannot measure: a trivial
         * game whose unbought DLC reads as ultra-rare, so PSN prices "nobody
         * bought the pack" as if it were "nobody could do it". Stroke The Cat
         * paid 1,151 points for 74 trophies anybody could earn in an evening.
         * See migration 044.
         *
         * A boolean rather than a note, because unlike every other field here
         * there is nothing to say about it. Either the game is junk or it is
         * not, and False puts it straight back.
         */
        name: 'shovelware',
        description: 'Switch this game\'s points off entirely. False turns them back on',
        type: 5,
        required: false,
      },
      {
        // A separate field rather than asking mods to write the date into the
        // note. Prose cannot be counted down from, and the countdown is the
        // entire reason this exists: "dead" is a warning, "12 days left" is a
        // plan for the weekend.
        name: 'closes',
        description: 'Date the trophies die, YYYY-MM-DD. Sets the countdown instead of the dead flag',
        type: 3,
        required: false,
      },
    ],
  },
  {
    name: 'supporter',
    description: 'Mods only. Give somebody the supporter star, or set how many months they have given',
    // Same authority as /flag: MANAGE_MESSAGES. This decorates a name, it does
    // not rewrite who somebody is on the board, so it does not need the heavier
    // Manage Server that /unlink and /addmember carry.
    default_member_permissions: '8192',
    options: [
      {
        name: 'member',
        description: 'Who chipped in',
        type: 6,
        required: true,
      },
      {
        // The TOTAL, not an increment. A mod setting the same number twice must
        // not double it — running a command again after a timeout is the most
        // ordinary thing in the world and it should be harmless.
        name: 'months',
        description: 'Total months they have supported. 0 removes the star',
        type: 4,
        required: true,
        min_value: 0,
        max_value: 600,
      },
    ],
  },
  {
    name: 'twitch',
    description: 'Tell the bot your Twitch channel so the overlay reacts while you are live',
    options: [
      {
        /**
         * NOT REQUIRED, because running it bare is how you turn it off. A
         * separate /twitch remove would be a second command to learn for the
         * one thing people do least often.
         */
        name: 'channel',
        description: 'Your channel name or link. Leave empty to stop watching.',
        type: 3,
        required: false,
      },
      /**
       * THE THREE BELOW ARE MOD ONLY, and the gate is checked in the handler
       * rather than declared here. `default_member_permissions` is per COMMAND,
       * not per option, and putting it on /twitch would hide the whole thing
       * from the members whose command it mostly is.
       *
       * They exist because nine members turned out to have a channel and no
       * numeric id: /twitch only started resolving the id when the panel needed
       * one, so everybody who linked before that had a working fast poll and a
       * panel reading "Channel not linked", having done nothing wrong.
       */
      {
        name: 'member',
        description: 'Mods: set or clear this person\'s channel instead of your own',
        type: 6,
        required: false,
      },
      {
        name: 'sync',
        description: 'Mods: re-check every linked channel against Twitch and fix what has drifted',
        type: 5,
        required: false,
      },
      {
        name: 'list',
        description: 'Mods: show who is linked, and whose panel is broken',
        type: 5,
        required: false,
      },
    ],
  },
  {
    /**
     * The one list on this board that a person types. Everything else is
     * scanned; what somebody INTENDS to play next is not a fact about the past
     * and no API can be asked for it.
     *
     * No permission gate: it is their own list, on their own page and their own
     * panel, the same as /twitch and /setgame.
     */
    name: 'wishlist',
    description: 'The games you mean to play next. Shows on your hunter page and your Twitch panel',
    options: [
      {
        /**
         * The value is an np_comm_id rather than a title, because a wishlist
         * entry is ONE trophy list and "God of War" does not say which of
         * three. The picker searches the whole catalogue, not just your
         * library - a game you do not own yet is the most natural thing to put
         * on a list of what you will play next.
         */
        name: 'add',
        description: 'A game to add to your list',
        type: 3,
        required: false,
        autocomplete: true,
      },
      {
        // Only what is actually on their list. Offering the catalogue here
        // would be offering an error message.
        name: 'remove',
        description: 'A game to take off your list',
        type: 3,
        required: false,
        autocomplete: true,
      },
    ],
  },
  {
    /**
     * The fail-safe for PSN being slow to reorder a recently-played list.
     *
     * No `default_member_permissions`: it only ever changes your OWN bar, the
     * same as /twitch, so gating it would be gating somebody out of their own
     * overlay.
     */
    name: 'setgame',
    description: 'Tell your overlay what you are playing, when PSN has not caught up yet',
    options: [
      {
        /**
         * NOT REQUIRED, because running it bare is how you take the pin off -
         * the same shape as /twitch. A separate /unsetgame would be a second
         * command to learn for the thing people do least often.
         *
         * The autocomplete offers YOUR games and its value is an np_comm_id
         * rather than a title, because a pin is about one trophy list and
         * "God of War" does not say which of three.
         */
        name: 'game',
        description: 'Which game the bar should show. Leave empty to go back to automatic',
        type: 3,
        required: false,
        autocomplete: true,
      },
    ],
  },
  {
    /**
     * Personal goals, asked for by PrimalxFear. Everybody can see everybody's
     * on the hunter page, but nobody sets one for somebody else, so there is no
     * member option and no permission gate.
     *
     * Flat options rather than subcommands, the same shape as /wishlist:
     * `for` + `target` sets one, `remove` takes one off, bare lists them.
     */
    name: 'goal',
    description: 'Set a goal (points, completion, platinums...) that shows on your hunter page',
    options: [
      {
        name: 'for',
        description: 'What the goal is for',
        type: 3,
        required: false,
        choices: [
          { name: 'Points', value: 'points' },
          { name: 'Completion %', value: 'completion' },
          { name: 'Platinums', value: 'platinum' },
          { name: 'Completed games (100%)', value: 'completed' },
          { name: 'Trophies earned', value: 'trophies' },
        ],
      },
      {
        // NUMBER, not integer, because completion goals are 80.5 as often as 80.
        name: 'target',
        description: 'The number to reach, e.g. 200000 points or 80 for 80% completion',
        type: 10,
        required: false,
        min_value: 0,
      },
      {
        // Text, because Discord has no date picker. UK order: 31/12/2026.
        name: 'by',
        description: 'Optional deadline, like 31/12/2026',
        type: 3,
        required: false,
        max_length: 10,
      },
      {
        // Only their own goals. The value is the goal's id.
        name: 'remove',
        description: 'A goal to take off',
        type: 3,
        required: false,
        autocomplete: true,
      },
    ],
  },
  {
    /**
     * Chat votes on what the streamer plays next, on the Twitch panel.
     *
     * Flat options like /wishlist and /goal: `start` opens one, `end` closes
     * it, `add` and `remove` manage the backlog, bare shows where things are.
     * No permission gate: it is their own channel.
     */
    name: 'vote',
    description: 'Let your Twitch chat vote on what you play next, on your panel',
    options: [
      {
        name: 'start',
        description: 'Open a vote. Where do the games come from?',
        type: 3,
        required: false,
        choices: [
          { name: 'My list (your /wishlist games)', value: 'list' },
          { name: 'Backlog (games you added with /vote add)', value: 'backlog' },
          { name: 'Random 5 unfinished games', value: 'random' },
        ],
      },
      {
        // No timer, on purpose: the streamer closes it when they are ready.
        name: 'end',
        description: 'Close the vote and post the result',
        type: 5,
        required: false,
      },
      {
        name: 'add',
        description: 'Add one of your games to your vote backlog',
        type: 3,
        required: false,
        autocomplete: true,
      },
      {
        name: 'remove',
        description: 'Take a game out of your vote backlog',
        type: 3,
        required: false,
        autocomplete: true,
      },
    ],
  },
  {
    name: 'overlay',
    description: 'Your stream overlay: two browser sources for OBS',
    options: [
      {
        /**
         * TWO OPTIONS, BOTH WITH SENSIBLE DEFAULTS, because the person running
         * this is about to be in OBS rather than in Discord. Anything they can
         * change later by editing the URL does not need to be a question now.
         */
        name: 'position',
        description: 'Which edge the bar sits on (default: bottom)',
        type: 3,
        required: false,
        choices: [
          { name: 'Bottom of the screen', value: 'bottom' },
          { name: 'Top of the screen', value: 'top' },
        ],
      },
      {
        name: 'board',
        description: 'Show your points, multiplier and position (default: show)',
        type: 3,
        required: false,
        choices: [
          { name: 'Show them', value: 'show' },
          { name: 'Hide them, just PSN stats', value: 'hide' },
        ],
      },
    ],
  },
  {
    name: 'rivals',
    description: 'Your private watchlist: up to five hunters you are actually racing',
    options: [
      {
        // ONE COMMAND, NOT FOUR. `/rivals` on its own shows the board; adding
        // an option does the thing AND shows the board. Subcommands would make
        // somebody learn `/rivals show` before they could see anything, to
        // separate operations that always end in the same place.
        name: 'add',
        description: 'A hunter to start watching',
        type: 3,
        required: false,
        autocomplete: true,
      },
      {
        name: 'remove',
        description: 'A hunter to stop watching',
        type: 3,
        required: false,
        autocomplete: true,
      },
    ],
  },
  {
    name: 'faq',
    description: 'How the board works: points, roles, joining, all of it',
  },
  {
    name: 'update',
    description: 'Rescan your trophies and update your card',
  },
  {
    name: 'rank',
    description: 'Your position on the board, and who you are chasing',
    options: [
      { name: 'member', description: 'Look up someone else instead', type: 6, required: false },
    ],
  },
  {
    name: 'leaderboard',
    description: 'See who is just above and below you on the board',
  },
  {
    name: 'game',
    description: 'What a game is worth to you, and who here has played it',
    options: [
      {
        name: 'title',
        description: 'Game title',
        type: 3,
        required: true,
        autocomplete: true,
      },
    ],
  },
  {
    name: 'backlog',
    description: 'Your unfinished games, ranked by what finishing them is worth',
    options: [
      {
        name: 'sort',
        description: 'How to order them',
        type: 3,
        required: false,
        choices: [
          { name: 'Biggest prize', value: 'value' },
          { name: 'Nearly done', value: 'nearly' },
          { name: 'Best value', value: 'quick' },
          { name: 'Rarest first', value: 'rare' },
          // batzclaw: the cheapest games that are still worth something, for
          // an evening spent clearing the shelf rather than starting a monster.
          { name: 'Smallest jobs', value: 'small' },
        ],
      },
    ],
  },
];

const url = env.DISCORD_GUILD_ID
  ? `https://discord.com/api/v10/applications/${env.DISCORD_APPLICATION_ID}/guilds/${env.DISCORD_GUILD_ID}/commands`
  : `https://discord.com/api/v10/applications/${env.DISCORD_APPLICATION_ID}/commands`;

const res = await fetch(url, {
  method: 'PUT',
  headers: {
    Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(commands),
});

if (!res.ok) {
  console.error(`Failed (${res.status}):`, await res.text());
  process.exit(1);
}

console.log(
  `Registered ${commands.length} commands ` +
    (env.DISCORD_GUILD_ID ? `to guild ${env.DISCORD_GUILD_ID} (instant).` : 'globally (up to 1h).'),
);

// Guild and global command sets are separate lists, and Discord shows BOTH —
// so a command registered globally once, then later registered to the guild,
// appears twice in the picker forever. Nobody can tell which is which, and at
// a hundred members that is a hundred people asking. Clearing the global list
// whenever we register to a guild keeps exactly one of each.
const api = (path, init = {}) =>
  fetch(`https://discord.com/api/v10/${path}`, {
    ...init,
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });

const clear = async (label, path) => {
  const res = await api(path, { method: 'PUT', body: '[]' });
  console.log(res.ok ? `Cleared ${label}.` : `Could not clear ${label} (${res.status}).`);
};

if (env.DISCORD_GUILD_ID) {
  // Registered to one guild, so the global list is the stale one.
  await clear('the global command list', `applications/${env.DISCORD_APPLICATION_ID}/commands`);
} else {
  // Registered globally, so any GUILD list left over from an earlier setup is
  // the stale one — and Discord shows the union, which is why everything
  // appears twice. The bot can enumerate its own servers, so this needs no
  // configuration: whatever it's in, it tidies.
  const res = await api('users/@me/guilds');
  if (!res.ok) {
    console.log(`Could not list the bot's servers (${res.status}) — skipping guild cleanup.`);
  } else {
    const guilds = await res.json();
    console.log(`Bot is in ${guilds.length} server(s); clearing any leftover guild commands.`);
    for (const g of guilds) {
      await clear(
        `guild commands in ${g.name}`,
        `applications/${env.DISCORD_APPLICATION_ID}/guilds/${g.id}/commands`,
      );
    }
  }
}

// ---------------------------------------------------------------- audit ----
//
// Duplicated commands in the picker are miserable to diagnose blind, because
// Discord shows the union of several lists and labels none of them. So print
// what actually exists afterwards, and say plainly what it means.

const listCommands = async (label, path) => {
  const res = await api(path);
  if (!res.ok) {
    console.log(`${label}: could not read (${res.status})`);
    return [];
  }
  const list = await res.json();
  console.log(
    `${label}: ${list.length}` +
      (list.length ? ` — ${list.map((c) => `/${c.name}`).join(' ')}` : ' (empty)'),
  );
  return list;
};

console.log('\n── what Discord actually has now ──');
const globals = await listCommands('Global', `applications/${env.DISCORD_APPLICATION_ID}/commands`);

let guildTotal = 0;
const gres = await api('users/@me/guilds');
if (gres.ok) {
  for (const g of await gres.json()) {
    const list = await listCommands(
      `Guild ${g.name}`,
      `applications/${env.DISCORD_APPLICATION_ID}/guilds/${g.id}/commands`,
    );
    guildTotal += list.length;
  }
}

if (globals.length && guildTotal) {
  console.log('\n⚠ Commands exist in BOTH the global and a guild list — that is the duplication.');
} else {
  console.log('\nOne list only — nothing here can produce a duplicate.');
  console.log(
    'If the picker still shows two of each after a Discord restart, check the developer\n' +
      'portal under Installation → Installation Contexts. With "User Install" enabled\n' +
      'alongside "Guild Install", commands appear once for the server and again for you\n' +
      'personally, and no amount of re-registering will change it.',
  );
}
