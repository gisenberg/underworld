export type SpellTarget = "instant" | "duration" | "target" | "area";

export interface SpellDefinition {
  name: string;
  words: string;
  runes: readonly number[];
  circle: number;
  target: SpellTarget;
  effect: string;
}

const RUNE: Readonly<Record<string, number>> = {
  An: 0, Bet: 1, Corp: 2, Des: 3, Ex: 4, Flam: 5, Grav: 6, Hur: 7,
  In: 8, Jux: 9, Kal: 10, Lor: 11, Mani: 12, Nox: 13, Ort: 14, Por: 15,
  Quas: 16, Rel: 17, Sanct: 18, Tym: 19, Uus: 20, Vas: 21, Wis: 22, Ylem: 23,
};

function spell(name: string, circle: number, words: string, target: SpellTarget, effect: string): SpellDefinition {
  return { name, circle, words, target, effect, runes: words.split(" ").map((word) => RUNE[word]!) };
}

export const UW1_SPELLS: readonly SpellDefinition[] = [
  spell("Create Food", 1, "In Mani Ylem", "instant", "create-food"),
  spell("Light", 1, "In Lor", "duration", "light"),
  spell("Magic Arrow", 1, "Ort Jux", "target", "magic-arrow"),
  spell("Resist Blows", 1, "Bet In Sanct", "duration", "resist-blows"),
  spell("Stealth", 1, "Sanct Hur", "duration", "stealth"),
  spell("Cause Fear", 2, "Quas Corp", "area", "fear"),
  spell("Detect Monster", 2, "Wis Mani", "instant", "detect-monster"),
  spell("Lesser Heal", 2, "In Bet Mani", "instant", "lesser-heal"),
  spell("Rune of Warding", 2, "In Jux", "instant", "ward"),
  spell("Slow Fall", 2, "Rel Des Por", "duration", "slow-fall"),
  spell("Conceal", 3, "Bet Sanct Lor", "duration", "conceal"),
  spell("Lightning", 3, "Ort Grav", "target", "lightning"),
  spell("Night Vision", 3, "Quas Lor", "duration", "night-vision"),
  spell("Speed", 3, "Rel Tym Por", "duration", "speed"),
  spell("Strengthen Door", 3, "Sanct Jux", "target", "strengthen-door"),
  spell("Heal", 4, "In Mani", "instant", "heal"),
  spell("Levitate", 4, "Hur Por", "duration", "levitate"),
  spell("Poison", 4, "Nox Mani", "area", "poison"),
  spell("Remove Trap", 4, "An Jux", "target", "remove-trap"),
  spell("Resist Fire", 4, "Sanct Flam", "duration", "resist-fire"),
  spell("Cure Poison", 5, "An Nox", "instant", "cure-poison"),
  spell("Fireball", 5, "Por Flam", "target", "fireball"),
  spell("Missile Protection", 5, "Grav Sanct Por", "duration", "missile-protection"),
  spell("Name Enchantment", 5, "Ort Wis Ylem", "target", "name-enchantment"),
  spell("Open", 5, "Ex Ylem", "target", "open"),
  spell("Daylight", 6, "Vas In Lor", "duration", "daylight"),
  spell("Gate Travel", 6, "Vas Rel Por", "instant", "gate-travel"),
  spell("Greater Heal", 6, "Vas In Mani", "instant", "greater-heal"),
  spell("Paralyze", 6, "An Ex Por", "area", "paralyze"),
  spell("Telekinesis", 6, "Ort Por Ylem", "duration", "telekinesis"),
  spell("Ally", 7, "In Mani Rel", "area", "ally"),
  spell("Confusion", 7, "Vas An Wis", "area", "confusion"),
  spell("Fly", 7, "Vas Hur Por", "duration", "fly"),
  spell("Invisibility", 7, "Vas Sanct Lor", "duration", "invisibility"),
  spell("Reveal", 7, "Ort An Quas", "instant", "reveal"),
  spell("Flame Wind", 8, "Flam Hur", "area", "flame-wind"),
  spell("Armageddon", 8, "Vas Kal Corp", "instant", "armageddon"),
  spell("Freeze Time", 8, "An Tym", "duration", "freeze-time"),
  spell("Iron Flesh", 8, "In Vas Sanct", "duration", "iron-flesh"),
  spell("Roaming Sight", 8, "Ort Por Wis", "duration", "roaming-sight"),
  spell("Tremor", 8, "Vas Por Ylem", "area", "tremor"),
];

