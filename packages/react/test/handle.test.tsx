/**
 * Host driving surface: the imperative `HwpEditorHandle`, the
 * `onReady`/`onError` callback pair, the forcing `readOnly` prop, and undo's
 * validation refresh (BUG-02).
 *
 * These tests run at the DEFAULT locale (`en`) — unlike editor.test.tsx,
 * which pins `locale="ko"` for its pre-i18n selectors. Chrome strings are
 * read from the `en` table rather than hardcoded so a copy change moves the
 * selector with it. As of 03-04 the panel and canvas selectors are `en` too;
 * the remaining Korean literals here are DOCUMENT content from the fixture
 * envelope ("1. 회의록"), which no locale changes.
 *
 * Host callbacks are NON-REACTIVE by contract: `onReady`, `onError`,
 * `onChange` and `onDirtyChange` never appear in a dependency array inside
 * HwpEditor.tsx, so a host may pass inline arrows without turning its own
 * re-renders into engine round trips (API-02). Every other callback test here
 * passes a `vi.fn()` whose identity never changes and therefore cannot see
 * that regression; `describe("host callback identity")` is its regression net.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, Suspense, useLayoutEffect, useState } from "react";
import type { RefObject } from "react";
import type { CatEnvelope, DocumentHandle } from "@hwp-editor/core";
import { HwpEngineError } from "@hwp-editor/core";
import { HwpEditor } from "../src/HwpEditor.js";
import type { HwpEditorHandle } from "../src/HwpEditor.js";
import { en, ko } from "../src/messages.js";
import { COMPOSE_PRESETS } from "../src/presets.js";
import { clientYForPara, createMockEngine, makeEnvelope } from "./mock-engine.js";

afterEach(cleanup);

const file: DocumentHandle = {
  name: "minutes.hwpx",
  data: new TextEncoder().encode("original"),
};

const other: DocumentHandle = {
  name: "plan.hwpx",
  data: new TextEncoder().encode("other"),
};

beforeAll(() => {
  // jsdom reports zero-size boxes; give pages the render's 595x842 rect.
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.classList.contains("hwped-page")) {
      return {
        top: 0, left: 0, right: 595, bottom: 842, width: 595, height: 842,
        x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect;
    }
    return {
      top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  };
});

const pending = (count: number): string =>
  en["toolbar.pendingEdits"]({ count });

/** Click the heading, type a replacement, queue the op. */
async function queueReplace(envelope: CatEnvelope = makeEnvelope()): Promise<void> {
  const page = await screen.findByRole("button", { name: "Page 1" });
  fireEvent.click(page, { clientY: clientYForPara(envelope, 0) });
  await screen.findByText("1. 회의록");
  fireEvent.change(screen.getByLabelText("Replace text"), {
    target: { value: "2. 회의록" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Replace" }));
  await screen.findByText(pending(1));
}

function handle(ref: RefObject<HwpEditorHandle | null>): HwpEditorHandle {
  const value = ref.current;
  if (value === null) throw new Error("handle not attached");
  return value;
}

describe("HwpEditorHandle", () => {
  it("exposes exactly apply, revert, refresh and openCompose", async () => {
    const ref = createRef<HwpEditorHandle>();
    render(<HwpEditor ref={ref} engine={createMockEngine()} file={file} />);
    await screen.findByRole("button", { name: "Page 1" });

    expect(Object.keys(handle(ref)).sort()).toEqual([
      "apply",
      "openCompose",
      "refresh",
      "revert",
    ]);
  });

  it("resolves apply() as a quiet no-op when nothing is queued", async () => {
    const engine = createMockEngine();
    const ref = createRef<HwpEditorHandle>();
    render(<HwpEditor ref={ref} engine={engine} file={file} />);
    await screen.findByRole("button", { name: "Page 1" });

    await act(async () => {
      await handle(ref).apply();
    });
    expect(engine.calls.edit).toHaveLength(0);
  });

  it("resolves revert() as a quiet no-op when the snapshot stack is empty", async () => {
    const engine = createMockEngine();
    const ref = createRef<HwpEditorHandle>();
    render(<HwpEditor ref={ref} engine={engine} file={file} />);
    await screen.findByRole("button", { name: "Page 1" });
    const readsBefore = engine.calls.read.length;

    await act(async () => {
      await handle(ref).revert();
    });
    expect(engine.calls.read).toHaveLength(readsBefore);
  });

  it("opens the compose dialog from openCompose() and returns undefined", async () => {
    const ref = createRef<HwpEditorHandle>();
    render(<HwpEditor ref={ref} engine={createMockEngine()} file={file} />);
    await screen.findByRole("button", { name: "Page 1" });

    let result: void | undefined;
    act(() => {
      result = handle(ref).openCompose();
    });
    expect(result).toBeUndefined();
    await screen.findByRole("dialog");
  });

  it("refuses a second apply() while one is in flight", async () => {
    const engine = createMockEngine();
    let edits = 0;
    let release!: (document: DocumentHandle) => void;
    engine.edit = () => {
      edits += 1;
      return new Promise<DocumentHandle>((resolve) => {
        release = resolve;
      });
    };
    const ref = createRef<HwpEditorHandle>();
    render(<HwpEditor ref={ref} engine={engine} file={file} />);
    await queueReplace();

    let inFlight!: Promise<void>;
    act(() => {
      inFlight = handle(ref).apply();
    });
    await act(async () => {
      await handle(ref).apply();
    });
    expect(edits).toBe(1);

    await act(async () => {
      release({ name: "edited-1.hwpx", data: new TextEncoder().encode("x") });
      await inFlight;
    });
    expect(edits).toBe(1);
  });
});

describe("onReady", () => {
  it("fires once with the loaded document after read and render resolve", async () => {
    const onReady = vi.fn();
    render(<HwpEditor engine={createMockEngine()} file={file} onReady={onReady} />);
    await screen.findByRole("button", { name: "Page 1" });

    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledWith(file);
  });

  it("fires again when the file prop changes", async () => {
    const onReady = vi.fn();
    const engine = createMockEngine();
    const { rerender } = render(
      <HwpEditor engine={engine} file={file} onReady={onReady} />,
    );
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));

    rerender(<HwpEditor engine={engine} file={other} onReady={onReady} />);
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));
    expect(onReady).toHaveBeenLastCalledWith(other);
  });

  it("delivers nothing from a load that ends right after the commit of the next file or editor", async () => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    for (const next of [other, null]) for (const fails of [false, true]) for (const keyed of [false, true]) {
      const engine = createMockEngine();
      const pages = engine.render.bind(engine);
      let settle!: () => void;
      const started = vi.fn();
      engine.render = (...args) => {
        if (args[0] !== file) return pages(...args);
        started();
        return new Promise((resolve, reject) => { settle = () => { if (fails) reject(new Error("old load")); else void pages(...args).then(resolve, reject); }; });
      };
      const onReady = vi.fn(), onError = vi.fn(), settled = vi.fn();
      let show!: (file: DocumentHandle | null) => void;
      const Host = () => {
        const [current, setCurrent] = useState<DocumentHandle | null>(file);
        show = setCurrent;
        // Ends the old load in the commit, before the passive effects that cancel it.
        useLayoutEffect(() => { if (current !== file) { settle(); settled(); } }, [current]);
        return <HwpEditor key={keyed ? current?.name ?? "none" : undefined} engine={engine} file={current} onReady={ready => onReady(current, ready)} onError={error => onError(current, error)} />;
      };
      render(<Host />);
      await waitFor(() => expect(started).toHaveBeenCalled());
      // act() would run the passive effects before the promise, which a browser does not.
      env.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        show(next);
        await vi.waitFor(() => expect(settled).toHaveBeenCalled());
        await new Promise(done => setTimeout(done, 100));
      } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
      expect(onReady.mock.calls).toEqual(next === null ? [] : [[next, next]]);
      expect(onError).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("never fires for file={null}", async () => {
    const onReady = vi.fn();
    render(<HwpEditor engine={createMockEngine()} file={null} onReady={onReady} />);
    await screen.findByText(en["canvas.empty"]);

    expect(onReady).not.toHaveBeenCalled();
  });

  it("never fires when the load is cancelled by unmount", async () => {
    const onReady = vi.fn();
    const engine = createMockEngine();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    engine.read = async () => {
      await gate;
      return makeEnvelope();
    };
    const { unmount } = render(
      <HwpEditor engine={engine} file={file} onReady={onReady} />,
    );
    await waitFor(() => expect(engine.calls.render).toBe(1));
    unmount();

    await act(async () => {
      release();
      await gate;
    });
    expect(onReady).not.toHaveBeenCalled();
  });
});

