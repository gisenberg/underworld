import { SkillRollResult, skillRoll } from "./combat";
import type { ObjectProperties } from "./game-data";
import type { LevelObject } from "./formats";
import { sourceRandomModulo } from "./rng";

export type RepairResult = -2 | -1 | 0 | 1 | 2 | 3;

export interface RepairAttempt {
  result: RepairResult;
  quality: number;
  destroyed: boolean;
}

export function sourceObjectDurability(object: LevelObject, properties: ObjectProperties): number {
  if (object.itemId >= 0 && object.itemId < 0x10) {
    return properties.meleeWeapons[object.itemId]?.durability ?? -1;
  }
  if (object.itemId >= 0x20 && object.itemId < 0x40) {
    return properties.armour[object.itemId - 0x20]?.durability ?? -1;
  }
  return -1;
}

export function repairDifficultyIndex(durability: number, repairSkill: number): number {
  const score = durability - repairSkill + 15;
  if (score < 0) return 0;
  if (score <= 30) return 1 + Math.floor(score / 10);
  return 4;
}

export function repairDurationSeconds(
  durability: number,
  repairSkill: number,
  quality: number,
): number {
  const sourceMinutes = Math.min(15, durability * 3 - repairSkill - Math.trunc(quality / 2));
  return Math.abs(sourceMinutes * 60);
}

export function repairObjectSkillCheck(
  repairSkill: number,
  quality: number,
  durability: number,
  random: () => number = Math.random,
): RepairAttempt {
  if (durability < 0) return { result: 0, quality, destroyed: false };
  const roll = skillRoll(repairSkill, durability, random);
  switch (roll) {
    case SkillRollResult.CriticalFailure: {
      if (sourceRandomModulo(random, 63) <= quality + repairSkill) {
        return { result: -2, quality: 0, destroyed: true };
      }
      const damagedQuality = Math.max(0, quality - (4 + sourceRandomModulo(random, 7)));
      return damagedQuality === 0
        ? { result: -2, quality: 0, destroyed: true }
        : { result: -1, quality: damagedQuality, destroyed: false };
    }
    case SkillRollResult.Failure:
      return { result: 1, quality, destroyed: false };
    case SkillRollResult.Success: {
      const repairedQuality = Math.min(0x3f, quality + 3 + Math.floor(repairSkill / 5));
      return {
        result: repairedQuality === 0x3f ? 3 : 2,
        quality: repairedQuality,
        destroyed: false,
      };
    }
    case SkillRollResult.CriticalSuccess:
      return { result: 3, quality: 0x3f, destroyed: false };
  }
}
