import * as THREE from "three";
import { HEIGHT_SCALE, MAP_SIZE, TileType, floorHeightAt, isPointOpen, tileAt, type Level } from "./formats";

const PLAYER_RADIUS = 0.2;
const EYE_HEIGHT = 20 * HEIGHT_SCALE;
const MAX_STEP_HEIGHT = 10 * HEIGHT_SCALE;
const GRAVITY = 9.8;
const JUMP_VELOCITY = 3.4;

export type DynamicCollisionTest = (
  worldX: number,
  mapY: number,
  floorHeight: number,
  radius: number,
) => boolean;

export interface PlayerStatus {
  vitality: number;
  maximumVitality: number;
  mana: number;
  maximumMana: number;
  poisoned: boolean;
  name: string;
  classIndex: number;
  level: number;
  strength: number;
  dexterity: number;
  intelligence: number;
  experience: number;
  trainingPoints: number;
  skills: readonly number[];
}

export interface PlayerSnapshot {
  worldX: number;
  mapY: number;
  yaw: number;
  pitch: number;
  vitality: number;
  maximumVitality: number;
  mana: number;
  maximumMana: number;
  skills: number[];
  level: number;
  experience: number;
  trainingPoints: number;
  poisoned: boolean;
  foodLevel: number;
  intoxication: number;
  spellEffects: Array<[string, number]>;
}

export function levelForExperience(experience: number): number {
  return THREE.MathUtils.clamp(Math.floor((Math.max(1, experience) - 1) / 600) + 1, 1, 16);
}

export function maximumVitalityForLevel(strength: number, level: number): number {
  return 30 + Math.floor(strength * level / 5);
}

export function maximumManaForSkill(intelligence: number, manaSkill: number): number {
  return intelligence * manaSkill >> 3;
}

export function terrainMovementMultiplier(isWater: boolean, isLava: boolean, swimmingSkill: number): number {
  if (isWater) return Math.max(0.3, THREE.MathUtils.clamp(swimmingSkill, 0, 30) / 30);
  if (isLava) return 0.5;
  return 1;
}

export class PlayerController {
  readonly camera: THREE.PerspectiveCamera;
  private level: Level;
  private readonly dynamicCollisionTest?: DynamicCollisionTest;
  private readonly input = new Set<string>();
  private yaw = 0;
  private pitch = 0;
  private readonly strength = 20;
  private readonly dexterity = 16;
  private readonly intelligence = 12;
  private currentVitality = 34;
  private maximumVitality = 34;
  private currentMana = 0;
  private maximumMana = 0;
  private readonly skills: number[] = new Array(20).fill(0);
  private characterLevel = 1;
  private experience = 50;
  private trainingPoints = 1;
  private poisoned = false;
  private foodLevel = 0;
  private intoxication = 0;
  private enabled = true;
  private verticalVelocity = 0;
  private grounded = true;
  private jumpWasDown = false;
  private lavaDamageElapsed = 0;
  private readonly spellEffects = new Map<string, number>();

  constructor(camera: THREE.PerspectiveCamera, level: Level, dynamicCollisionTest?: DynamicCollisionTest) {
    this.camera = camera;
    this.level = level;
    this.dynamicCollisionTest = dynamicCollisionTest;
    const spawn = this.findSpawn();
    this.camera.position.set(spawn.x, spawn.height + EYE_HEIGHT, -spawn.y);
    this.camera.rotation.order = "YXZ";

    window.addEventListener("keydown", (event) => this.input.add(event.code));
    window.addEventListener("keyup", (event) => this.input.delete(event.code));
    document.addEventListener("mousemove", (event) => {
      if (document.pointerLockElement === this.camera.userData.pointerLockElement) {
        this.yaw -= event.movementX * 0.0025;
        this.pitch = THREE.MathUtils.clamp(this.pitch - event.movementY * 0.0025, -0.75, 0.75);
      }
    });
  }

  attachPointerLock(element: HTMLElement): void {
    this.camera.userData.pointerLockElement = element;
    element.addEventListener("pointerdown", (event) => {
      if (event.button === 0 && document.pointerLockElement !== element) element.requestPointerLock();
    });
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.input.clear();
  }