const UW1_SOURCE_MINOR_BY_RUNE_SEQUENCE = new Map<number, number>([
  [8568, 131], [1298, 2], [14648, 1], [8599, 1], [18680, 2], [20984, 1],
  [600, 1], [17519, 2], [8236, 2], [22936, 1], [16472, 1], [8504, 3],
  [18031, 0], [1611, 3], [16760, 133], [14552, 2], [18744, 2], [8792, 67],
  [24056, 68], [8600, 4], [7672, 3], [13720, 4], [18616, 70], [312, 3],
  [15544, 3], [76, 2], [15063, 4], [6735, 5], [4856, 5], [440, 6],
  [21772, 15], [21958, 66], [22063, 10], [143, 5], [21771, 134], [14839, 8],
  [21743, 5], [8593, 3], [10648, 4], [22091, 68], [21526, 3], [14352, 129],
  [8882, 69], [22007, 9], [14838, 7], [5368, 68], [632, 11], [21826, 12],
]);

function sourceRuneSequence(runes: readonly number[]): number {
  return ((runes[0] ?? 24) << 10) + ((runes[1] ?? 24) << 5) + (runes[2] ?? 24);
}

function sourceSpellStability(stabilityClass: number, random: () => number): number {
  const roll = (count: number, sides: number): number => {
    let total = 0;
    for (let die = 0; die < count; die += 1) total += 1 + sourceRandomModulo(random, sides);
    return total;
  };
  if (stabilityClass === 0x80) return roll(3, 20) + 24;
  if (stabilityClass === 0x40) return roll(2, 8) + 6;
  if (stabilityClass === 1) return 1;
  return stabilityClass === 0 ? roll(2, 3) : 0;
}

export function sourceSpellDurationFromMinor(
  minor: number,
  random: () => number = Math.random,
): number {
  const stability = sourceSpellStability(minor & 0xc0, random);
  return stability * SOURCE_PLAYER_STATUS_TICK_SECONDS;
}

export function sourceRunicSpellDuration(
  definition: SpellDefinition,
  random: () => number = Math.random,
): number {
  const minor = UW1_SOURCE_MINOR_BY_RUNE_SEQUENCE.get(sourceRuneSequence(definition.runes));
  if (minor === undefined) return 0;
  return sourceSpellDurationFromMinor(minor, random);
}

const SPELL_BY_RUNES = new Map(UW1_SPELLS.map((definition) => [definition.runes.join(","), definition]));

export function preparedSpell(runes: readonly number[]): SpellDefinition | undefined {
  return SPELL_BY_RUNES.get(runes.join(","));
}

export type SpellCastResult = "success" | "not-a-spell" | "level" | "mana" | "failure" | "backfire";

export function spellCastResult(
  definition: SpellDefinition | undefined,
  characterLevel: number,
  mana: number,
  castingSkill: number,
  roll: number,
): SpellCastResult {
  if (!definition) return "not-a-spell";
  if (Math.ceil(characterLevel / 2) < definition.circle) return "level";
  if (mana < definition.circle * 3) return "mana";
  const score = castingSkill + 5 - definition.circle * 2 +
    Math.max(0, Math.min(30, Math.floor(roll)));
  if (score <= 2) return "backfire";
  if (score <= 15) return "failure";
  return "success";
}

export function sourceBackfireCurseDice(definition: SpellDefinition): number {
  return Math.trunc(definition.circle / 2);
}
import { sourceRandomModulo } from "./rng";
import { SOURCE_PLAYER_STATUS_TICK_SECONDS } from "./player";