describe("host callback identity", () => {
  /**
   * Let every already-scheduled effect, microtask and load pipeline settle.
   * A re-render that (wrongly) re-fires the load effect needs a full
   * capabilities → Promise.all round trip to bump the call counts, so a bare
   * microtask flush would let the regression through.
   */
  const settle = (): Promise<void> =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  it("does not reload the document for a new inline onReady arrow", async () => {
    const engine = createMockEngine();
    const ready = vi.fn();
    const { rerender } = render(
      <HwpEditor engine={engine} file={file} onReady={(d) => ready(d)} />,
    );
    await waitFor(() => expect(ready).toHaveBeenCalledTimes(1));

    // Same engine, same file, brand-new arrow: the ordinary host idiom.
    rerender(<HwpEditor engine={engine} file={file} onReady={(d) => ready(d)} />);
    await settle();

    expect(ready).toHaveBeenCalledTimes(1);
    expect(engine.calls.read).toHaveLength(1);
  });

  it("does not reload the document for a new inline onError arrow alone", async () => {
    const engine = createMockEngine();
    const { rerender } = render(
      <HwpEditor engine={engine} file={file} onError={() => {}} />,
    );
    await screen.findByRole("button", { name: "Page 1" });

    rerender(<HwpEditor engine={engine} file={file} onError={() => {}} />);
    await settle();

    expect(engine.calls.read).toHaveLength(1);
    expect(engine.calls.render).toBe(1);
  });

  it("delivers a mid-load completion to the replacement, not the mount-time identity", async () => {
    const engine = createMockEngine();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    engine.read = async () => {
      await gate;
      return makeEnvelope();
    };
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(
      <HwpEditor engine={engine} file={file} onReady={(d) => first(d)} />,
    );
    await waitFor(() => expect(engine.calls.render).toBe(1));

    // Swap the handler while the read is still gated, then let it finish.
    rerender(<HwpEditor engine={engine} file={file} onReady={(d) => second(d)} />);
    await act(async () => {
      release();
      await gate;
    });

    // Freeze-at-mount would call `first` here and pass every count assertion.
    expect(first).not.toHaveBeenCalled();
    await waitFor(() => expect(second).toHaveBeenCalledTimes(1));
    expect(second).toHaveBeenCalledWith(file);
  });

  it("does not re-emit onDirtyChange for a new inline arrow with no dirty change", async () => {
    const engine = createMockEngine();
    const dirty = vi.fn();
    const { rerender } = render(
      <HwpEditor engine={engine} file={file} onDirtyChange={(d) => dirty(d)} />,
    );
    await screen.findByRole("button", { name: "Page 1" });
    const before = dirty.mock.calls.length;

    rerender(
      <HwpEditor engine={engine} file={file} onDirtyChange={(d) => dirty(d)} />,
    );
    await settle();

    expect(dirty).toHaveBeenCalledTimes(before);
  });

  it("keeps the imperative handle identity across new inline host callbacks", async () => {
    const engine = createMockEngine();
    const ref = createRef<HwpEditorHandle>();
    const { rerender } = render(
      <HwpEditor
        ref={ref}
        engine={engine}
        file={file}
        onReady={() => {}}
        onError={() => {}}
        onChange={() => {}}
        onDirtyChange={() => {}}
      />,
    );
    // Capture AFTER the load: `editable` settles once capabilities resolve,
    // which legitimately re-creates applyPendingOps once.
    await screen.findByRole("button", { name: "Page 1" });
    const before = handle(ref);

    rerender(
      <HwpEditor
        ref={ref}
        engine={engine}
        file={file}
        onReady={() => {}}
        onError={() => {}}
        onChange={() => {}}
        onDirtyChange={() => {}}
      />,
    );

    // The single assertion proving no host callback reaches ANY dependency
    // array in HwpEditor.tsx.
    expect(handle(ref)).toBe(before);
  });
});