  setSkill(index: number, value: number): number {
    if (!Number.isInteger(index) || index < 0 || index >= this.skills.length) return 0;
    this.skills[index] = THREE.MathUtils.clamp(Math.floor(value), 0, 30);
    if (index === 7) {
      const previousMaximum = this.maximumMana;
      this.maximumMana = maximumManaForSkill(this.intelligence, this.skills[index]!);
      this.currentMana = previousMaximum === 0
        ? this.maximumMana
        : Math.min(this.maximumMana, this.currentMana);
    }
    return this.skills[index]!;
  }

  spendMana(amount: number): boolean {
    const cost = Math.max(0, Math.floor(amount));
    if (this.currentMana < cost) return false;
    this.currentMana -= cost;
    return true;
  }

  heal(amount: number): void {
    this.currentVitality = Math.min(this.maximumVitality, this.currentVitality + Math.max(0, Math.floor(amount)));
  }

  curePoison(): void {
    this.poisoned = false;
  }

  applySpellEffect(effect: string, duration: number): void {
    this.spellEffects.set(effect, Math.max(0, duration));
  }

  addExperience(amount: number): { gained: number; leveled: boolean; level: number } {
    const previousExperience = this.experience;
    const previousLevel = this.characterLevel;
    this.experience = THREE.MathUtils.clamp(this.experience + Math.max(0, Math.floor(amount)), 0, 9600);
    this.characterLevel = levelForExperience(this.experience);
    if (this.characterLevel > previousLevel) {
      this.trainingPoints += (this.characterLevel - previousLevel) * 3;
      this.maximumVitality = maximumVitalityForLevel(this.strength, this.characterLevel);
      this.maximumMana = maximumManaForSkill(this.intelligence, this.skills[7] ?? 0);
      this.currentMana = this.maximumMana;
    }
    return {
      gained: this.experience - previousExperience,
      leveled: this.characterLevel > previousLevel,
      level: this.characterLevel,
    };
  }

  setPose(worldX: number, mapY: number, yaw: number, pitch = 0): void {
    const floor = this.floorAt(worldX, mapY);
    if (floor === undefined) throw new RangeError(`Cannot place the player at closed map position ${worldX}, ${mapY}`);
    this.yaw = yaw;
    this.pitch = THREE.MathUtils.clamp(pitch, -0.75, 0.75);
    this.camera.position.set(worldX, floor + EYE_HEIGHT, -mapY);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
    this.verticalVelocity = 0;
    this.grounded = true;
  }

  teleportToTile(tileX: number, tileY: number, heading = 0): void {
    this.setPose(tileX + 0.5, tileY + 0.5, -(heading & 7) * Math.PI / 4);
  }

  setLevel(level: Level): void {
    this.level = level;
  }

  get basePosition(): { worldX: number; mapY: number; height: number } {
    return {
      worldX: this.camera.position.x,
      mapY: -this.camera.position.z,
      height: this.camera.position.y - EYE_HEIGHT,
    };
  }

  get compassHeading(): number {
    return (Math.round(-this.yaw / (Math.PI * 2) * 16) + 16) & 15;
  }

  get terrain(): "water" | "lava" | "ground" {
    const tile = tileAt(this.level, Math.floor(this.camera.position.x), Math.floor(-this.camera.position.z));
    return tile?.isWater ? "water" : tile?.isLava ? "lava" : "ground";
  }

  get status(): PlayerStatus {
    return {
      vitality: this.currentVitality,
      maximumVitality: this.maximumVitality,
      mana: this.currentMana,
      maximumMana: this.maximumMana,
      poisoned: this.poisoned,
      name: "Avatar",
      classIndex: 0,
      level: this.characterLevel,
      strength: this.strength,
      dexterity: this.dexterity,
      intelligence: this.intelligence,
      experience: this.experience,
      trainingPoints: this.trainingPoints,
      skills: this.skills,
    };
  }

  snapshot(): PlayerSnapshot {
    return {
      worldX: this.camera.position.x,
      mapY: -this.camera.position.z,
      yaw: this.yaw,
      pitch: this.pitch,
      vitality: this.currentVitality,
      maximumVitality: this.maximumVitality,
      mana: this.currentMana,
      maximumMana: this.maximumMana,
      skills: [...this.skills],
      level: this.characterLevel,
      experience: this.experience,
      trainingPoints: this.trainingPoints,
      poisoned: this.poisoned,
      foodLevel: this.foodLevel,
      intoxication: this.intoxication,
      spellEffects: [...this.spellEffects],
    };
  }

