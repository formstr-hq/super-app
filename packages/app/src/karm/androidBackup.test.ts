import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const mainDir = resolve(process.cwd(), "android/app/src/main");
const file = (path: string) => resolve(mainDir, path);
const read = (path: string) => readFileSync(file(path), "utf8");

describe("Android backups", () => {
  it("never carries the device transport key into a restored backup", () => {
    const manifest = read("AndroidManifest.xml");
    expect(manifest).toMatch(/android:allowBackup="false"/);
    expect(manifest).toMatch(/android:fullBackupContent="@xml\/backup_rules"/);
    expect(manifest).toMatch(/android:dataExtractionRules="@xml\/data_extraction_rules"/);

    const backupRules = read("res/xml/backup_rules.xml");
    expect(backupRules).toMatch(/<exclude\s+domain="root"\s+path="app_webview\/?"\s*\/>/);

    const extractionRules = read("res/xml/data_extraction_rules.xml");
    expect(extractionRules).toMatch(/<cloud-backup>[\s\S]*app_webview\/?[\s\S]*<\/cloud-backup>/);
    expect(extractionRules).toMatch(
      /<device-transfer>[\s\S]*app_webview\/?[\s\S]*<\/device-transfer>/,
    );

    // Sanity check: these files are source rules, not generated build output.
    expect(existsSync(file("res/xml/backup_rules.xml"))).toBe(true);
  });
});