describe("onError", () => {
  it("fires with the caught value verbatim when the load fails", async () => {
    const boom = new HwpEngineError("timeout", "hwp render timed out after 60000ms");
    const engine = createMockEngine();
    engine.read = async () => {
      throw boom;
    };
    const onError = vi.fn();
    render(<HwpEditor engine={engine} file={file} onError={onError} />);

    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-error-kind")).toBe("timeout");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBe(boom);
  });

  it("fires with the caught value verbatim when apply fails", async () => {
    const boom = new HwpEngineError("protected", "document is a distribution copy");
    const engine = createMockEngine();
    engine.edit = async () => {
      throw boom;
    };
    const onError = vi.fn();
    render(<HwpEditor engine={engine} file={file} onError={onError} />);
    await queueReplace();

    fireEvent.click(screen.getByRole("button", { name: /^Apply \(/ }));
    await screen.findByRole("alert");
    expect(onError.mock.calls[0]?.[0]).toBe(boom);
  });

  it("localizes an unmatched replace without dropping what the host branches on (t14-g13)", async () => {
    // This is the one apply failure whose message the editor replaces, so it is
    // the one that could reach `onError` stripped of its code, status and
    // cause. The alert shows the table's sentence; the host still gets the
    // error it arrived as, which is what its own doc promises.
    const cause = new Error("ahwp edit failed (exit 3): edit refused: unmatched_replace");
    const boom = new HwpEngineError("failed", cause.message, { status: 400, cause, refusal: "unmatched_replace" });
    const engine = createMockEngine();
    engine.edit = async () => {
      throw boom;
    };
    const onError = vi.fn();
    render(<HwpEditor engine={engine} file={file} onError={onError} />);
    await queueReplace();

    fireEvent.click(screen.getByRole("button", { name: /^Apply \(/ }));
    const alerts = await screen.findAllByRole("alert");
    expect(alerts.map((alert) => alert.textContent ?? "").join(" ")).toContain(en["error.unmatchedReplace"]);
    expect(onError).toHaveBeenCalledTimes(1);
    const shown = onError.mock.calls[0]?.[0] as HwpEngineError;
    expect(shown).toBe(boom);
    expect(shown.code).toBe("failed");
    expect(shown.status).toBe(400);
    expect(shown.cause).toBe(cause);
  });

  describe.each(["en", "ko"] as const)("structured refusal Apply dispatch in %s (#119)", (locale) => {
    it.each([
      ["keep_together_unsupported", "error.keepTogetherUnsupported"],
      ["section_owner", "error.sectionOwner"],
      ["anchor_not_found", "error.anchorNotFound"],
      ["font_type_info", "error.fontTypeInfo"],
      ["preservation_loss", "error.preservationLoss"],
      ["unapplied_requests", "error.unappliedRequests"],
      ["no_applicable_edits", "error.noApplicableEdits"],
      ["raw_backed_edit", "error.rawBackedEdit"],
      ["unclassified_refusal", "error.unclassifiedRefusal"],
    ] as const)("shows %s and preserves the host error", async (refusal, key) => {
      const messages = locale === "en" ? en : ko;
      const cause = new Error("the engine report named this refusal");
      const boom = new HwpEngineError("failed", "prose contains no trustworthy classification", {
        refusal, status: 422, cause,
      });
      const engine = createMockEngine();
      engine.edit = async () => { throw boom; };
      const onError = vi.fn();
      render(<HwpEditor locale={locale} engine={engine} file={file} onError={onError} />);
      const page = await screen.findByRole("button", { name: messages["page.label"]({ page: 1 }) });
      fireEvent.click(page, { clientY: clientYForPara(makeEnvelope(), 0) });
      await screen.findByText("1. 회의록");
      fireEvent.change(screen.getByLabelText(messages["segment.replaceLabel"]), { target: { value: "2. 회의록" } });
      fireEvent.click(screen.getByRole("button", { name: messages["segment.replaceSubmit"] }));
      await screen.findByText(messages["toolbar.pendingEdits"]({ count: 1 }));
      fireEvent.click(screen.getByRole("button", { name: messages["toolbar.applyWithCount"]({ count: 1 }) }));
      const alerts = await screen.findAllByRole("alert");
      expect(alerts.map((alert) => alert.textContent ?? "").join(" ")).toContain(messages[key]);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]?.[0]).toBe(boom);
      expect(boom.refusal).toBe(refusal);
      expect(boom.status).toBe(422);
      expect(boom.cause).toBe(cause);
    });
  });

  describe.each(["en", "ko"] as const)("insertion refusal Apply dispatch in %s (#119)", (locale) => {
    it.each([
      { kind: "unknown_style", style: "결재란 셀" },
      { kind: "invalid_definition" },
      { kind: "layout_overflow", blockMm: 240.5, insertionMm: 46.4 },
    ] as const)("localizes $kind and preserves the original host error", async (insertion) => {
      const messages = locale === "en" ? en : ko;
      const expected = insertion.kind === "unknown_style"
        ? messages["components.unknownStyle"]({ style: insertion.style })
        : insertion.kind === "layout_overflow"
          ? messages["components.tooWide"]({ width: "240.5 mm", available: "46.4 mm" })
          : messages["components.invalidDefinition"];
      const cause = new Error("the report supplied an insertion refusal");
      const boom = new HwpEngineError("failed", "untrusted marker text is not the localized cause", {
        insertion, status: 422, cause,
      });
      const engine = createMockEngine();
      engine.edit = async () => { throw boom; };
      const onError = vi.fn();
      render(<HwpEditor locale={locale} engine={engine} file={file} onError={onError} />);
      const page = await screen.findByRole("button", { name: messages["page.label"]({ page: 1 }) });
      fireEvent.click(page, { clientY: clientYForPara(makeEnvelope(), 0) });
      await screen.findByText("1. 회의록");
      fireEvent.change(screen.getByLabelText(messages["segment.replaceLabel"]), { target: { value: "2. 회의록" } });
      fireEvent.click(screen.getByRole("button", { name: messages["segment.replaceSubmit"] }));
      await screen.findByText(messages["toolbar.pendingEdits"]({ count: 1 }));
      fireEvent.click(screen.getByRole("button", { name: messages["toolbar.applyWithCount"]({ count: 1 }) }));
      const alerts = await screen.findAllByRole("alert");
      expect(alerts.map((alert) => alert.textContent ?? "").join(" ")).toContain(expected);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]?.[0]).toBe(boom);
      expect(boom.insertion).toEqual(insertion);
      expect(boom.cause).toBe(cause);
      expect(boom.status).toBe(422);
    });
  });

  it.each(["en", "ko"] as const)("localizes output-validation apply failures in %s and keeps the host error (#171)", async (locale) => {
    const messages = locale === "en" ? en : ko;
    const boom = new HwpEngineError("failed", "ahwp edit failed (exit 1): edit refused: output_validation", {
      refusal: "output_validation", status: 422,
    });
    const engine = createMockEngine();
    engine.edit = async () => { throw boom; };
    const onError = vi.fn();
    render(<HwpEditor locale={locale} engine={engine} file={file} onError={onError} />);
    const page = await screen.findByRole("button", { name: messages["page.label"]({ page: 1 }) });
    fireEvent.click(page, { clientY: clientYForPara(makeEnvelope(), 0) });
    await screen.findByText("1. 회의록");
    fireEvent.change(screen.getByLabelText(messages["segment.replaceLabel"]), { target: { value: "2. 회의록" } });
    fireEvent.click(screen.getByRole("button", { name: messages["segment.replaceSubmit"] }));
    await screen.findByText(messages["toolbar.pendingEdits"]({ count: 1 }));
    fireEvent.click(screen.getByRole("button", { name: messages["toolbar.applyWithCount"]({ count: 1 }) }));
    const alerts = await screen.findAllByRole("alert");
    expect(alerts.map((alert) => alert.textContent ?? "").join(" ")).toContain(messages["error.outputValidation"]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBe(boom);
  });

  it("fires with the caught value verbatim when revert fails", async () => {
    const boom = new HwpEngineError("failed", "hwp cat failed");
    const engine = createMockEngine();
    const onError = vi.fn();
    const ref = createRef<HwpEditorHandle>();
    render(<HwpEditor ref={ref} engine={engine} file={file} onError={onError} />);
    await queueReplace();
    await act(async () => {
      await handle(ref).apply();
    });
    await screen.findByText(pending(0));

    engine.read = async () => {
      throw boom;
    };
    await act(async () => {
      await handle(ref).revert();
    });
    await screen.findByRole("alert");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBe(boom);
  });

  it("rejects refresh(), fires onError and still shows the alert", async () => {
    const boom = new HwpEngineError("unavailable", "hwp binary not found: hwp");
    const engine = createMockEngine();
    const onError = vi.fn();
    const ref = createRef<HwpEditorHandle>();
    render(<HwpEditor ref={ref} engine={engine} file={file} onError={onError} />);
    await screen.findByRole("button", { name: "Page 1" });

    engine.read = async () => {
      throw boom;
    };
    await act(async () => {
      await expect(handle(ref).refresh()).rejects.toBe(boom);
    });

    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-error-kind")).toBe("unavailable");
    expect(onError.mock.calls[0]?.[0]).toBe(boom);
  });

  it("fires when opening a freshly composed document fails", async () => {
    const boom = new HwpEngineError("failed", "hwp cat failed");
    const engine = createMockEngine();
    engine.read = async () => {
      throw boom;
    };
    const onError = vi.fn();
    render(<HwpEditor engine={engine} file={null} onError={onError} />);

    fireEvent.click(screen.getByRole("button", { name: en["canvas.createCta"] }));
    const dialog = await screen.findByRole("dialog");
    // Submit by class, not by label: ComposePanel is not localized until
    // Task 3, and this test is about the post-compose open path.
    const submit = dialog.querySelector(".hwped-btn-primary");
    if (submit === null) throw new Error("no submit button");
    fireEvent.click(submit);

    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(onError.mock.calls[0]?.[0]).toBe(boom);
  });
});

