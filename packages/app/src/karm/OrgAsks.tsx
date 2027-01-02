import { useEffect, useState } from "react";

import { useAuthStore } from "../stores";

import { useAgentStore } from "./agentStore";
import { AskPanel, AskTogether, together } from "./AskPanel";
import { useOrgAsks } from "./askStore";
import { BotAskPanel } from "./BotAskPanel";
import { orgBoards, useOrgs } from "./orgs";
import { syncOrgProject } from "./orgSync";

const SOON_MS = 400;

/** Keeps one project on the computer in step while this app is open. */
function KeepInStep({ id, org, coordinate }: { id: string; org: string; coordinate: string }) {
  const changes = useAgentStore((s) => s.boardChanges[id] ?? 0);
  useEffect(() => {
    // A failure is said where it matters: to the agent that waits, or on the project.
    const timer = setTimeout(() => void syncOrgProject(id).catch(() => {}), SOON_MS);
    return () => clearTimeout(timer);
  }, [id, changes]);
  useEffect(() => {
    let over = false;
    let watch: { unsub(): void } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const source = orgBoards(org)(coordinate.split(":")[2]);
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void syncOrgProject(id).catch(() => {}), SOON_MS);
    };
    void source.open().then(
      (board) => {
        if (!over) watch = source.watch(board, soon);
      },
      () => {},
    );
    return () => {
      over = true;
      clearTimeout(timer);
      watch?.unsub();
    };
  }, [id, org, coordinate]);
  return null;
}

function Keeper({ account }: { account: string }) {
  const { version } = useOrgs();
  const projects = useAgentStore((s) => s.projects);
  return (projects ?? []).map(({ id, shared, account: own }) =>
    shared?.org && !shared.bot && own?.pubkey === account ? (
      // Also one we were taken off: we may be let back in.
      // Who to listen to changes with the organization.
      <KeepInStep
        key={`${id} ${version}`}
        id={id}
        org={shared.org}
        coordinate={shared.coordinate}
      />
    ) : null,
  );
}

/** What agents would like to change in an organization, on whatever page you are. */
export function OrgAsks() {
  const all = useOrgAsks((s) => s.asks);
  // An open card asks about itself. The others wait, rather than cover it.
  const cardOpen = useOrgAsks((s) => s.openCard !== null);
  const asks = cardOpen ? [] : all;
  const forBot = useOrgAsks((s) => s.botAsks);
  const account = useAuthStore((s) => (s.locked ? null : s.pubkey));
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const inOrgs = useAgentStore((s) => !!s.projects?.some((p) => p.shared?.org && !p.shared.bot));
  const bots = cardOpen || !connected ? [] : forBot.filter((a) => a.account === account);
  const batch = together(asks);
  /** The person wants to look at these separately, until there are none left. */
  const [separately, setSeparately] = useState(false);
  useEffect(() => {
    if (!batch.length) setSeparately(false);
  }, [batch.length]);
  const atOnce = batch.length > 1 && !separately;
  return (
    <>
      {bots.length > 0 && !asks.length && (
        <BotAskPanel key={bots[0].id} ask={bots[0]} more={bots.length - 1} />
      )}
      {account && connected && inOrgs && <Keeper account={account} />}
      {atOnce && (
        <AskTogether
          key={batch.map((a) => a.request.id).join(" ")}
          asks={batch}
          onOneByOne={() => setSeparately(true)}
        />
      )}
      {asks.length > 0 && !atOnce && (
        <AskPanel key={asks[0].request.id} ask={asks[0]} more={asks.length - 1} />
      )}
    </>
  );
}
