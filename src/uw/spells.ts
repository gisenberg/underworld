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
  spell("Cause Fear", 2, "Quas Corp", "target", "fear"),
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
  spell("Poison", 4, "Nox Mani", "target", "poison"),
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
  spell("Paralyze", 6, "An Ex Por", "target", "paralyze"),
  spell("Telekinesis", 6, "Ort Por Ylem", "duration", "telekinesis"),
  spell("Ally", 7, "In Mani Rel", "target", "ally"),
  spell("Confusion", 7, "Vas An Wis", "area", "confusion"),
  spell("Fly", 7, "Vas Hur Por", "duration", "fly"),
  spell("Invisibility", 7, "Vas Sanct Lor", "duration", "invisibility"),
  spell("Reveal", 7, "Ort An Quas", "instant", "reveal"),
  spell("Flame Wind", 8, "Flam Hur", "area", "flame-wind"),
  spell("Freeze Time", 8, "An Tym", "duration", "freeze-time"),
  spell("Iron Flesh", 8, "In Vas Sanct", "duration", "iron-flesh"),
  spell("Roaming Sight", 8, "Ort Por Wis", "duration", "roaming-sight"),
  spell("Tremor", 8, "Vas Por Ylem", "area", "tremor"),
];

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
  const failureThreshold = Math.max(definition.circle * 3 - castingSkill, 1);
  if (roll < failureThreshold) return roll <= 3 ? "backfire" : "failure";
  return "success";
}