describe("readOnly", () => {
  it("forces read-only over an editable engine and shows no reason suffix", async () => {
    const engine = createMockEngine();
    const ref = createRef<HwpEditorHandle>();
    render(<HwpEditor ref={ref} engine={engine} file={file} readOnly />);

    const notice = await screen.findByRole("note");
    expect(notice.textContent).toBe(en["toolbar.readOnly"]);
    expect(notice.getAttribute("title")).toBeNull();

    const page = await screen.findByRole("button", { name: "Page 1" });
    fireEvent.click(page, { clientY: clientYForPara(makeEnvelope(), 0) });
    await screen.findByText("1. 회의록");
    expect(screen.getByLabelText("Replace text")).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: /^Apply \(/ })).toHaveProperty(
      "disabled",
      true,
    );

    await act(async () => {
      await handle(ref).apply();
    });
    expect(engine.calls.edit).toHaveLength(0);
  });

  it("keeps the engine's reason as the suffix and as a hover title", async () => {
    const engine = createMockEngine({ editable: false, reason: "배포용 문서" });
    render(<HwpEditor engine={engine} file={file} />);

    const notice = await screen.findByRole("note");
    expect(notice.textContent).toBe(`${en["toolbar.readOnly"]}: 배포용 문서`);
    expect(notice.getAttribute("title")).toBe("배포용 문서");
  });
});