  restore(snapshot: PlayerSnapshot): void {
    this.setPose(snapshot.worldX, snapshot.mapY, snapshot.yaw, snapshot.pitch);
    this.currentVitality = snapshot.vitality;
    this.maximumVitality = snapshot.maximumVitality;
    this.currentMana = snapshot.mana;
    this.maximumMana = snapshot.maximumMana;
    for (let index = 0; index < this.skills.length; index += 1) this.skills[index] = snapshot.skills[index] ?? 0;
    this.characterLevel = snapshot.level;
    this.experience = snapshot.experience;
    this.trainingPoints = snapshot.trainingPoints;
    this.poisoned = snapshot.poisoned;
    this.foodLevel = snapshot.foodLevel;
    this.intoxication = snapshot.intoxication;
    this.spellEffects.clear();
    for (const [effect, remaining] of snapshot.spellEffects) this.spellEffects.set(effect, remaining);
  }

  applyTrapDamage(amount: number, poison: boolean): void {
    if (poison) this.poisoned = true;
    else this.currentVitality = Math.max(0, this.currentVitality - amount);
  }

  applyCombatDamage(amount: number, poisonDamage: number): void {
    this.currentVitality = Math.max(0, this.currentVitality - amount);
    if (poisonDamage > 0) this.poisoned = true;
  }

  consumeFood(nutrition: number, itemId: number): boolean {
    if (nutrition > 0) {
      if (this.foodLevel + nutrition >= 255) return false;
      this.foodLevel += nutrition;
    } else if (itemId === 0xbd) {
      this.currentVitality = Math.min(this.maximumVitality, this.currentVitality + Math.abs(nutrition));
      this.intoxication = 0;
    } else {
      this.intoxication = Math.min(63, this.intoxication + Math.abs(nutrition));
    }
    if (itemId === 0xb9) this.poisoned = true;
    return true;
  }

  update(deltaSeconds: number): boolean {
    if (!this.enabled) return false;
    let statusChanged = false;
    const delta = Math.min(deltaSeconds, 0.05);
    for (const [effect, remaining] of this.spellEffects) {
      const next = remaining - deltaSeconds;
      if (next > 0) this.spellEffects.set(effect, next);
      else this.spellEffects.delete(effect);
    }
    const currentTile = tileAt(
      this.level,
      Math.floor(this.camera.position.x),
      Math.floor(-this.camera.position.z),
    );
    const forwardInput = Number(this.input.has("KeyW") || this.input.has("ArrowUp")) - Number(this.input.has("KeyS") || this.input.has("ArrowDown"));
    const strafeInput = Number(this.input.has("KeyD") || this.input.has("ArrowRight")) - Number(this.input.has("KeyA") || this.input.has("ArrowLeft"));
    const inputLength = Math.hypot(forwardInput, strafeInput) || 1;
    const terrainMultiplier = terrainMovementMultiplier(
      currentTile?.isWater ?? false,
      currentTile?.isLava ?? false,
      this.skills[19] ?? 0,
    );
    const spellSpeed = this.spellEffects.has("speed") ? 2 : 1;
    const speed = 2.4 * terrainMultiplier * spellSpeed * delta;
    const forward = forwardInput / inputLength;
    const strafe = strafeInput / inputLength;
    const dx = (-Math.sin(this.yaw) * forward + Math.cos(this.yaw) * strafe) * speed;
    const dz = (-Math.cos(this.yaw) * forward - Math.sin(this.yaw) * strafe) * speed;

    this.tryMove(dx, 0);
    this.tryMove(0, dz);
    const floor = this.floorAt(this.camera.position.x, -this.camera.position.z);
    if (floor !== undefined) {
      const baseHeight = this.camera.position.y - EYE_HEIGHT;
      const jumpDown = this.input.has("Space");
      this.grounded = baseHeight <= floor + 0.01 && this.verticalVelocity <= 0;
      const flying = this.spellEffects.has("fly") || this.spellEffects.has("levitate");
      if (flying) {
        const verticalInput = Number(this.input.has("KeyR") || this.input.has("PageUp")) -
          Number(this.input.has("KeyV") || this.input.has("PageDown"));
        this.camera.position.y = THREE.MathUtils.clamp(
          this.camera.position.y + verticalInput * 1.5 * delta,
          floor + EYE_HEIGHT,
          8 - 0.1,
        );
        this.verticalVelocity = 0;
        this.grounded = this.camera.position.y <= floor + EYE_HEIGHT + 0.01;
      } else if (this.grounded) {
        this.camera.position.y = floor + EYE_HEIGHT;
        this.verticalVelocity = 0;
        if (jumpDown && !this.jumpWasDown && !currentTile?.isWater) {
          this.verticalVelocity = JUMP_VELOCITY;
          this.grounded = false;
        }
      }
      if (!this.grounded && !flying) {
        const gravity = this.spellEffects.has("slow-fall") ? GRAVITY * 0.15 : GRAVITY;
        this.verticalVelocity -= gravity * delta;
        const nextBase = this.camera.position.y - EYE_HEIGHT + this.verticalVelocity * delta;
        if (nextBase <= floor) {
          this.camera.position.y = floor + EYE_HEIGHT;
          this.verticalVelocity = 0;
          this.grounded = true;
        } else {
          this.camera.position.y = nextBase + EYE_HEIGHT;
        }
      }
      this.jumpWasDown = jumpDown;
    }
    if (currentTile?.isLava && this.grounded && !this.spellEffects.has("resist-fire")) {
      this.lavaDamageElapsed += deltaSeconds;
      while (this.lavaDamageElapsed >= 1) {
        this.lavaDamageElapsed -= 1;
        const previousVitality = this.currentVitality;
        this.currentVitality = Math.max(0, this.currentVitality - 10);
        statusChanged ||= this.currentVitality !== previousVitality;
      }
    } else {
      this.lavaDamageElapsed = 0;
    }
    this.camera.rotation.set(this.pitch, this.yaw, 0);
    return statusChanged;
  }

