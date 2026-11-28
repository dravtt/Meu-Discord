const { execFile } = require('node:child_process');

/**
 * Games the desktop app recognizes by their process name, so "Jogando …" shows up on its own.
 * `steamId` / `catalogId` give the cover art; a game without either shows its name only.
 */
const KNOWN = [
  { exe: ['valorant-win64-shipping.exe'], name: 'VALORANT', catalogId: 'valorant' },
  { exe: ['fortniteclient-win64-shipping.exe'], name: 'Fortnite', catalogId: 'fortnite' },
  { exe: ['cs2.exe'], name: 'Counter-Strike 2', steamId: 730 },
  { exe: ['league of legends.exe'], name: 'League of Legends' },
  { exe: ['robloxplayerbeta.exe'], name: 'Roblox' },
  { exe: ['minecraft.windows.exe'], name: 'Minecraft' },
  { exe: ['gta5.exe', 'gta5_enhanced.exe'], name: 'Grand Theft Auto V', steamId: 271590 },
  { exe: ['rocketleague.exe'], name: 'Rocket League', steamId: 252950 },
  { exe: ['r5apex.exe', 'r5apex_dx12.exe'], name: 'Apex Legends', steamId: 1172470 },
  { exe: ['dota2.exe'], name: 'Dota 2', steamId: 570 },
  { exe: ['rainbowsix.exe', 'rainbowsix_vulkan.exe'], name: 'Rainbow Six Siege', steamId: 359550 },
  { exe: ['tslgame.exe'], name: 'PUBG: BATTLEGROUNDS', steamId: 578080 },
  { exe: ['overwatch.exe'], name: 'Overwatch 2', steamId: 2357570 },
  { exe: ['cod.exe'], name: 'Call of Duty', steamId: 1938090 },
  { exe: ['fc25.exe'], name: 'EA SPORTS FC 25', steamId: 2669320 },
  { exe: ['among us.exe'], name: 'Among Us', steamId: 945360 },
  { exe: ['fallguys_client_game.exe'], name: 'Fall Guys', steamId: 1097150 },
  { exe: ['deadbydaylight-win64-shipping.exe'], name: 'Dead by Daylight', steamId: 381210 },
  { exe: ['marvel-win64-shipping.exe'], name: 'Marvel Rivals', steamId: 2767030 },
  { exe: ['rustclient.exe'], name: 'Rust', steamId: 252490 },
  { exe: ['terraria.exe'], name: 'Terraria', steamId: 105600 },
  { exe: ['stardew valley.exe'], name: 'Stardew Valley', steamId: 413150 },
  { exe: ['eldenring.exe'], name: 'ELDEN RING', steamId: 1245620 },
  { exe: ['palworld-win64-shipping.exe'], name: 'Palworld', steamId: 1623730 },
  { exe: ['brawlhalla.exe'], name: 'Brawlhalla', steamId: 291550 },
  { exe: ['dayz_x64.exe', 'dayz_be.exe'], name: 'DayZ', steamId: 221100 },
];

const byExe = new Map(KNOWN.flatMap((g) => g.exe.map((e) => [e, g])));

const fs = require('node:fs');
const path = require('node:path');

/** Programs that live in game folders but are not the game itself. */
const NOT_A_GAME = /wallpaper(32|64|_engine)|soundpad|obs(64)?\.exe|launcher|crash|anticheat|easyanticheat|battleye|beservice|redist|setup|unins|helper|updater|overlay|reporter|dxsetup|vcredist|cefprocess|webview|bootstrap|prereq/i;
const SKIP_DIRS = new Set(['wallpaper_engine', 'steamworks shared', 'steamvr', 'steam controller configs', 'launcher', 'directxredist', 'epic online services', 'riot client']);

/** Steam libraries: "installdir" -> { steamId, name }, read from appmanifest_*.acf and cached for 10 min. */
const libraries = new Map();
function steamApps(root) {
  const cached = libraries.get(root);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.apps;
  const apps = new Map();
  try {
    for (const f of fs.readdirSync(path.join(root, 'steamapps'))) {
      if (!/^appmanifest_\d+\.acf$/i.test(f)) continue;
      const text = fs.readFileSync(path.join(root, 'steamapps', f), 'utf8');
      const appid = /"appid"\s+"(\d+)"/i.exec(text)?.[1];
      const name = /"name"\s+"([^"]+)"/i.exec(text)?.[1];
      const dir = /"installdir"\s+"([^"]+)"/i.exec(text)?.[1];
      if (appid && name && dir) apps.set(dir.toLowerCase(), { steamId: Number(appid), name });
    }
  } catch { /* library not readable */ }
  libraries.set(root, { at: Date.now(), apps });
  return apps;
}