describe("undo re-validates the restored document (BUG-02)", () => {
  it("validates the restored document and updates the badge", async () => {
    const engine = createMockEngine();
    const ref = createRef<HwpEditorHandle>();
    render(<HwpEditor ref={ref} engine={engine} file={file} />);
    await queueReplace();
    await act(async () => {
      await handle(ref).apply();
    });
    await screen.findByText(en["validation.valid"]);

    engine.report = { valid: false, errors: [{ code: "E1", message: "broken" }] };
    await act(async () => {
      await handle(ref).revert();
    });

    await screen.findByText(en["validation.errors"]({ count: 1 }));
    expect(engine.calls.validated.at(-1)).toBe(file);
  });

  it("leaves the badge unchanged when the revert validate rejects", async () => {
    const engine = createMockEngine();
    const ref = createRef<HwpEditorHandle>();
    render(<HwpEditor ref={ref} engine={engine} file={file} />);
    await queueReplace();
    await act(async () => {
      await handle(ref).apply();
    });
    await screen.findByText(en["validation.valid"]);

    engine.validate = async () => {
      throw new Error("validator exploded");
    };
    await act(async () => {
      await handle(ref).revert();
    });

    expect(screen.getByText(en["validation.valid"])).toBeDefined();
  });
});

describe("ComposePanel localization", () => {
  /** Open the dialog from the empty state and submit it. */
  async function composeUntitled(locale: "en" | "ko"): Promise<void> {
    const cta = locale === "en" ? en["canvas.createCta"] : ko["canvas.createCta"];
    fireEvent.click(screen.getByRole("button", { name: cta }));
    await screen.findByRole("dialog");
    const submit = locale === "en" ? en["compose.submit"] : ko["compose.submit"];
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: submit }));
    });
  }

  it("renders the dialog and preset labels from the en table", async () => {
    render(<HwpEditor engine={createMockEngine()} file={null} />);
    fireEvent.click(screen.getByRole("button", { name: en["canvas.createCta"] }));

    const dialog = await screen.findByRole("dialog", { name: en["compose.title"] });
    expect(dialog.textContent).toContain(en["compose.docType"]);
    for (const key of COMPOSE_PRESETS) {
      expect(
        screen.getByRole("radio", { name: en[`presets.${key}`] }),
      ).toBeDefined();
    }
    expect(screen.getByPlaceholderText(en["compose.titlePlaceholder"])).toBeDefined();
  });

  it("names an untitled document with the en default stem", async () => {
    const engine = createMockEngine();
    render(<HwpEditor engine={engine} file={null} />);
    await composeUntitled("en");

    expect(engine.calls.compose[0]?.name).toBe(`${en["compose.defaultFileStem"]}.hwpx`);
    expect(engine.calls.compose[0]?.name).toBe("New document.hwpx");
  });

  it("names an untitled document with the ko default stem", async () => {
    const engine = createMockEngine();
    render(<HwpEditor locale="ko" engine={engine} file={null} />);
    await composeUntitled("ko");

    expect(engine.calls.compose[0]?.name).toBe("새 문서.hwpx");
  });

  it("still prefers a typed title over the default stem", async () => {
    const engine = createMockEngine();
    render(<HwpEditor engine={engine} file={null} />);
    fireEvent.click(screen.getByRole("button", { name: en["canvas.createCta"] }));
    await screen.findByRole("dialog");
    fireEvent.change(screen.getByPlaceholderText(en["compose.titlePlaceholder"]), {
      target: { value: "Q3 plan" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: en["compose.submit"] }));
    });

    expect(engine.calls.compose[0]?.name).toBe("Q3 plan.hwpx");
  });

  it("passes a compose failure to onError verbatim and keeps its own alert", async () => {
    const boom = new HwpEngineError("protected", "template is a distribution copy");
    const engine = createMockEngine();
    engine.compose = async () => {
      throw boom;
    };
    const onError = vi.fn();
    render(<HwpEditor engine={engine} file={null} onError={onError} />);
    await composeUntitled("en");

    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-error-kind")).toBe("protected");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBe(boom);
  });
});

