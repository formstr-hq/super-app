import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  List,
  ListItemButton,
  TextField,
  Typography,
} from "@mui/material";
import { ArrowUp, Folder, FolderOpen, Home } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { message, Problem } from "./projectParts";
import { listFolders, type FolderListing } from "./projects";

/** A folder field with a picker for choosing an existing folder on the home node. */
export function FolderField({
  label,
  value,
  onChange,
  disabled,
  helperText,
  placeholder,
  sx,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  helperText?: string;
  placeholder?: string;
  sx?: object;
}) {
  const [picking, setPicking] = useState(false);
  return (
    <Box sx={{ display: "flex", gap: 1, alignItems: "flex-start", ...sx }}>
      <TextField
        fullWidth
        size="small"
        label={label}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        helperText={helperText}
        onChange={(e) => onChange(e.target.value)}
      />
      <Button
        variant="outlined"
        disabled={disabled}
        onClick={() => setPicking(true)}
        startIcon={<FolderOpen size={15} />}
        sx={{ flexShrink: 0, minWidth: 0, px: { xs: 1.25, sm: 2 }, whiteSpace: "nowrap" }}
        aria-label="Choose folder"
      >
        Choose
      </Button>
      {picking && (
        <FolderPickerDialog
          initialPath={value.trim() || undefined}
          onClose={() => setPicking(false)}
          onPick={(path) => {
            onChange(path);
            setPicking(false);
          }}
        />
      )}
    </Box>
  );
}

/** Browse the folders that really exist on the home node and pick one. */
export function FolderPickerDialog({
  initialPath,
  onClose,
  onPick,
}: {
  initialPath?: string;
  onClose: () => void;
  onPick: (path: string) => void;
}) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState(initialPath ?? "");

  const load = useCallback(async (path?: string, opts: { fallback?: boolean } = {}) => {
    setLoading(true);
    setProblem(null);
    try {
      const next = await listFolders(path);
      setListing(next);
      setPathInput(next.label);
    } catch (e) {
      setProblem(message(e));
      if (opts.fallback && path) {
        // A typed starting path is gone (or a typo): show the nearest useful start and why.
        try {
          const next = await listFolders();
          setListing(next);
          setPathInput(next.label);
        } catch {
          /* fall through to the original message */
        }
      }
      // Otherwise stay in the folder already shown, so the wrong one can't be picked.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(initialPath, { fallback: true });
  }, [initialPath, load]);

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs" aria-label="Choose folder">
      <DialogTitle sx={{ fontSize: 18 }}>Choose folder</DialogTitle>
      <DialogContent sx={{ display: "grid", gap: 1.5 }}>
        <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
          Folders on your computer. Pick the one where the agent should work.
        </Typography>
        <Box sx={{ display: "flex", gap: 1, alignItems: "flex-start" }}>
          <TextField
            fullWidth
            size="small"
            label="Path"
            placeholder="~/Documents/project"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void load(pathInput, { fallback: !listing });
              }
            }}
          />
          <Button
            variant="outlined"
            disabled={loading || !pathInput.trim()}
            onClick={() => void load(pathInput, { fallback: !listing })}
            sx={{ flexShrink: 0 }}
          >
            Go
          </Button>
        </Box>
        {problem && <Problem text={problem} />}
        {listing && (
          <>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, minWidth: 0 }}>
              {listing.parent && (
                <IconButton
                  size="small"
                  aria-label="Go to parent folder"
                  title="Up one folder"
                  onClick={() => void load(listing.parent!)}
                >
                  <ArrowUp size={16} />
                </IconButton>
              )}
              <Typography
                sx={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: 13.5,
                  fontFamily: "monospace",
                  overflowWrap: "anywhere",
                }}
              >
                {listing.label}
              </Typography>
            </Box>
            {listing.shortcuts.length > 0 && (
              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
                {listing.shortcuts.map((s) => (
                  <Button
                    key={s.path}
                    size="small"
                    color="inherit"
                    startIcon={s.name === "Home" ? <Home size={14} /> : <Folder size={14} />}
                    onClick={() => void load(s.path)}
                    sx={{ maxWidth: "100%", justifyContent: "flex-start" }}
                  >
                    <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                      {s.name}
                    </Box>
                  </Button>
                ))}
              </Box>
            )}
            <Box sx={{ border: 1, borderColor: "divider", borderRadius: 2, minHeight: 180 }}>
              {loading ? (
                <Box sx={{ display: "grid", placeItems: "center", py: 6 }}>
                  <CircularProgress size={22} aria-label="Looking for folders" />
                </Box>
              ) : listing.folders.length === 0 ? (
                <Typography sx={{ fontSize: 14, color: "text.secondary", p: 2 }}>
                  No folders inside this one. You can choose it.
                </Typography>
              ) : (
                <List dense disablePadding sx={{ maxHeight: 280, overflowY: "auto" }}>
                  {listing.folders.map((f) => (
                    <ListItemButton
                      key={f.path}
                      onClick={() => void load(f.path)}
                      sx={{ gap: 1, py: 0.75 }}
                    >
                      <Folder size={16} />
                      <Typography noWrap sx={{ fontSize: 14.5 }}>
                        {f.name}
                      </Typography>
                    </ListItemButton>
                  ))}
                </List>
              )}
            </Box>
            {listing.truncated && (
              <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                Showing the first 500 folders. Type the rest of the path above to go straight to it.
              </Typography>
            )}
          </>
        )}
        {!listing && loading && (
          <Box sx={{ display: "grid", placeItems: "center", py: 5 }}>
            <CircularProgress size={22} aria-label="Looking for folders" />
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="contained"
          disabled={!listing || loading}
          onClick={() => listing && onPick(listing.label)}
        >
          Use this folder
        </Button>
      </DialogActions>
    </Dialog>
  );
}
