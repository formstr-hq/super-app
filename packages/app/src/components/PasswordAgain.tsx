import { TextField } from "@mui/material";

/** A new password typed a second time, so a typo can't lock someone out. */
export function PasswordAgain(props: {
  password: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const mismatch = !!props.value && props.value !== props.password;
  return (
    <TextField
      size="small"
      fullWidth
      type="password"
      label="Password again"
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
      autoComplete="new-password"
      error={mismatch}
      helperText={mismatch ? "The passwords don’t match yet." : undefined}
    />
  );
}
