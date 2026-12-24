/**
 * Accounts as projects and boards record them. Which account work in a project
 * is recorded as is the project's setting on the computer (home-node/src/
 * projects.ts), not whoever this app is signed in as.
 */
import { useEffect, useState } from "react";

import { formatNpub } from "../lib/npub";
import { useProfileName } from "../lib/profileCache";

import { karmRequest, useAgentStore } from "./agentStore";

export interface Account {
  /** Hex public key. */
  pubkey: string;
  /** Its name when this was recorded. */
  name?: string;
}

/** Someone, or their agent. */
export interface Author {
  agent?: string;
  account?: Account;
}

/** An account's name now, else the one recorded, else its short key. */
export function useAccountName(account: Account | undefined): string {
  const now = useProfileName(account?.pubkey ?? null);
  if (!account) return "";
  const short = formatNpub(account.pubkey);
  return now && now !== short ? now : account.name || short;
}

/** An account's name, with its key on hover: names aren't unique. */
export function AccountName({ account }: { account: Account }) {
  const name = useAccountName(account);
  return <span title={formatNpub(account.pubkey)}>{name}</span>;
}

/** "Alice", or "Claude Code for Alice". */
export function AuthorName({ author }: { author: Author }) {
  if (!author.account) return <>{author.agent ?? "You"}</>;
  return (
    <>
      {author.agent && `${author.agent} for `}
      <AccountName account={author.account} />
    </>
  );
}

/** The accounts on the computer; null until known, or if its Karm is too old to say. */
export function useComputerAccounts(): string[] | null {
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const [accounts, setAccounts] = useState<string[] | null>(null);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    karmRequest<{ accounts?: string[] }>("projects/accounts").then(
      (res) => current && setAccounts(res.accounts ?? null),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [connected]);
  return accounts;
}
