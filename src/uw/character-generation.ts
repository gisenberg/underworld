export interface CharacterQuestion {
  questionString: number;
  choices: number[];
}

export interface PlayerCharacter {
  name: string;
  gender: number;
  handedness: number;
  classIndex: number;
  appearance: number;
  difficulty: number;
  strength: number;
  dexterity: number;
  intelligence: number;
  skills: number[];
}

function randomInteger(random: () => number, exclusiveMaximum: number): number {
  return Math.min(exclusiveMaximum - 1, sourceRandomModulo(random, exclusiveMaximum));
}

export function parseCharacterQuestions(bytes: Uint8Array): CharacterQuestion[] {
  if (bytes.byteLength < 0x90) throw new Error("CHRGEN.DAT is truncated");
  let choiceOffset = 0x90;
  return Array.from({ length: 8 }, (_, stage): CharacterQuestion => {
    const questionString = bytes[stage * 18]!;
    const choiceCount = bytes[stage * 18 + 8]!;
    const choices: number[] = [];
    while (choiceOffset + 1 < bytes.byteLength) {
      const choice = bytes[choiceOffset]! | bytes[choiceOffset + 1]! << 8;
      choiceOffset += 2;
      if (choice === 0) break;
      choices.push(choice);
    }
    return { questionString, choices: choices.slice(0, choiceCount) };
  });
}

export function parseClassSkillRecords(bytes: Uint8Array): number[][][] {
  if (bytes.byteLength < 32) throw new Error("SKILLS.DAT is truncated");
  const records: number[][] = [];
  let offset = 32;
  while (offset < bytes.byteLength) {
    const count = bytes[offset++]!;
    if (offset + count > bytes.byteLength) throw new Error("SKILLS.DAT has a truncated class-skill record");
    records.push([...bytes.slice(offset, offset + count)]);
    offset += count;
  }
  if (records.length !== 40) throw new Error(`SKILLS.DAT has ${records.length} records instead of 40`);
  return Array.from({ length: 8 }, (_, classIndex) => records.slice(classIndex * 5, classIndex * 5 + 5));
}

export class CharacterGenerator {
  readonly questions: CharacterQuestion[];
  readonly skillPages: number[][] = [];
  readonly character: PlayerCharacter = {
    name: "",
    gender: 0,
    handedness: 0,
    classIndex: 0,
    appearance: 0,
    difficulty: 0,
    strength: 0,
    dexterity: 0,
    intelligence: 0,
    skills: new Array(20).fill(0),
  };
  private readonly classRecords: number[][][];

  constructor(
    characterData: Uint8Array,
    private readonly skillData: Uint8Array,
    private readonly random: () => number = Math.random,
  ) {
    this.questions = parseCharacterQuestions(characterData);
    this.classRecords = parseClassSkillRecords(skillData);
  }

  reset(): void {
    Object.assign(this.character, {
      name: "",
      gender: 0,
      handedness: 0,
      classIndex: 0,
      appearance: 0,
      difficulty: 0,
      strength: 0,
      dexterity: 0,
      intelligence: 0,
    });
    this.character.skills.fill(0);
    this.skillPages.length = 0;
  }

  selectClass(classIndex: number): void {
    if (!Number.isInteger(classIndex) || classIndex < 0 || classIndex >= 8) {
      throw new RangeError(`Character class ${classIndex} is outside 0 through 7`);
    }
    this.character.classIndex = classIndex;
    this.character.strength = this.skillData[classIndex * 4]!;
    this.character.dexterity = this.skillData[classIndex * 4 + 1]!;
    this.character.intelligence = this.skillData[classIndex * 4 + 2]!;
    this.character.skills.fill(0);
    let attributeBonus = this.skillData[classIndex * 4 + 3]!;
    while (attributeBonus > 0) {
      const bonus = Math.min(attributeBonus, 1 + randomInteger(this.random, 3));
      const attribute = randomInteger(this.random, 3);
      if (attribute === 0) this.character.strength += bonus;
      else if (attribute === 1) this.character.dexterity += bonus;
      else this.character.intelligence += bonus;
      attributeBonus -= bonus;
    }
    this.skillPages.length = 0;
    for (const record of this.classRecords[classIndex]!) {
      if (record.length === 1) this.rollSkill(record[0]!);
      else if (record.length > 1) this.skillPages.push([...record]);
    }
  }

  rollSkill(skillIndex: number): number {
    if (!Number.isInteger(skillIndex) || skillIndex < 0 || skillIndex >= 20) {
      throw new RangeError(`Character skill ${skillIndex} is outside 0 through 19`);
    }
    const existing = this.character.skills[skillIndex]!;
    const attribute = skillIndex < 7
      ? this.character.strength
      : skillIndex < 10
        ? this.character.intelligence
        : this.character.dexterity;
    let value = existing + (existing === 0 ? 3 : 1);
    value += Math.floor(attribute / (existing === 0 ? 9 : 13));
    value += randomInteger(this.random, 3);
    for (let roll = 0; roll < 3; roll += 1) {
      const score = attribute - 20 + randomInteger(this.random, 31);
      value += score <= 2 ? -1 : score <= 15 ? 0 : score <= 28 ? 1 : 2;
    }
    value = Math.max(0, Math.min(30, value));
    this.character.skills[skillIndex] = value;
    return value;
  }

  result(): PlayerCharacter {
    if (!this.character.name) throw new Error("A character name is required");
    return { ...this.character, skills: [...this.character.skills] };
  }
}
import { sourceRandomModulo } from "./rng";