describe("loads and the host's commits", () => {
  it("keeps the document and its pending edits when a Suspense boundary hides and shows the editor", async () => {
    const engine = createMockEngine();
    const onReady = vi.fn();
    const Host = ({ wait }: { wait: Promise<void> | null }) => (
      <Suspense fallback={<p>hidden</p>}>
        <HwpEditor engine={engine} file={file} onReady={onReady} />
        <Waiting on={wait} />
      </Suspense>
    );
    let settled = false, settle!: () => void;
    const promise = new Promise<void>(done => { settle = () => { settled = true; done(); }; });
    const Waiting = ({ on }: { on: Promise<void> | null }) => { if (on !== null && !settled) throw on; return null; };
    const view = render(<Host wait={null} />);
    await queueReplace();
    view.rerender(<Host wait={promise} />);
    expect(await screen.findByText("hidden")).toBeTruthy();
    await act(async () => settle());
    await waitFor(() => expect(screen.queryByText("hidden")).toBeNull());
    expect(screen.getByText(pending(1))).toBeTruthy();
    expect(engine.calls.read).toHaveLength(1);
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it("reports a load that ends while a Suspense boundary hides the editor", async () => {
    for (const fails of [false, true]) {
      const engine = createMockEngine();
      const read = engine.read.bind(engine);
      let settle!: () => void;
      const gate = new Promise<void>((resolve, reject) => { settle = () => { if (fails) reject(new Error("broken")); else resolve(); }; });
      engine.read = async (...args) => { await gate; return read(...args); };
      const onReady = vi.fn(), onError = vi.fn();
      const never = new Promise<void>(() => {});
      const Waiting = ({ on }: { on: boolean }) => { if (on) throw never; return null; };
      const Host = ({ hidden }: { hidden: boolean }) => (
        <Suspense fallback={<p>hidden</p>}>
          <HwpEditor engine={engine} file={file} onReady={onReady} onError={onError} />
          <Waiting on={hidden} />
        </Suspense>
      );
      const view = render(<Host hidden={false} />);
      await waitFor(() => expect(engine.calls.render).toBe(1));
      view.rerender(<Host hidden />);
      expect(await screen.findByText("hidden")).toBeTruthy();
      await act(async () => settle());
      expect(onReady).toHaveBeenCalledTimes(fails ? 0 : 1);
      expect(onError).toHaveBeenCalledTimes(fails ? 1 : 0);
      cleanup();
    }
  });

  it("never reports an edit of the document before to the callbacks of the next one", async () => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const engine = createMockEngine();
    const validate = engine.validate.bind(engine);
    const onChange = vi.fn();
    let settle: (() => void) | undefined, show!: (file: DocumentHandle) => void;
    const Host = () => {
      const [current, setCurrent] = useState(file);
      show = setCurrent;
      useLayoutEffect(() => { if (current !== file) settle?.(); }, [current]);
      return <HwpEditor engine={engine} file={current} onChange={() => onChange(current.name)} />;
    };
    render(<Host />);
    await queueReplace();
    engine.validate = (...args) => new Promise(resolve => { settle = () => void validate(...args).then(resolve); });
    fireEvent.click(screen.getByRole("button", { name: en["toolbar.applyWithCount"]({ count: 1 }) }));
    await waitFor(() => expect(settle).toBeDefined());
    engine.validate = validate;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      show(other);
      await new Promise(done => setTimeout(done, 100));
    } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
    // React 18 starts the next load first and drops the edit; React 19 reports it to its own document's callback.
    expect(onChange).not.toHaveBeenCalledWith(other.name);
  });

  it("reports a replacement to the callbacks that came with it", async () => {
    const engine = createMockEngine();
    const first = vi.fn(), second = vi.fn(), failed = vi.fn(), refused = vi.fn();
    const view = render(<HwpEditor engine={engine} file={file} onReady={first} onError={refused} />);
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1));
    view.rerender(<HwpEditor engine={engine} file={other} onReady={second} onError={refused} />);
    await waitFor(() => expect(second).toHaveBeenCalledTimes(1));
    expect(first).toHaveBeenCalledTimes(1);
    vi.spyOn(engine, "read").mockRejectedValueOnce(new Error("broken"));
    view.rerender(<HwpEditor engine={engine} file={{ ...file }} onReady={second} onError={failed} />);
    await waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
    expect(refused).not.toHaveBeenCalled();
  });
});
