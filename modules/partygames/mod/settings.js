// Player-tunable timings. PartyGames registers one slider per row; the games read S.<key> while running.

export const SLIDERS = [
    // key, title, min, max, default, tooltip, decimals
    ['cameraSpeed', 'Camera Speed (%)', 50, 200, 100, 'How fast the camera turns in the minigames and Murder Mystery.'],
    ['parkourTurn', 'Parkour Turn Speed', 180, 1050, 720, 'Degrees per second while doing parkour. Too low and it falls off.'],
    ['labDelay', 'Lab Escape Tool Delay (ms)', 0, 600, 0, 'Pause before switching tool.'],
    ['meleeDelay', 'Melee Click Delay (ms)', 50, 300, 135, 'Avalanche and High Ground: time between hits.'],
    ['meleeReach', 'Melee Reach', 2.5, 4, 3.3, 'Avalanche, High Ground and Animal Slaughter.', 2],
    ['animalDelay', 'Animal Re-hit Delay (ms)', 100, 600, 380, 'Animal Slaughter: wait before hitting the same animal again.'],
    ['joustDelay', 'Pig Jousting Click Delay (ms)', 50, 300, 75, 'Time between hits.'],
    ['frozenDelay', 'Frozen Floor Throw Delay (ms)', 50, 400, 88, 'Time between snowballs.'],
    ['rpgDelay', 'RPG-16 Fire Delay (ms)', 200, 1500, 420, 'Time between rockets.'],
    ['rpgAim', 'RPG-16 Aim Tolerance', 3, 30, 14, 'Fires when within this many degrees.'],
    ['rangeCharge', 'Shooting Range Bow Charge', 5, 30, 26, 'Ticks to draw before releasing.'],
    ['cartCharge', 'Minecart Bow Charge', 15, 35, 22, 'Ticks to draw before releasing.'],
    ['pigReel', 'Pig Fishing Reel Delay', 4, 40, 18, 'Ticks between hooking a pig and reeling in.'],
    ['fireOffset', 'Fire Leapers Jump Offset (ms)', -150, 150, 0, 'Positive jumps earlier, negative later.'],
    ['ringSlack', 'Chicken Rings Height Slack', 0.5, 4, 2, 'Blocks off the ring height before it climbs or drops. Higher bobs less.', 1],
    ['sheepTurn', 'Super Sheep Turn Rate', 3, 20, 9.2, 'Most degrees it steers per tick.', 1],
    ['blast', 'Bombardment Blast Radius', 2.5, 6, 3.8, 'How far to stay from a landing bomb.', 1],
    ['paintDelay', 'Cannon Painting Click Delay (ms)', 0, 400, 50, 'Time between shots.'],
    ['workshopDelay', 'Workshop Click Delay (ticks)', 0, 10, 2, 'Time between menu clicks.'],
];

export const S = {};
SLIDERS.forEach((row) => (S[row[0]] = row[4]));
