/**
 * Recordings and screenshots on cards, stored in Formstr Drive and streamed
 * from Blossom. No recording bytes travel over the home-node relay: the home
 * node uploads directly to Blossom, and each device streams the encrypted file
 * with Range requests (see mediaStream.ts).
 */
import type { FileMetadata } from "@formstr/agent/services/drive";
import * as driveService from "@formstr/agent/services/drive/service";

import { karmRequest } from "./agentStore";
import type { CardMedia, DriveFileRef } from "./boards";
import { allowDrive, revokeDrive } from "./driveLogin";
import { openDriveMedia, type MediaPlayback } from "./mediaStream";

/** Remember on the card's comment that this recording is now in Drive. */
export function attachCardMedia(
  projectId: string,
  cardId: string,
  commentId: string,
  media: CardMedia,
): Promise<unknown> {
  return karmRequest("board/media/attach", { projectId, cardId, commentId, media });
}

/**
 * Have the computer upload a local recording straight to the chosen Blossom
 * server as Formstr Drive does. This device only lends its Drive login for
 * that one upload; the recording's bytes never cross the relay.
 */
export async function uploadCardMedia(
  projectId: string,
  cardId: string,
  commentId: string,
  media: CardMedia,
  server: string,
  name?: string,
): Promise<DriveFileRef> {
  if (!media.path) throw new Error("This recording isn't on the computer any more.");
  const grant = crypto.randomUUID();
  allowDrive(grant, false);
  try {
    const res = await karmRequest<{ drive: DriveFileRef }>("board/media/upload", {
      projectId,
      cardId,
      commentId,
      path: media.path,
      server,
      ...(name?.trim() ? { name: name.trim() } : {}),
      grant,
    });
    if (!res?.drive) throw new Error("The computer didn't return the saved recording.");
    await attachCardMedia(projectId, cardId, commentId, { ...media, drive: res.drive });
    return res.drive;
  } finally {
    revokeDrive(grant);
  }
}

/** A recording saved in Formstr Drive, streaming (or downloaded) for inline playback. */
export async function openCardMedia(media: CardMedia): Promise<MediaPlayback> {
  const drive = media.drive;
  if (!drive) throw new Error("There's no Drive copy of this recording yet.");
  if (drive.blobHash && drive.chunkSize) return openDriveMedia(drive, media.kind);
  if (!drive.hash) throw new Error("This Drive copy can't be played here. Save it to Drive again.");
  // Older app-shaped files: decrypt through the existing Drive helper.
  const bytes = await driveService.downloadFile({
    ...drive,
    hash: drive.hash,
  } as FileMetadata);
  return {
    url: URL.createObjectURL(
      new Blob([bytes as BlobPart], {
        type: media.mime || drive.type || "application/octet-stream",
      }),
    ),
    release: () => {},
  };
}
