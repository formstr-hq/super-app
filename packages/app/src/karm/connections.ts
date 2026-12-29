/** MCP servers the connected computer gives its agents (home-node/src/connections.ts). */
import { karmRequest } from "./agentStore";

export interface Connection {
  id: string;
  name: string;
  on: boolean;
  command?: string;
  args?: string[];
  url?: string;
  transport?: "http" | "sse";
  /** Only which values are set. What they are stays on the computer. */
  env?: string[];
  headers?: string[];
  /** Everywhere if not given. */
  projects?: string[];
  checked?: {
    at: string;
    tools?: Array<{ name: string; description?: string }>;
    problem?: string;
  };
}

export interface ConnectionFields {
  id: string;
  name?: string;
  on?: boolean;
  command?: string;
  args?: string[];
  url?: string;
  transport?: "http" | "sse";
  /** null keeps the value the computer has. */
  env?: Record<string, string | null>;
  headers?: Record<string, string | null>;
  /** null: everywhere. */
  projects?: string[] | null;
}

const ask = async (what: string, params: Record<string, unknown> = {}): Promise<Connection[]> =>
  (await karmRequest<{ connections: Connection[] }>(`connections/${what}`, params)).connections;

export const listConnections = () => ask("list");
export const saveConnection = (connection: ConnectionFields) => ask("save", { connection });
export const deleteConnection = (id: string) => ask("delete", { id });
/** Start it once and ask for its tools. Can take a minute the first time. */
export const checkConnection = (id: string) => ask("check", { id });
