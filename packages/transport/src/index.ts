// @formstr/nostr-transport — a reliable, encrypted, whitelisted duplex byte
// stream between two Nostr pubkeys. Transport-only: it ships opaque bytes and
// knows nothing about ACP or any protocol layered on top.
//
//   Edge:  const duplex = await connect(opts, { to: homePubkey });
//   Home:  const listener = listen(opts, (pk) => whitelist.has(pk));
//          listener.onConnection((duplex) => pipeToAcpHarness(duplex));
//
// `duplex` is a WHATWG Web Streams pair, so it binds unchanged across browser,
// Node, Deno, and RN. The ACP wiring lives entirely in the home node's
// onConnection handler.

export { connect, listen } from "./transport";
export type {
  TransportOptions,
  TransportRuntime,
  NostrDuplex,
  Listener,
  Allowlist,
  PrivacyMode,
} from "./types";
export { RelayLinks, isClockRefusal, relayKey } from "./relayLinks";
export type { RelayLinkStatus, RelayLinksOptions } from "./relayLinks";
export {
  WIRE_KIND_NIP44,
  WIRE_KIND_NIP59,
  NODE_PRESENCE_KIND,
  NODE_PRESENCE_DTAG,
  NODE_PRESENCE_INTERVAL_MS,
  NODE_PRESENCE_STALE_MS,
} from "./constants";
export { FrameType } from "./frame";
export type { Frame } from "./frame";
export {
  PAIR_KIND,
  PAIR_PICTURES,
  buildPairLink,
  parsePairLink,
  newPairSecret,
  pairPictures,
  openPairEvent,
  openPairMessage,
  sendPairResult,
  sendDeviceAccessResult,
  requestPairing,
  requestDeviceAccess,
} from "./pairing";
export type {
  PairLink,
  PairRequest,
  PairResult,
  PairMessage,
  DeviceAccessRequest,
  DeviceAccessResult,
} from "./pairing";
export {
  RUN_KIND,
  RUN_VALID_SECONDS,
  askComputer,
  isRunEventFor,
  isRunRequestCurrent,
  openRunRequest,
  sealRunAnswer,
  sealRunRequest,
} from "./runRequests";
export type { RunAgent, RunAnswer, RunAsk, RunModel, RunRequest } from "./runRequests";
