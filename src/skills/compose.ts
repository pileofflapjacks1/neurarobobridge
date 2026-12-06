/**
 * Skill composition — build multi-skill plans with simple preconditions.
 */

import type { SkillDefinition, SkillContext, SkillStep } from "./types.js";
import type { TaskName } from "../types/task.js";
import { getSkill } from "./SkillRegistry.js";
import { findWorldObject, hasAffordance } from "./world.js";

export type SkillPrecondition =
  | { type: "holding"; objectId?: string }
  | { type: "not_holding" }
  | { type: "object_exists"; target: string }
  | { type: "affordance"; target: string; affordance: string }
  | {
      type: "custom";
      id: string;
      check: (ctx: SkillContext) => boolean;
      message?: string;
    };

export interface SkillGraphNode {
  /** Registered skill name or inline definition. */
  skill: TaskName | SkillDefinition;
  /** Optional target override for this node. */
  target?: string;
  /** Optional position override. */
  position?: SkillContext["position"];
  params?: Record<string, unknown>;
  /** Preconditions evaluated before expanding this node. */
  requires?: SkillPrecondition[];
  /** Prefix for step ids to keep them unique. */
  idPrefix?: string;
}

export interface ComposeSkillsOptions {
  name: TaskName;
  description: string;
  requiresLocomotion?: boolean;
  requiresManipulation?: boolean;
  nodes: SkillGraphNode[];
  /**
   * If true (default), fail build() when a precondition fails.
   * If false, skip that node.
   */
  strictPreconditions?: boolean;
}

/** Evaluate preconditions against the current skill context / world. */
export function checkPreconditions(
  ctx: SkillContext,
  requires: SkillPrecondition[] | undefined
): { ok: true } | { ok: false; message: string } {
  if (!requires?.length) return { ok: true };

  for (const pre of requires) {
    switch (pre.type) {
      case "holding": {
        const holding =
          ctx.world?.holdingObjectId ??
          ctx.robotState.grippers?.some((g) => g.holding);
        if (!holding) {
          return { ok: false, message: "Precondition failed: not holding" };
        }
        if (
          pre.objectId &&
          ctx.world?.holdingObjectId &&
          ctx.world.holdingObjectId !== pre.objectId
        ) {
          return {
            ok: false,
            message: `Precondition failed: holding ${ctx.world.holdingObjectId}, need ${pre.objectId}`,
          };
        }
        break;
      }
      case "not_holding": {
        const holding =
          ctx.world?.holdingObjectId ??
          ctx.robotState.grippers?.some((g) => g.holding);
        if (holding) {
          return { ok: false, message: "Precondition failed: already holding" };
        }
        break;
      }
      case "object_exists": {
        if (!findWorldObject(ctx.world, pre.target)) {
          return {
            ok: false,
            message: `Precondition failed: object "${pre.target}" not in world`,
          };
        }
        break;
      }
      case "affordance": {
        const obj = findWorldObject(ctx.world, pre.target);
        if (!hasAffordance(obj, pre.affordance)) {
          return {
            ok: false,
            message: `Precondition failed: "${pre.target}" lacks affordance ${pre.affordance}`,
          };
        }
        break;
      }
      case "custom": {
        if (!pre.check(ctx)) {
          return {
            ok: false,
            message: pre.message ?? `Precondition failed: ${pre.id}`,
          };
        }
        break;
      }
    }
  }
  return { ok: true };
}

/**
 * Compose ordered skill nodes into one SkillDefinition.
 * Each node's steps are concatenated (with optional id prefixes).
 */
export function composeSkills(opts: ComposeSkillsOptions): SkillDefinition {
  const strict = opts.strictPreconditions !== false;

  return {
    name: opts.name,
    description: opts.description,
    requiresLocomotion: opts.requiresLocomotion,
    requiresManipulation: opts.requiresManipulation,
    build(ctx: SkillContext): SkillStep[] {
      const out: SkillStep[] = [];

      for (let i = 0; i < opts.nodes.length; i++) {
        const node = opts.nodes[i]!;
        const pre = checkPreconditions(ctx, node.requires);
        if (!pre.ok) {
          if (strict) {
            throw new Error(pre.message);
          }
          continue;
        }

        const def =
          typeof node.skill === "string" ? getSkill(node.skill) : node.skill;
        if (!def) {
          throw new Error(
            `composeSkills: unknown skill "${String(node.skill)}"`
          );
        }

        const childCtx: SkillContext = {
          ...ctx,
          task: def.name,
          target: node.target ?? ctx.target,
          position: node.position ?? ctx.position,
          params: { ...(ctx.params ?? {}), ...(node.params ?? {}) },
        };

        const steps = def.build(childCtx);
        const prefix = node.idPrefix ?? `n${i}`;
        for (const step of steps) {
          out.push({
            ...step,
            id: `${prefix}.${step.id}`,
            label: step.label
              ? `${def.name}: ${step.label}`
              : `${def.name}/${step.id}`,
          });
        }
      }

      if (!out.length) {
        throw new Error(`composeSkills "${opts.name}" produced no steps`);
      }
      return out;
    },
  };
}

/** Convenience: pick then place as one skill. */
export function pickAndPlaceSkill(opts?: {
  name?: TaskName;
  pickRequires?: SkillPrecondition[];
  placeRequires?: SkillPrecondition[];
}): SkillDefinition {
  return composeSkills({
    name: opts?.name ?? "pick_and_place",
    description: "Pick an object then place it",
    requiresManipulation: true,
    nodes: [
      {
        skill: "pick_object",
        idPrefix: "pick",
        requires: opts?.pickRequires ?? [{ type: "not_holding" }],
      },
      {
        // No default "holding" check: preconditions are evaluated once at
        // build() time, before the pick node has run, so an empty gripper
        // (the normal start) would silently drop the place node. The pick
        // node already guarantees the grasp that place needs.
        skill: "place_object",
        idPrefix: "place",
        requires: opts?.placeRequires,
      },
    ],
    // Soft: if already holding, the pick node is skipped and only place runs.
    strictPreconditions: false,
  });
}
