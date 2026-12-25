/**
 * Accounts as projects and boards record them. Which account work in a project
 * is recorded as is the project's setting on the computer (home-node/src/
 * projects.ts), not whoever this app is signed in as.
 */
import { createContext, useContext, useEffect, useState } from "react";

import { formatNpub } from "../lib/npub";
import { profileName, useProfileName } from "../lib/profileCache";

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
  useProfileName(account?.pubkey ?? null);
  return account ? nameOf(account) : "";
}

function nameOf(account: Account): string {
  const now = profileName(account.pubkey);
  const short = formatNpub(account.pubkey);
  return now && now !== short ? now : account.name || short;
}

/** The accounts shown together, so two with the same name can be told apart. */
export const AccountsShown = createContext<Account[]>([]);

/** An account's name, and its key if another one shown has the same name. */
export function AccountName({ account }: { account: Account }) {
  const name = useAccountName(account);
  const key = formatNpub(account.pubkey);
  const plain = (n: string) => n.trim().toLowerCase();
  const shared = useContext(AccountsShown).some(
    (a) => a.pubkey !== account.pubkey && plain(nameOf(a)) === plain(name),
  );
  return <span title={key}>{shared ? `${name} (${key})` : name}</span>;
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
