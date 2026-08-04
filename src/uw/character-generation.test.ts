import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CharacterGenerator,
  parseCharacterQuestions,
  parseClassSkillRecords,
} from "./character-generation";

const data = (name: string): Uint8Array => new Uint8Array(readFileSync(`original/UW/DATA/${name}`));

describe("original character generation data", () => {
  it("decodes the eight general questions and choices", () => {
    const questions = parseCharacterQuestions(data("CHRGEN.DAT"));
    expect(questions.map((question) => question.questionString)).toEqual([1, 2, 3, 4, 0, 6, 7, 8]);
    expect(questions[0]!.choices).toEqual([9, 10]);
    expect(questions[2]!.choices).toEqual([23, 24, 25, 26, 27, 28, 29, 30]);
    expect(questions[5]!.choices).toEqual([13, 14]);
    expect(questions[7]!.choices).toEqual([15, 16]);
  });

  it("decodes five skill records for each class", () => {
    const records = parseClassSkillRecords(data("SKILLS.DAT"));
    expect(records).toHaveLength(8);
    expect(records[0]).toEqual([[0], [1], [0, 1], [2, 3, 4, 5, 6], [19, 10, 11, 15, 17, 18]]);
    expect(records[7]![4]).toEqual([10, 11, 13, 17, 18, 19, 12, 9, 8, 7]);
  });

  it("uses source class attributes, fixed skills, and choice pages", () => {
    const generator = new CharacterGenerator(data("CHRGEN.DAT"), data("SKILLS.DAT"), () => 0);
    generator.selectClass(1);
    expect(generator.character.strength).toBe(24);
    expect(generator.character.dexterity).toBe(16);
    expect(generator.character.intelligence).toBe(20);
    expect(generator.skillPages).toEqual([[7, 9]]);
    expect(generator.character.skills.filter((skill) => skill > 0)).toHaveLength(4);
    generator.rollSkill(7);
    expect(generator.character.skills[7]).toBeGreaterThan(0);
  });
});