  private tryMove(dx: number, dz: number): void {
    if (dx === 0 && dz === 0) return;
    const nextX = this.camera.position.x + dx;
    const nextY = -this.camera.position.z - dz;
    const currentFloor = this.camera.position.y - EYE_HEIGHT;
    const probes: Array<[number, number]> = [
      [nextX - PLAYER_RADIUS, nextY],
      [nextX + PLAYER_RADIUS, nextY],
      [nextX, nextY - PLAYER_RADIUS],
      [nextX, nextY + PLAYER_RADIUS],
    ];

    for (const [probeX, probeY] of probes) {
      const nextFloor = this.floorAt(probeX, probeY);
      if (nextFloor === undefined || nextFloor - currentFloor > MAX_STEP_HEIGHT) return;
    }
    const centerFloor = this.floorAt(nextX, nextY);
    if (
      centerFloor === undefined ||
      (this.dynamicCollisionTest && !this.dynamicCollisionTest(nextX, nextY, centerFloor, PLAYER_RADIUS))
    ) return;
    this.camera.position.x = nextX;
    this.camera.position.z += dz;
    if (centerFloor > currentFloor) this.camera.position.y = centerFloor + EYE_HEIGHT;
  }

  private floorAt(worldX: number, worldY: number): number | undefined {
    const tileX = Math.floor(worldX);
    const tileY = Math.floor(worldY);
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile || !isPointOpen(tile, worldX - tileX, worldY - tileY)) return undefined;
    return floorHeightAt(tile, worldX - tileX, worldY - tileY) * HEIGHT_SCALE;
  }

  private findSpawn(): { x: number; y: number; height: number } {
    const preferredX = 32;
    const preferredY = 2;
    const initialTile = tileAt(this.level, preferredX, preferredY);
    if (initialTile && isPointOpen(initialTile, 0, 0)) {
      return { x: preferredX, y: preferredY, height: 96 * HEIGHT_SCALE };
    }

    for (let radius = 0; radius < MAP_SIZE; radius += 1) {
      for (let y = Math.max(0, preferredY - radius); y <= Math.min(MAP_SIZE - 1, preferredY + radius); y += 1) {
        for (let x = Math.max(0, preferredX - radius); x <= Math.min(MAP_SIZE - 1, preferredX + radius); x += 1) {
          const tile = tileAt(this.level, x, y)!;
          if (tile.type === TileType.Open || tile.type >= TileType.SlopeN) {
            return { x: x + 0.5, y: y + 0.5, height: tile.floorHeight * HEIGHT_SCALE };
          }
        }
      }
    }
    throw new Error("Level has no open tile for the player spawn");
  }
}
