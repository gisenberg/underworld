const SOURCE_RNG_MULTIPLIER = 0x015a4e35;
const SOURCE_RNG_OUTPUT_RANGE = 0x8000;

export class SourceRng {
  private state = 1;

  constructor(seed = 1) {
    this.seed(seed);
  }

  seed(seed: number): void {
    this.state = Math.trunc(seed) & 0xffff;
  }

  restoreState(state: number): void {
    this.state = Math.trunc(state) >>> 0;
  }

  snapshot(): number {
    return this.state;
  }

  nextInteger(): number {
    this.state = (Math.imul(this.state, SOURCE_RNG_MULTIPLIER) + 1) >>> 0;
    return (this.state >>> 16) & 0x7fff;
  }

  nextUnit(): number {
    return this.nextInteger() / SOURCE_RNG_OUTPUT_RANGE;
  }

  nextModulo(modulus: number): number {
    const divisor = Math.max(1, Math.trunc(modulus));
    return this.nextInteger() % divisor;
  }
}

export const sourceRng = new SourceRng(1);

export interface SourceRandomFunction {
  (): number;
  nextInteger?: () => number;
}

export const sourceRandom: SourceRandomFunction = Object.assign(
  (): number => sourceRng.nextUnit(),
  { nextInteger: (): number => sourceRng.nextInteger() },
);

export function sourceRandomInteger(random: SourceRandomFunction): number {
  return random.nextInteger?.() ?? Math.floor(random() * 0x8000);
}

export function sourceRandomModulo(random: SourceRandomFunction, modulus: number): number {
  const divisor = Math.max(1, Math.trunc(modulus));
  return random.nextInteger
    ? random.nextInteger() % divisor
    : Math.floor(random() * divisor);
}

export function sourceRandomMask(random: SourceRandomFunction, mask: number): number {
  return sourceRandomInteger(random) & Math.max(0, Math.trunc(mask));
}
