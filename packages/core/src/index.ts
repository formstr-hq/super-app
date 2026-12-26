// @formstr/core — shared infrastructure for the Formstr super-app

// Signer
export {
  SignerManager,
  signerManager,
  LocalSigner,
  NIP07Signer,
  NIP46Signer,
  DeferredSigner,
  createDriveSignerAdapter,
  SignerUnavailableError,
  signerPool,
} from "./signer";
export type {
  NostrSigner,
  SignerMethod,
  SignerState,
  SignerObserver,
  Nip46Connection,
  Nip46Builder,
  BunkerLike,
  DriveSignerAdapter,
} from "./signer";

// Runtime
export {
  NostrRuntime,
  defaultNostrRuntime,
  nostrRuntime,
  setNostrRuntime,
  getNostrRuntime,
  resetNostrRuntime,
  EventStore,
  SubscriptionManager,
  isFinal,
  mainRelays,
  SHARED_BOARD_RELAYS,
  SharedRelays,
  RelaysUnreachableError,
  NotSentError,
  hostOf,
} from "./runtime";
export type {
  SubscriptionHandle,
  NostrRuntimeContract,
  SubscribeOptions,
  EventCache,
  Copies,
  RelayCopy,
  RelayState,
  RelaysStatus,
} from "./runtime";

// Relay
export {
  RelayManager,
  relayManager,
  OutboxService,
  outboxService,
  MODULE_DEFAULT_RELAYS,
} from "./relay";
export type { RelayConfig } from "./relay";

// Blossom
export { BlossomClient, createBlossomAuthEvent } from "./blossom";
export type { BlossomUploadResult } from "./blossom";

// Crypto
export {
  nip44Encrypt,
  nip44Decrypt,
  nip44SelfEncrypt,
  nip44SelfDecrypt,
  createRumor,
  createSeal,
  createWrap,
  wrapEvent,
  wrapManyEvents,
  unwrapEvent,
  encodeNKeys,
  decodeNKeys,
  aesGcmEncrypt,
  aesGcmDecrypt,
  encryptFileWithKey,
  encryptFileWithExistingKey,
  decryptFileWithKey,
} from "./crypto";

// Linking
export {
  createRef,
  parseRef,
  resolveRef,
  createTagRef,
  parseTagRef,
  MODULE_ROUTES,
} from "./linking";
export type { ModuleRef, ModuleType } from "./linking";

// Types
export type {
  NostrEvent,
  SignedEvent,
  ModuleName,
  AsyncResult,
  NaddrParams,
  NeventParams,
  Tag,
  EventAddress,
  UserProfile,
} from "./types";
