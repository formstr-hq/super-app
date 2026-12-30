import { Box, Button, Switch, Typography } from "@mui/material";
import { useEffect, useState, type ReactNode } from "react";

import { useAuthStore } from "../stores";

import { useAgentStore } from "./agentStore";
import { FORMSTR_APPS, hasUsed, listApps, saveApp, type FormstrApp } from "./formstrAppList";
import { message, Problem } from "./projectParts";

/** Which Formstr apps the signed-in account has used, as that becomes known. */
function useUsedApps(): FormstrApp[] {
  const pubkey = useAuthStore((s) => s.pubkey);
  const [used, setUsed] = useState<{ by: string; apps: FormstrApp[] }>();
  useEffect(() => {
    if (!pubkey) return;
    let current = true;
    for (const { id } of FORMSTR_APPS)
      void hasUsed(id, pubkey).then((yes) => {
        if (yes && current)
          setUsed((u) => ({ by: pubkey, apps: [...(u?.by === pubkey ? u.apps : []), id] }));
      });
    return () => void (current = false);
  }, [pubkey]);
  return used && used.by === pubkey ? used.apps : [];
}

/**
 * The person's Formstr apps, on for agents unless turned off. Shows `otherwise`
 * until the computer has answered, and if its Karm is too old for it.
 */
export function FormstrApps({ otherwise = null }: { otherwise?: ReactNode }) {
  const online = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const { pubkey, openAuthModal } = useAuthStore();
  const [on, setOn] = useState<Awaited<ReturnType<typeof listApps>>>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const used = useUsedApps();

  useEffect(() => {
    if (!online) return;
    let current = true;
    listApps().then(
      (apps) => current && setOn(apps),
      () => current && setOn(null),
    );
    return () => void (current = false);
  }, [online]);
  if (!on) return otherwise;

  const change = async (app: FormstrApp, next: boolean) => {
    setProblem(null);
    setOn((all) => ({ ...all, [app]: next }));
    try {
      setOn(await saveApp(app, next));
    } catch (e) {
      setOn((all) => ({ ...all, [app]: !next }));
      setProblem(message(e));
    }
  };
  return (
    <Box component="section" aria-label="Formstr apps">
      <Typography component="h2" sx={{ fontWeight: 600 }}>
        Your Formstr apps
      </Typography>
      <Typography sx={{ fontSize: 14, color: "text.secondary", mb: 1.5 }}>
        Agents can use these for you. Karm asks you first, and your key stays on this device.
      </Typography>
      <Problem text={problem} />
      <Box sx={{ borderTop: 1, borderColor: "divider" }}>
        {FORMSTR_APPS.map(({ id, name, does }) => (
          <Box
            key={id}
            component="label"
            sx={{
              ...{ display: "flex", alignItems: "center", gap: 1, px: 1, py: 1, cursor: "pointer" },
              ...{ borderBottom: 1, borderColor: "divider" },
            }}
          >
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography sx={{ fontSize: 15, fontWeight: 600 }}>{name}</Typography>
              <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                {does}
                {used.includes(id) && (
                  <Box component="span" sx={{ color: "success.main" }}>
                    {" · You use this"}
                  </Box>
                )}
              </Typography>
            </Box>
            <Switch
              checked={on[id] !== false}
              disabled={!online}
              onChange={(_, next) => void change(id, next)}
              slotProps={{ input: { "aria-label": `Agents can use ${name}` } }}
            />
          </Box>
        ))}
      </Box>
      {!pubkey && (
        <Typography sx={{ mt: 1.5, fontSize: 14, color: "text.secondary" }}>
          They work with your account.{" "}
          <Button size="small" onClick={() => openAuthModal("login")}>
            Sign in
          </Button>
        </Typography>
      )}
    </Box>
  );
}
