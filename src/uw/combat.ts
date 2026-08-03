export enum SkillRollResult {
  CriticalFailure = -1,
  Failure = 0,
  Success = 1,
  CriticalSuccess = 2,
}

export function flankingBonus(attackerHeading: number, defenderHeading: number): number {
  let difference = (defenderHeading & 7) - (attackerHeading & 7);
  if (difference < 0) difference += 8;
  return difference > 4 ? 8 - difference : difference;
}

export function skillRoll(
  skillValue: number,
  targetValue: number,
  random: () => number = Math.random,
): SkillRollResult {
  const score = skillValue - targetValue + Math.floor(random() * 30);
  if (score < 3) return SkillRollResult.CriticalFailure;
  if (score < 16) return SkillRollResult.Failure;
  if (score < 29) return SkillRollResult.Success;
  return SkillRollResult.CriticalSuccess;
}

export function damageRoll(baseDamage: number, random: () => number = Math.random): number {
  const base = Math.max(0, Math.floor(baseDamage));
  const sixSidedDice = Math.floor(base / 6);
  const remainder = base % 6;
  let damage = 0;
  for (let die = 0; die < sixSidedDice; die += 1) damage += 1 + Math.floor(random() * 6);
  if (remainder > 0) damage += 1 + Math.floor(random() * remainder);
  return damage;
}

export function chargeDamage(
  damage: number,
  chargePercent: number,
  minimumCharge: number,
  maximumCharge: number,
): number {
  const charge = Math.max(0, Math.min(100, chargePercent));
  const scale = minimumCharge + Math.floor((maximumCharge - minimumCharge) * charge / 100);
  return Math.max(2, Math.floor(damage * scale / 128));
}

export function criticalDamage(
  damage: number,
  result: SkillRollResult,
  random: () => number = Math.random,
): number {
  if (result !== SkillRollResult.CriticalSuccess) return damage;
  const multiplier = (48 + Math.floor(random() * 31)) >> 5;
  return damage * multiplier;
}
