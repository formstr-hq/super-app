/** Lets the account store tell Karm's home-node connection when the person signed out. */
type Handler = () => void;

let handler: Handler | null = null;

export function setSignOutHandler(next: Handler | null): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

export function notifySignedOut(): void {
  handler?.();
}
