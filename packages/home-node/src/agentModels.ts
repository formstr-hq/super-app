/**
 * The models each agent offers, as it last said when a conversation started.
 * Agents only say it then, so it's kept to be able to choose one beforehand.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

import type { RunModel } from "@formstr/nostr-transport";

interface Choice {
  value: string;
  name?: string;
  description?: string | null;
  options?: Choice[];
}
interface Option {
  id: string;
  category?: string;
  currentValue?: string;
  options?: Choice[];
}
/** What an agent answers when a conversation starts; older ones send `models`. */
export interface SessionSetup {
  configOptions?: Option[];
  models?: {
    currentModelId?: string;
    availableModels?: { modelId: string; name?: string; description?: string | null }[];
  };
}

export interface ModelChoice {
  /** How to set it: a config option's id, or the older request. */
  option?: string;
  current?: string;
  models: RunModel[];
}

/** "Opus 5.6 · For complex work" is Opus 5.6. */
function nameOf({ value, name, description }: Choice): string {
  const version = /^(.+?) · /.exec(description ?? "")?.[1];
  const said = version ? (value === "default" ? `Default (${version})` : version) : name;
  return (said || value).slice(0, 100);
}

export function modelChoice(setup: SessionSetup | undefined): ModelChoice | undefined {
  const option = setup?.configOptions?.find((o) => o.id === "model" || o.category === "model");
  if (option)
    return {
      option: option.id,
      current: option.currentValue,
      models: (option.options ?? [])
        .flatMap((o) => o.options ?? [o])
        .map((o) => ({ id: o.value, name: nameOf(o) })),
    };
  const { availableModels, currentModelId } = setup?.models ?? {};
  if (!availableModels?.length) return undefined;
  return {
    current: currentModelId,
    models: availableModels.map((m) => ({
      id: m.modelId,
      name: nameOf({ ...m, value: m.modelId }),
    })),
  };
}

export class AgentModels {
  private known: Record<string, RunModel[]> = {};

  /** Without a file it's remembered until Karm stops. */
  constructor(private readonly file?: string) {
    try {
      if (file && existsSync(file)) this.known = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      /* found out again with the next conversation */
    }
  }

  of(agentId: string): RunModel[] {
    return this.known[agentId] ?? [];
  }

  note(agentId: string, setup: SessionSetup | undefined): void {
    const models = modelChoice(setup)?.models;
    if (!models?.length || JSON.stringify(models) === JSON.stringify(this.known[agentId])) return;
    this.known = { ...this.known, [agentId]: models };
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.known) + "\n", { mode: 0o600 });
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      /* still known until Karm stops */
    }
  }
}
