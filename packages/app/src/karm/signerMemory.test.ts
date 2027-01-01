import { beforeEach, expect, it, vi } from "vitest";

const current = vi.hoisted(() => ({ signer: null as unknown }));
vi.mock("@formstr/core", async (original) => ({
  ...(await original<object>()),
  signerManager: { getSigner: async () => current.signer },
}));

import { signer } from "./sharing";

const asked: string[] = [];
const signerOf = (who: string, fails = () => false) => ({
  getPublicKey: async () => (asked.push("pubkey"), who),
  nip44Decrypt: async (_: string, text: string) => {
    asked.push(text);
    if (fails()) throw new Error("Refused");
    return `${who} read ${text}`;
  },
});
beforeEach(() => void (asked.length = 0));

it("asks the signer the same thing once, also at the same time", async () => {
  current.signer = signerOf("asha");
  await Promise.all([signer.nip44Decrypt("p", "a"), signer.nip44Decrypt("p", "a")]);
  await signer.nip44Decrypt("p", "b");
  await signer.getPublicKey();
  expect(await signer.getPublicKey()).toBe("asha");
  expect(asked).toEqual(["a", "b", "pubkey"]);
});

it("gives another account, or the same one unlocked again, nothing from before", async () => {
  current.signer = signerOf("asha");
  await signer.nip44Decrypt("p", "a");
  current.signer = signerOf("ben");
  expect(await signer.nip44Decrypt("p", "a")).toBe("ben read a");
  expect(await signer.getPublicKey()).toBe("ben");
  expect(asked).toEqual(["a", "a", "pubkey"]);
});

it("can be asked again after a refusal", async () => {
  let refuse = true;
  current.signer = signerOf("asha", () => refuse);
  await expect(signer.nip44Decrypt("p", "a")).rejects.toThrow("Refused");
  refuse = false;
  expect(await signer.nip44Decrypt("p", "a")).toBe("asha read a");
});