/**
 * Any game installed through Steam, Epic or Riot, recognized by the folder its program runs from.
 * Steam games also get their real name and Steam id (for the cover) from Steam's own files.
 */
function gameFromPath(full) {
  const p = full.replace(/\//g, '\\');
  const exe = p.split('\\').pop();
  if (NOT_A_GAME.test(exe)) return null;
  let m = /^(.*?)\\steamapps\\common\\([^\\]+)\\/i.exec(p);
  if (m) {
    if (SKIP_DIRS.has(m[2].toLowerCase())) return null;
    const app = steamApps(full.slice(0, m[1].length)).get(m[2].toLowerCase());
    return app ? { name: app.name, steamId: app.steamId } : { name: m[2] };
  }
  m = /\\(epic games|riot games)\\([^\\]+)\\/i.exec(p);
  if (m && !SKIP_DIRS.has(m[2].toLowerCase())) return { name: m[2] };
  return null;
}

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 15_000 }, (err, out) => resolve(err ? '' : out));
  });
}

/**
 * Running programs: pid, file name (lowercased) and, on Windows, the full path when readable.
 * `fg` is the pid of the program whose window is in front right now (null when unknown).
 */
async function processes() {
  if (process.platform !== 'win32') {
    const out = await run('ps', ['-A', '-o', 'pid=,comm=']);
    const list = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
      const m = /^(\d+)\s+(.*)$/.exec(l);
      return m ? { pid: Number(m[1]), name: m[2].split('/').pop().toLowerCase(), path: m[2] } : null;
    }).filter(Boolean);
    return { list, fg: null };
  }
  const script = [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
    "Add-Type -Namespace W -Name U -MemberDefinition '[DllImport(\"user32.dll\")] public static extern System.IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p);'",
    '$fg=[uint32]0; $h=[W.U]::GetForegroundWindow(); [void][W.U]::GetWindowThreadProcessId($h,[ref]$fg)',
    '"FG|" + $fg',
    'Get-Process | ForEach-Object { "P|" + $_.Id + "|" + $_.ProcessName + ".exe|" + $_.Path }',
  ].join('; ');
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
  let fg = null;
  const list = [];
  for (const l of out.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
    const parts = l.split('|');
    if (parts[0] === 'FG') { fg = Number(parts[1]) || null; continue; }
    if (parts[0] === 'P') list.push({ pid: Number(parts[1]), name: (parts[2] ?? '').toLowerCase(), path: parts[3] || '' });
  }
  return { list, fg };
}

const pack = (g) => ({ name: g.name, ...(g.steamId ? { steamId: g.steamId } : {}), ...(g.catalogId ? { catalogId: g.catalogId } : {}) });

const GRACE_MS = 10 * 60_000;
const last = { game: null, at: 0 };

/**
 * Chooses the game to show. Only a game whose window is in FRONT counts as "playing" (so something
 * running in the background, like a wallpaper app, does not). If you alt-tab away, the game stays for
 * 10 minutes while it is still running. With no way to know the front window, any running game counts.
 */
function pickGame(list, fg, now = Date.now(), memory = last) {
  const games = [];
  for (const p of list) {
    const g = byExe.get(p.name) ?? (p.path ? gameFromPath(p.path) : null);
    if (g) games.push({ pid: p.pid, game: pack(g) });
  }
  if (fg === null) return games[0]?.game ?? null;
  const front = games.find((x) => x.pid === fg);
  if (front) { memory.game = front.game; memory.at = now; return front.game; }
  if (memory.game && now - memory.at < GRACE_MS && games.some((x) => x.game.name === memory.game.name)) return memory.game;
  memory.game = null;
  return null;
}

/** The game being played right now, or null. */
async function runningGame() {
  const { list, fg } = await processes();
  return pickGame(list, fg);
}

module.exports = { runningGame, gameFromPath, pickGame };
