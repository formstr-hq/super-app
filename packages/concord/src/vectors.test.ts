/** The values the spec itself gives (CORD-02 A.6, CORD-04 §1). */
import { describe, expect, it } from "vitest";

import * as d from "./derive.js";
import { editionHash } from "./roster.js";

const hex = d.bytesToHex;
const fill = (n: number) => new Uint8Array(32).fill(n);
const secret = Uint8Array.from({ length: 32 }, (_, i) => i);
const id = Uint8Array.from({ length: 32 }, (_, i) => 0xff - i);
const pk = (label: string, epoch = 0) => d.groupKey(label, secret, id, epoch).pk;

describe("the spec's own test values", () => {
  it.each([
    ["concord/channel", 0, "7a5c5dff759a63f1fc2779864487432bae3d1ea72c4ffabd39f4c1fdaf62097a"],
    ["concord/control", 0, "c43df20bf4d6eeaea5149619662ffe9b211f31e11bb4a59f56b6e906f702d46f"],
    [
      "concord/control-signer",
      0,
      "718aef388257f3fd9f1bfae5cf2cbd0594a2ffc31adb5c1fe22c502c046acaee",
    ],
    ["concord/guestbook", 0, "ad09de582026fa7a052db18bb5827fa24c15e929d59aadcc91efb8508f5368ad"],
    [
      "concord/base-rekey-pseudonym",
      1,
      "fb2fa44fba66ba15595f784255a1cb569531db8784432ac0e4fe838498dd9dea",
    ],
  ])("%s", (label, epoch, expected) => expect(pk(label, epoch)).toBe(expected));

  it("coordinates", () => {
    const cid = fill(1);
    expect(d.grantAt(cid, hex(fill(3)))).toBe(
      "087cc31d524f398b0810e36aa18b9d135427514c3788382c39c50c0bc50381f3",
    );
    expect(d.banlistAt(cid)).toBe(
      "cf2767777adcceb8a2ce51d5c3d3c20de9c74bf4867bc2373e5b12eacb5c73d8",
    );
    expect(d.everyoneAt(cid)).toBe(
      "3fbe677b7b2bbddc50d08a428d4e61c8e4c7fdba586d13f1b0f421ab906eeebd",
    );
    expect(d.bindingOf(cid)).toBe(
      "d09129fb5961dc61a181cdfaa2c6588396465ebbdb2c45d79b3fae0b9ad71955",
    );
  });

  it("ids, commitments and locators", () => {
    expect(hex(d.communityId(hex(secret), fill(0x11)))).toBe(
      "2b790bd59df98bdc52092b74ebd6933a89ef8eaeecc9030861cbdeae7c814c46",
    );
    expect(d.epochCommitment(2, secret)).toBe(
      "3e6d6a3c9973c16d1ca7c5602d36979927c55c21a7e2c840f883af3f047e80a4",
    );
    expect(d.recipientLocator(hex(secret), hex(fill(0x11)), id, 3)).toBe(
      "342deb400e191f0f52c81f27600934552550beb85aa9bf169f02d0e7f826cf74",
    );
  });

  it("edition hashes", () => {
    const e = {
      eid: hex(fill(0x11)),
      version: 2,
      prev: hex(fill(0x22)),
      content: '{"name":"Mods"}',
    };
    expect(editionHash(e)).toBe("3c1d4111bff28cea4c1f237dcce34efbc227db6e304cdd1146e1413657972475");
    expect(editionHash(e, hex(fill(0x33)))).toBe(
      "462cc81a6f74622e5ff660ab3efcc007527c8d108e8242942f7ba7787a27d0ed",
    );
  });
});
