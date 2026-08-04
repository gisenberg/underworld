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
  const score = skillValue - targetValue + sourceRandomModulo(random, 31);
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
  for (let die = 0; die < sixSidedDice; die += 1) damage += 1 + sourceRandomModulo(random, 6);
  if (remainder > 0) damage += 1 + sourceRandomModulo(random, remainder);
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
  return Math.max(0, Math.floor(damage * scale / 128));
}

export function criticalDamage(
  damage: number,
  result: SkillRollResult,
  random: () => number = Math.random,
): number {
  if (result !== SkillRollResult.CriticalSuccess) return damage;
  const multiplier = (48 + sourceRandomMask(random, 0x1f)) >> 5;
  return damage * multiplier;
}

export function sourcePlayerMeleeDamage(
  maximumDamage: number,
  chargePercent: number,
  minimumCharge: number,
  maximumCharge: number,
  flank: number,
  critical: boolean,
  random: () => number = Math.random,
): number {
  let damage = Math.max(2, Math.floor(maximumDamage));
  if (critical) damage *= (48 + sourceRandomMask(random, 0x1f)) >> 5;
  const rolledDamage = damageRoll(damage, random);
  const charge = Math.max(0, Math.min(100, Math.floor(chargePercent)));
  const chargeScale = minimumCharge + Math.floor((maximumCharge - minimumCharge) * charge / 100);
  return Math.max(0, Math.floor(rolledDamage * chargeScale / 128) + flank);
}

export function sourcePlayerMeleeMaximumDamage(
  strength: number,
  unarmedSkill: number,
  strikeDamage: number,
  enchantmentDamage: number,
  armed: boolean,
): number {
  return armed
    ? Math.floor(strength / 9) + strikeDamage + enchantmentDamage
    : Math.floor(unarmedSkill * 2 / 5) + Math.floor(strength / 6) + 4;
}

export function sourcePlayerMeleeAttackScore(
  attackSkill: number,
  weaponSkill: number,
  dexterity: number,
  flank: number,
  enchantmentAccuracy: number,
  easyDifficulty: boolean,
): number {
  return Math.floor(attackSkill / 2) + weaponSkill + Math.floor(dexterity / 7) + flank +
    enchantmentAccuracy + (easyDifficulty ? 7 : 0);
}

export function sourcePlayerMeleeStrikeVertical(
  attackerZ: number,
  attackerHeight: number,
  weaponRadius: number,
  screenRow: number,
): { bottom: number; top: number } {
  const row = Math.max(0, Math.min(3, Math.floor(screenRow)));
  const bottom = attackerZ + Math.floor(attackerHeight * row / 3);
  return {
    bottom,
    top: bottom + ((weaponRadius & 7) * 2 + 1) * 4,
  };
}

import { sourceRandomMask, sourceRandomModulo } from "./rng";
