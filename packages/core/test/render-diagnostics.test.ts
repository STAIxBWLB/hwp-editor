import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { isHwpEngineError } from "../src/errors.js";
import type { PageImage } from "../src/engine.js";
import {
  parseRenderReport,
  RENDER_DIAGNOSTICS_MIN_VERSION,
  RENDER_DIAGNOSTICS_NEXT_STEP,
  renderDiagnosticsFrom,
  renderDiagnosticsVersionSupported,
} from "../src/render-diagnostics.js";

/**
 * A report as the released ahwp 2.7.0 wrote it: one composed page, one
 * substituted font. Fixtures stay byte-shaped like the engine's own output so
 * a field this reader starts requiring shows up here as a refusal.
 */
const REPORT = JSON.parse(
  readFileSync(new URL("./fixtures/render-report-v1.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

const clone = (): Record<string, unknown> => JSON.parse(JSON.stringify(REPORT)) as Record<string, unknown>;

const PAGE: PageImage = {
  page: 1,
  width: 794,
  height: 1123,
  dpi: 96,
  format: "png",
  data: new Uint8Array([1, 2, 3]),
};

describe("parseRenderReport", () => {
  it("reads the report ahwp 2.7.0 writes without dropping a field it publishes", () => {
    expect(parseRenderReport(REPORT)).toEqual(REPORT);
  });

  it("refuses a report that is not an object, or whose contract is another one", () => {
    expect(() => parseRenderReport(null)).toThrow(/report must be an object/);
    const other = clone();
    other.contract = "hwp-render-report-v2";
    expect(() => parseRenderReport(other)).toThrow(/contract must be hwp-render-report-v1/);
  });

  it("refuses a schema outside 1.x", () => {
    for (const schema of ["2.0", "1", "1.0.1", 1]) {
      const report = clone();
      report.schema_version = schema;
      expect(() => parseRenderReport(report)).toThrow(/schema_version must be 1\.x/);
    }
  });

  it("refuses a page selection that cannot belong to the document it describes", () => {
    const zero = clone();
    zero.total_pages = 0;
    expect(() => parseRenderReport(zero)).toThrow(/total_pages must be positive/);

    const empty = clone();
    empty.selected_pages = [];
    expect(() => parseRenderReport(empty)).toThrow(/selected_pages must be a nonempty array/);

    const beyond = clone();
    beyond.selected_pages = [2];
    expect(() => parseRenderReport(beyond)).toThrow(/unique pages within total_pages/);

    const repeated = clone();
    repeated.total_pages = 2;
    repeated.selected_pages = [1, 1];
    expect(() => parseRenderReport(repeated)).toThrow(/unique pages within total_pages/);
  });

  it("refuses each unreadable field at the field it names", () => {
    const input = clone();
    (input.input as Record<string, unknown>).sha256 = "xyz";
    expect(() => parseRenderReport(input)).toThrow(/report\.input\.sha256 must be a lowercase SHA-256 hex digest/);

    const dpi = clone();
    dpi.dpi = 0;
    expect(() => parseRenderReport(dpi)).toThrow(/report\.dpi must be a positive finite number/);

    const coverage = clone();
    delete coverage.font_coverage;
    expect(() => parseRenderReport(coverage)).toThrow(/report\.font_coverage must be an object/);

    const font = clone();
    (((font.fonts as unknown[])[0] as Record<string, unknown>)).outcome = 7;
    expect(() => parseRenderReport(font)).toThrow(/report\.fonts\[0\]\.outcome must be a nonempty string/);

    const issue = clone();
    (((issue.issues as unknown[])[0] as Record<string, unknown>)).count = -1;
    expect(() => parseRenderReport(issue)).toThrow(/report\.issues\[0\]\.count must be a nonnegative integer/);

    const sample = clone();
    (((sample.issues as unknown[])[0] as Record<string, unknown>)).sample_sha256 = ["nope"];
    expect(() => parseRenderReport(sample)).toThrow(/report\.issues\[0\]\.sample_sha256\[0\] must be a lowercase SHA-256 hex digest/);

    const complete = clone();
    complete.complete = "yes";
    expect(() => parseRenderReport(complete)).toThrow(/report\.complete must be a boolean/);

    const counts = clone();
    counts.issue_count = 1.5;
    expect(() => parseRenderReport(counts)).toThrow(/report\.issue_count must be a nonnegative integer/);

    const info = clone();
    delete info.info;
    expect(() => parseRenderReport(info)).toThrow(/report\.info must be an array/);
  });

  it("requires the fields the schema requires, and reads null as the engine's own ''not resolved''", () => {
    // `hwp-render-report-v1` lists all three resolved font fields and both
    // sampling fields as required, and writes an unresolved face as null
    // rather than dropping the key. An absent key is therefore a host that did
    // not send the field, which must not read as a font it could not resolve.
    for (const key of ["resolved_family_sha256", "resolved_sha256", "resolved_face_index"]) {
      const gone = clone();
      delete (((gone.fonts as unknown[])[0] as Record<string, unknown>))[key];
      expect(() => parseRenderReport(gone), key)
        .toThrow(new RegExp(`report\\.fonts\\[0\\]\\.${key} is required by hwp-render-report-v1`));
    }
    for (const key of ["sample_sha256", "samples_complete"]) {
      const gone = clone();
      delete (((gone.issues as unknown[])[0] as Record<string, unknown>))[key];
      expect(() => parseRenderReport(gone), key)
        .toThrow(new RegExp(`report\\.issues\\[0\\]\\.${key} is required by hwp-render-report-v1`));
    }

    const resolved = clone();
    const font = (resolved.fonts as unknown[])[0] as Record<string, unknown>;
    font.resolved_family_sha256 = null;
    font.resolved_sha256 = null;
    font.resolved_face_index = null;
    // Accepted, and published as the null the engine wrote: a reader that
    // checks `resolved_sha256 === null` must see the unresolved face.
    expect((parseRenderReport(resolved).fonts[0] as Record<string, unknown>).resolved_sha256).toBeNull();

    const mistyped = clone();
    (mistyped.fonts as unknown[])[0] = {
      ...((mistyped.fonts as unknown[])[0] as Record<string, unknown>),
      resolved_family_sha256: "xyz",
      resolved_face_index: -1,
    };
    expect(() => parseRenderReport(mistyped)).toThrow(/report\.fonts\[0\]\.resolved_family_sha256 must be a lowercase SHA-256 hex digest/);

    const face = clone();
    (((face.fonts as unknown[])[0] as Record<string, unknown>)).resolved_face_index = -1;
    expect(() => parseRenderReport(face)).toThrow(/report\.fonts\[0\]\.resolved_face_index must be a nonnegative integer/);

    const flagless = clone();
    (((flagless.issues as unknown[])[0] as Record<string, unknown>)).samples_complete = "yes";
    expect(() => parseRenderReport(flagless)).toThrow(/report\.issues\[0\]\.samples_complete must be a boolean/);

    // An empty sampling list is the engine's "it sampled none", not a refusal.
    const unsampled = clone();
    (((unsampled.issues as unknown[])[0] as Record<string, unknown>)).sample_sha256 = [];
    expect(parseRenderReport(unsampled).issues[0]!.sample_sha256).toEqual([]);
  });

  it("carries the pinned next step on the engine error, so a caller can act on it", () => {
    const broken = clone();
    broken.contract = "other";
    const error = (() => {
      try {
        parseRenderReport(broken);
        return null;
      } catch (cause) {
        return cause;
      }
    })();
    expect(isHwpEngineError(error) && error.code).toBe("failed");
    expect((error as Error).message).toContain(RENDER_DIAGNOSTICS_NEXT_STEP);
  });
});

describe("the render diagnostics version floor", () => {
  it("admits stable releases at or above 2.7.0, with a build suffix allowed", () => {
    for (const version of ["2.7.0", "2.7.1", "2.8.0", "2.10.0", "3.0.0", "2.7.0+build.5"]) {
      expect(renderDiagnosticsVersionSupported(version), version).toBe(true);
    }
  });

  it("refuses an older release, a pre-release, and anything that is not a full version", () => {
    for (const version of ["2.6.9", "2.0.0", "1.99.99", "2.7.0-rc.1", "2.7.0-", "v2.7.0", "2.7", "2", "2.7.0.1", "", "latest"]) {
      expect(renderDiagnosticsVersionSupported(version), version).toBe(false);
    }
    expect(RENDER_DIAGNOSTICS_MIN_VERSION).toBe("2.7.0");
  });
});

describe("renderDiagnosticsFrom", () => {
  it("hands back the same pages with the validated report under version 1", () => {
    const pages = [PAGE];
    const answered = renderDiagnosticsFrom(pages, { version: 1, report: REPORT });
    expect(answered.version).toBe(1);
    // The caller's own page array, not a re-decoded copy: the images a host
    // returned are the ones the caller asks about the report.
    expect(answered.pages).toBe(pages);
    expect(answered.report).toEqual(REPORT);
  });

  it("refuses a host that returned no diagnostics at all", () => {
    const error = (() => {
      try {
        renderDiagnosticsFrom([PAGE], undefined);
        return null;
      } catch (cause) {
        return cause;
      }
    })();
    expect(isHwpEngineError(error) && error.code).toBe("unavailable");
    expect((error as Error).message).toContain(RENDER_DIAGNOSTICS_MIN_VERSION);
  });

  it("refuses a diagnostics version this client cannot read, naming the version", () => {
    const error = (() => {
      try {
        renderDiagnosticsFrom([PAGE], { version: 2, report: REPORT });
        return null;
      } catch (cause) {
        return cause;
      }
    })();
    expect(isHwpEngineError(error) && error.code).toBe("unavailable");
    expect((error as Error).message).toContain("version 2");
  });

  it("validates the report it was handed rather than trusting the version alone", () => {
    expect(() => renderDiagnosticsFrom([PAGE], { version: 1, report: { contract: "other" } }))
      .toThrow(/contract must be hwp-render-report-v1/);
  });

  it("refuses a report that describes another render than the pages returned", () => {
    // A well-formed report of a two-page render, handed to a caller that asked
    // for one page: publishing its findings beside this image would attribute
    // another render's substitutions to it.
    const twoPages = clone();
    twoPages.total_pages = 2;
    twoPages.selected_pages = [1, 2];
    expect(() => renderDiagnosticsFrom([PAGE], { version: 1, report: twoPages }))
      .toThrow(/report\.selected_pages names page 2, which the host returned no image for/);

    const firstOfTwo = clone();
    firstOfTwo.total_pages = 2;
    expect(() => renderDiagnosticsFrom([PAGE, { ...PAGE, page: 2 }], { version: 1, report: firstOfTwo }))
      .toThrow(/the host returned page 2, which report\.selected_pages does not name/);

    const jpeg = clone();
    jpeg.format = "jpeg";
    expect(() => renderDiagnosticsFrom([PAGE], { version: 1, report: jpeg }))
      .toThrow(/report\.format is "jpeg", but the returned page 1 has format "png"/);

    const dpi = clone();
    dpi.dpi = 300;
    expect(() => renderDiagnosticsFrom([PAGE], { version: 1, report: dpi }))
      .toThrow(/report\.dpi is 300, but the returned page 1 is 96 dpi/);
  });

  it("reads the resolution the engine reports for the dpi it was asked for", () => {
    // agent-hwp validates and serializes dpi as f32, so a request for
    // 96.000001 comes back as 96 in its report while the request's double
    // stays on the page image: the engine rounding its own answer is not
    // another render, and refusing it fails a caller whose render succeeded.
    expect(renderDiagnosticsFrom([{ ...PAGE, dpi: 96.000001 }], { version: 1, report: REPORT }).report.dpi)
      .toBe(96);

    // The same comparison still separates resolutions: one f32 step at 96 is
    // 7.6e-6, so 96.00001 is a different resolution. A tolerance wide enough
    // to swallow the engine's rounding would read this as the same one.
    expect(() => renderDiagnosticsFrom([{ ...PAGE, dpi: 96.00001 }], { version: 1, report: REPORT }))
      .toThrow(/report\.dpi is 96, but the returned page 1 is 96\.00001 dpi/);
  });
});
