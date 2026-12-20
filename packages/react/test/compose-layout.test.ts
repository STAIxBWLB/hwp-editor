// @vitest-environment node
/** #271 AC2. Set HWP_EDITOR_AHWP_27_BIN to the released baseline beside the current ahwp. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  composeSpecForVersion, documentSpecFromComponents, parseRenderLayouts, segmentIdPath,
  STARTER_COMPONENTS, type DocumentSpecV2,
} from "@hwp-editor/core";
import { memoDraft, resolveDraft } from "../src/memo-draft.js";
import { buildDocumentSpec, COMPOSE_PRESETS } from "../src/presets.js";

const baseline = process.env.HWP_EDITOR_AHWP_27_BIN;
const current = process.env.HWP_EDITOR_BIN?.trim() || process.env.HWP_CLI?.trim() || "ahwp";

function command(bin: string, args: string[]): string {
  return execFileSync(bin, args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000, killSignal: "SIGKILL",
  });
}

function layout(bin: string, spec: DocumentSpecV2) {
  const dir = mkdtempSync(join(tmpdir(), "compose-layout-"));
  try {
    const input = join(dir, "spec.json");
    const output = join(dir, "document.hwpx");
    const geometry = join(dir, "layout.json");
    writeFileSync(input, JSON.stringify(spec));
    command(bin, ["compose", input, "-o", output, "--report"]);
    command(bin, ["render", output, "--pages", "all", "-o", join(dir, "page.svg"), "--layout-json", geometry]);
    return parseRenderLayouts(readFileSync(geometry, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!baseline)("compose layout on released ahwp 2.7.0 and 2.8.0", () => {
  beforeAll(() => {
    expect(command(baseline!, ["--version"]).trim()).toBe("ahwp 2.7.0");
    expect(command(current, ["--version"]).trim()).toBe("ahwp 2.8.0");
  });

  const samples = [
    ...COMPOSE_PRESETS.map(preset => ({
      name: `quick ${preset}`,
      spec: buildDocumentSpec(preset, { title: "운영 계획", author: "", body: "# 개요\n\n운영 목표\n\n# 일정\n\n진행 순서" }),
    })),
    ...STARTER_COMPONENTS.map(component => ({
      name: `starter ${component.name}`, spec: documentSpecFromComponents([component]),
    })),
    { name: "P0 memo", spec: resolveDraft(memoDraft(true)).spec },
  ];

  it.each(samples)("keeps page count and positions within 1 mm for $name", ({ spec }) => {
    const before = layout(baseline!, spec);
    const after = layout(current, composeSpecForVersion(spec, "2.8.0"));
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [page, expected] of before) {
      const actual = after.get(page)!;
      expect(expected.truncated || actual.truncated).toBe(false);
      expect(expected.rows.some(row => row.box !== null)).toBe(true);
      expect(actual.rows).toHaveLength(expected.rows.length);
      for (const [i, row] of expected.rows.entries()) {
        const next = actual.rows[i]!;
        const where = `page ${page}, row ${i}`;
        // The document hash in a segment id can change between engine releases.
        expect(segmentIdPath(next.id), where).toEqual(segmentIdPath(row.id));
        expect(next.kind, where).toBe(row.kind);
        expect(next.source_chars, where).toEqual(row.source_chars);
        if (!row.box || !next.box) {
          expect(next.box, where).toEqual(row.box);
          continue;
        }
        for (const key of ["x0", "y0", "x1", "y1"] as const) {
          const mm = Math.abs(next.box[key] - row.box[key]) * 25.4 / 72;
          expect(mm, `${where}, ${key} displacement in mm`).toBeLessThanOrEqual(1);
        }
      }
    }
  }, 125_000);
});
