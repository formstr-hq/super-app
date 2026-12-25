import { hasNostrExtension, type AndroidSignerAppInfo } from "@formstr/signer";
import { Box, Button, Dialog, DialogContent, TextField, Typography } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { Key, Puzzle, Radio, ScanLine, Smartphone, UserPlus } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";

import { isLockedKey } from "../auth/recoveryKey";
import { NOSTRCONNECT_RELAYS, useSignInMethods } from "../auth/signInMethods";
import { useAuthStore } from "../stores";
import { DISPLAY_FONT } from "../theme";

import { CreateAccount, letPaint, MIN_PASSWORD } from "./CreateAccount";
import { PasswordAgain } from "./PasswordAgain";

interface LoginDialogProps {
  open: boolean;
  onClose: () => void;
}

type Mode = null | "create" | "import" | "bunker" | "qr" | "android";

export function LoginDialog({ open, onClose }: LoginDialogProps) {
  const {
    loginWithExtension,
    importKey,
    loginWithBunkerUri,
    loginWithNostrConnect,
    loginWithNip55Web,
    listAndroidSignerApps,
    loginWithAndroidSigner,
  } = useAuthStore();
  const theme = useTheme();
  const methods = useSignInMethods();
  const { signerApps, signerAppsWeb: nip55Web } = methods;

  const [mode, setMode] = useState<Mode>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [bunkerUri, setBunkerUri] = useState("");
  // Someone with a Nostr extension most likely wants to use it.
  const [otherWays, setOtherWays] = useState(hasNostrExtension);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [androidApps, setAndroidApps] = useState<AndroidSignerAppInfo[] | null>(null);
  const [androidLoading, setAndroidLoading] = useState(false);

  useEffect(() => {
    if (!open || !signerApps || (mode !== null && mode !== "android")) return;
    let cancelled = false;
    setAndroidLoading(true);
    setAndroidApps(null);
    void listAndroidSignerApps()
      .then((apps) => {
        if (!cancelled) setAndroidApps(apps);
      })
      .catch((e) => {
        // On the first screen it's only a shortcut, so failing to look isn't an error yet.
        if (!cancelled && mode === "android")
          setError(e instanceof Error ? e.message : "Couldn't look for signer apps");
      })
      .finally(() => {
        if (!cancelled) setAndroidLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, mode, signerApps, listAndroidSignerApps]);

  const reset = () => {
    setMode(null);
    setBusy(false);
    setError(null);
    setPassphrase("");
    setAgain("");
    setKeyInput("");
    setBunkerUri("");
    setQrDataUrl(null);
    setAndroidApps(null);
    setAndroidLoading(false);
  };

  const close = () => {
    reset();
    onClose();
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const signerAppRows = androidApps?.map((app) => (
    <RowButton
      key={app.packageName}
      icon={
        app.iconUrl ? (
          <Box component="img" src={app.iconUrl} alt="" sx={{ width: 20, height: 20 }} />
        ) : (
          <Smartphone size={20} />
        )
      }
      title={`Sign in with ${app.name}`}
      subtitle={`Your key stays in ${app.name}`}
      disabled={busy}
      onClick={() =>
        run(async () => {
          await loginWithAndroidSigner(app.packageName);
          close();
        })
      }
    />
  ));

  const lockedKey = isLockedKey(keyInput);
  // A new password is typed twice; the one an older key was saved with is checked by opening it.
  const passwordReady = lockedKey
    ? !!passphrase
    : passphrase.length >= MIN_PASSWORD && again === passphrase;

  return (
    <Dialog
      open={open}
      // A tap outside mustn't throw away a recovery key they're writing down.
      onClose={mode === "create" ? undefined : close}
      PaperProps={{ sx: { width: "100%", maxWidth: 400, borderRadius: 2, overflow: "hidden" } }}
    >
      <Box
        sx={{
          bgcolor: "background.paper",
          borderBottom: `1px solid ${theme.palette.divider}`,
          px: 3,
          py: 2.5,
          display: "flex",
          alignItems: "center",
          gap: 1.5,
        }}
      >
        <Box
          sx={{
            width: 32,
            height: 32,
            bgcolor: "text.primary",
            borderRadius: "8px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Radio size={16} style={{ color: theme.palette.background.default }} />
        </Box>
        <Typography
          variant="body1"
          sx={{ fontFamily: DISPLAY_FONT, fontWeight: 700, letterSpacing: "-0.025em" }}
        >
          {mode === "create" ? "Create your account" : "Sign in"}
        </Typography>
      </Box>

      <DialogContent sx={{ px: 3, py: 2.5, display: "flex", flexDirection: "column", gap: 1.5 }}>
        {error && (
          <Box
            sx={{
              bgcolor: "error.main",
              color: "error.contrastText",
              borderRadius: 1,
              px: 2,
              py: 1,
              fontSize: 13,
            }}
          >
            {error}
          </Box>
        )}

        {mode === null ? (
          <>
            <RowButton
              icon={<UserPlus size={20} />}
              title="Create an account"
              subtitle="Free. No email or phone number."
              primary
              disabled={busy}
              onClick={() => {
                setMode("create");
                setError(null);
              }}
            />
            <RowButton
              icon={<Key size={20} />}
              title="Use my recovery key"
              subtitle="Get back into an account you already have"
              disabled={busy}
              onClick={() => {
                setMode("import");
                setError(null);
              }}
            />
            {signerAppRows}
            <Button
              size="small"
              color="inherit"
              aria-expanded={otherWays}
              onClick={() => setOtherWays((v) => !v)}
              sx={{ color: "text.secondary" }}
            >
              I already use Nostr
            </Button>
            {otherWays && (
              <>
                {methods.extension && (
                  <RowButton
                    icon={<Puzzle size={20} />}
                    title={busy ? "Connecting…" : "Browser extension"}
                    subtitle="NIP-07 (Alby, nos2x, …)"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await loginWithExtension();
                        close();
                      })
                    }
                  />
                )}
                <RowButton
                  icon={<Radio size={20} />}
                  title="Remote signer (link)"
                  subtitle="NIP-46 bunker:// URI"
                  disabled={busy}
                  onClick={() => {
                    setMode("bunker");
                    setError(null);
                  }}
                />
                <RowButton
                  icon={<ScanLine size={20} />}
                  title="Remote signer (QR)"
                  subtitle="nostrconnect:// pairing"
                  disabled={busy}
                  onClick={() => {
                    setMode("qr");
                    setError(null);
                  }}
                />
                {nip55Web.visible && (
                  <>
                    <RowButton
                      icon={<Smartphone size={20} />}
                      title="Signer app"
                      subtitle="Amber or another NIP-55 app on this device"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await loginWithNip55Web();
                          close();
                        })
                      }
                    />
                    {nip55Web.warning && (
                      <Typography
                        variant="caption"
                        sx={{
                          display: "block",
                          px: 1,
                          py: 0.75,
                          borderRadius: 1,
                          bgcolor: "warning.main",
                          color: "warning.contrastText",
                        }}
                      >
                        {nip55Web.warning}
                      </Typography>
                    )}
                  </>
                )}
                {signerApps && !androidLoading && !androidApps?.length && (
                  <RowButton
                    icon={<Smartphone size={20} />}
                    title="Signer app"
                    subtitle="Amber or another NIP-55 app installed here"
                    disabled={busy}
                    onClick={() => {
                      setMode("android");
                      setError(null);
                    }}
                  />
                )}
              </>
            )}
          </>
        ) : mode === "create" ? (
          <CreateAccount onDone={close} onCancel={reset} />
        ) : mode === "import" ? (
          <Box
            component="form"
            sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!keyInput.trim() || !passwordReady) return;
              void run(async () => {
                await letPaint();
                await importKey(keyInput, passphrase);
                close();
              });
            }}
          >
            <TextField
              size="small"
              fullWidth
              multiline
              minRows={2}
              label="Recovery key"
              placeholder="nsec1…"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              inputProps={{
                style: { fontFamily: "monospace", fontSize: 13 },
                autoCapitalize: "none",
                autoCorrect: "off",
                spellCheck: false,
              }}
              autoFocus
            />
            <TextField
              size="small"
              fullWidth
              type="password"
              autoComplete={lockedKey ? "current-password" : "new-password"}
              label={lockedKey ? "The password it was saved with" : "New password for this device"}
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              helperText={
                lockedKey
                  ? "This kind of key only opens with its own password."
                  : `At least ${MIN_PASSWORD} characters. It doesn’t have to be the one you had before.`
              }
            />
            {!lockedKey && (
              <PasswordAgain password={passphrase} value={again} onChange={setAgain} />
            )}
            <Button
              type="submit"
              variant="contained"
              disabled={!keyInput.trim() || !passwordReady || busy}
            >
              {busy ? "Signing in…" : "Sign in"}
            </Button>
            <BackLink onClick={reset} />
          </Box>
        ) : mode === "android" ? (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
            {androidLoading && (
              <Typography variant="body2" sx={{ color: "text.secondary" }}>
                Looking for signer apps…
              </Typography>
            )}
            {!androidLoading && androidApps?.length === 0 && (
              <Typography variant="body2" sx={{ color: "text.secondary" }}>
                No signer apps found. Install Amber or another NIP-55 app, then try again.
              </Typography>
            )}
            {signerAppRows}
            <BackLink onClick={reset} />
          </Box>
        ) : mode === "bunker" ? (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
            <TextField
              size="small"
              fullWidth
              multiline
              minRows={2}
              label="bunker:// URI"
              value={bunkerUri}
              onChange={(e) => setBunkerUri(e.target.value)}
              inputProps={{ style: { fontFamily: "monospace", fontSize: 12 } }}
              autoFocus
            />
            <Button
              variant="contained"
              size="small"
              disabled={!bunkerUri.trim() || busy}
              onClick={() =>
                run(async () => {
                  await loginWithBunkerUri(bunkerUri);
                  close();
                })
              }
            >
              {busy ? "Connecting…" : "Connect"}
            </Button>
            <BackLink onClick={reset} />
          </Box>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, alignItems: "center" }}>
            {qrDataUrl ? (
              <>
                <Box
                  component="img"
                  src={qrDataUrl}
                  alt="nostrconnect QR"
                  sx={{ width: 220, height: 220 }}
                />
                <Typography variant="caption" sx={{ color: "text.secondary", textAlign: "center" }}>
                  Scan with your remote signer (Amber, …). Waiting for pairing…
                </Typography>
              </>
            ) : (
              <Button
                variant="contained"
                size="small"
                fullWidth
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await loginWithNostrConnect({
                      relays: NOSTRCONNECT_RELAYS,
                      onUri: async (uri) => setQrDataUrl(await QRCode.toDataURL(uri)),
                    });
                    close();
                  })
                }
              >
                {busy ? "Generating…" : "Generate pairing QR"}
              </Button>
            )}
            <BackLink onClick={reset} />
          </Box>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RowButton(props: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  primary?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const theme = useTheme();
  return (
    <Box
      component="button"
      type="button"
      disabled={props.disabled}
      onClick={props.onClick}
      sx={{
        width: "100%",
        font: "inherit",
        color: "inherit",
        textAlign: "left",
        background: "none",
        display: "flex",
        alignItems: "center",
        gap: 1.5,
        border: `${props.primary ? 2 : 1}px solid ${
          props.primary ? theme.palette.text.primary : theme.palette.divider
        }`,
        borderRadius: 1.5,
        px: 2,
        py: 1.5,
        cursor: props.disabled ? "not-allowed" : "pointer",
        opacity: props.disabled ? 0.6 : 1,
        "&:hover": { bgcolor: "action.hover" },
      }}
    >
      <Box sx={{ color: "text.primary", flexShrink: 0, display: "flex" }}>{props.icon}</Box>
      <Box sx={{ flex: 1 }}>
        <Typography variant="body2" fontWeight={500}>
          {props.title}
        </Typography>
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          {props.subtitle}
        </Typography>
      </Box>
    </Box>
  );
}

function BackLink({ onClick }: { onClick: () => void }) {
  return (
    <Typography
      variant="caption"
      onClick={onClick}
      sx={{
        color: "text.secondary",
        cursor: "pointer",
        textAlign: "center",
        "&:hover": { color: "text.primary" },
      }}
    >
      ← Back
    </Typography>
  );
}
