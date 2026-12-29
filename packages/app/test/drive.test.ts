/** An agent on the computer uses the person's Drive with this app's login. */
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, verifyEvent } from "nostr-tools";
import { expect, it } from "vitest";

import type { Drive, DriveLogin } from "../../home-node/src/driveFiles";
import { until } from "../../transport/test/localRelay";

import { connected, state } from "./computer";

const secret = generateSecretKey();
const me = getPublicKey(secret);
const self = nip44.v2.utils.getConversationKey(secret, me);
const keyEvent = finalizeEvent(
  {
    kind: 34578,
    created_at: 1,
    tags: [["d", `0:${me}`]],
    content: nip44.v2.encrypt("the drive key", self),
  },
  secret,
);
const HASH = "ab".repeat(32);

it("asks you, has you sign in, and lends the login only after a yes", async () => {
  const lent: unknown[] = [];
  const drive = {
    async list(login: DriveLogin) {
      lent.push(await login.account(), await login.openKey(keyEvent));
      const auth = await login.authorize("get", HASH);
      lent.push(verifyEvent(auth) && auth.pubkey, auth.kind);
      return [{ name: "cv.pdf", folder: "/", size: 10, type: "application/pdf" }];
    },
  } as unknown as Drive;
  const { computer } = await connected(drive);
  const { LocalSigner, signerManager } = await import("@formstr/core");
  const { useAuthStore } = await import("../src/stores/authStore");
  const questions = () => state().items.flatMap((i) => (i.kind === "permission" ? [i] : []));

  const no = computer.useTool("list_drive_files");
  await until(() => questions().length === 1);
  expect(questions()[0].title).toBe("Claude wants to see the names of the files in your Drive");
  state().answer(questions()[0].id, "no");
  expect(await no).toMatch(/said no/);
  expect(lent).toEqual([]);
  expect(useAuthStore.getState().authModalOpen).toBe(false);

  const yes = computer.useTool("list_drive_files");
  await until(() => questions().length === 2);
  state().answer(questions()[1].id, "always");
  await until(() => useAuthStore.getState().authModalOpen);
  expect(useAuthStore.getState().authModalMode).toBe("login");
  signerManager.setActiveSigner(new LocalSigner(secret), "ncryptsec", me);
  useAuthStore.setState({ pubkey: me, isLoggedIn: true, locked: false, authModalOpen: false });
  expect(await yes).toContain("cv.pdf");
  expect(lent).toEqual([me, "the drive key", me, 24242]);

  // Always here: not asked again, until you sign out.
  expect(await computer.useTool("list_drive_files")).toContain("cv.pdf");
  expect(questions()).toHaveLength(2);
  signerManager.logout();
  useAuthStore.setState({ pubkey: null, isLoggedIn: false });
  void computer.useTool("list_drive_files");
  await until(() => questions().length === 3);
  expect(lent).toHaveLength(8);
}, 20_000);
