import { Box, Button, TextField, Typography } from "@mui/material";
import { useState, type FormEvent, type ReactNode } from "react";

import { hasSaved, newRecoveryKey } from "../auth/recoveryKey";
import { useAuthStore } from "../stores";

import { PasswordAgain } from "./PasswordAgain";
import { RecoveryKey } from "./RecoveryKey";

export const MIN_PASSWORD = 8;

/** Locking a key with a password blocks the page for a moment. Show "Creating…" first. */
export const letPaint = () => new Promise((resolve) => setTimeout(resolve, 50));

/**
 * Sign up: a password, then a recovery key to save, then a check that it was
 * saved. The account is only made after the check, so leaving part-way never
 * leaves someone with an account they can't get back into.
 */
export function CreateAccount({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const createAccount = useAuthStore((s) => s.createAccount);
  const [step, setStep] = useState<"password" | "save" | "check">("password");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [recoveryKey] = useState(newRecoveryKey);
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    if (!hasSaved(recoveryKey, typed)) {
      setProblem("That doesn’t match. Look at the key you saved, or go back and see it again.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await letPaint();
      await createAccount(recoveryKey, password, name);
      onDone();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Couldn’t create the account. Try again.");
      setBusy(false);
    }
  };

  if (step === "password")
    return (
      <Step
        next="Continue"
        disabled={password.length < MIN_PASSWORD || again !== password}
        onNext={() => setStep("save")}
        back="Cancel"
        onBack={onCancel}
      >
        <TextField
          size="small"
          label="Your name (optional)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="name"
          inputProps={{ maxLength: 60 }}
          helperText="So people you work with recognize you. It’s public."
          autoFocus
        />
        <TextField
          size="small"
          type="password"
          label="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          helperText={`At least ${MIN_PASSWORD} characters. It unlocks your account on this device.`}
        />
        <PasswordAgain password={password} value={again} onChange={setAgain} />
      </Step>
    );

  if (step === "save")
    return (
      <Step
        next="I’ve saved it"
        onNext={() => setStep("check")}
        back="Back"
        onBack={() => setStep("password")}
      >
        <Typography sx={{ fontWeight: 600 }}>Save your recovery key</Typography>
        <Typography sx={{ fontSize: 14 }}>
          It’s the only way back into your account if you sign out, forget your password or lose
          this device. Nobody can reset it for you, not even us.
        </Typography>
        <RecoveryKey value={recoveryKey} />
        <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
          Keep it in a password manager or on paper. Anyone who has it can use your account, so
          don’t share it.
        </Typography>
      </Step>
    );

  return (
    <Step
      next={busy ? "Creating…" : "Create account"}
      disabled={busy || !typed.trim()}
      onNext={() => void create()}
      back="Show the key again"
      onBack={() => {
        setTyped("");
        setProblem(null);
        setStep("save");
      }}
    >
      <Typography sx={{ fontWeight: 600 }}>Check that you saved it</Typography>
      <Typography sx={{ fontSize: 14 }}>
        Open the place where you saved your recovery key, and type its last 6 characters.
      </Typography>
      <TextField
        size="small"
        label="Last 6 characters"
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          setProblem(null);
        }}
        error={!!problem}
        helperText={problem ?? "Or paste the whole key."}
        autoComplete="off"
        inputProps={{ autoCapitalize: "none", autoCorrect: "off", spellCheck: false }}
        autoFocus
      />
    </Step>
  );
}

function Step(props: {
  children: ReactNode;
  next: string;
  disabled?: boolean;
  onNext: () => void;
  back: string;
  onBack: () => void;
}) {
  return (
    <Box
      component="form"
      sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!props.disabled) props.onNext();
      }}
    >
      {props.children}
      <Button type="submit" variant="contained" disabled={props.disabled}>
        {props.next}
      </Button>
      <Button color="inherit" size="small" onClick={props.onBack}>
        {props.back}
      </Button>
    </Box>
  );
}
