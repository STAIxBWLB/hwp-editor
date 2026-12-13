import { createRef } from "react";
import type { HwpEditorHandle } from "../src/HwpEditor.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Capabilities, DocumentHandle, HwpEngine, LintReport, PaperFeature, TemplateInputs, VenueProfileV1 } from "@hwp-editor/core";
import { TEMPLATE_METHODS } from "@hwp-editor/core";
import { HwpEditor } from "../src/HwpEditor.js";
import { en, ko } from "../src/messages.js";
import { createMockEngine, makeEnvelope } from "./mock-engine.js";

afterEach(cleanup);

const original: DocumentHandle = { name: "source.hwpx", data: new TextEncoder().encode("source") };
const filled: DocumentHandle = { name: "filled.hwpx", data: new TextEncoder().encode("filled") };
const inputs: TemplateInputs = { items: [
  { key: "document_no", label: "문서번호", kind: "slot", required: true },
  { key: "approval", label: "결재 상태", kind: "field", required: false },
] };

function templateEngine(version = "1.4.0", slotLoader?: (doc: DocumentHandle) => Promise<TemplateInputs>) {
  const base = createMockEngine();
  const methods = Object.fromEntries(TEMPLATE_METHODS.map((name) => [name, vi.fn()])) as Partial<HwpEngine>;
  const engine = Object.assign(base, methods, {
    slots: vi.fn(slotLoader ?? (async () => inputs)),
    fill: vi.fn(async () => ({ document: filled, report: { replaced: 2, counts: { slot: 1, field: 1 } } })),
    lint: vi.fn(async () => ({ findings: [] })),
    listTemplates: vi.fn(async () => [{ id: "gongmun-basic", label: "공문" }]),
    create: vi.fn(async () => filled),
  });
  const capabilities: Capabilities = {
    version,
    editable: true,
    formats: ["hwpx"],
    templateMethods: version === "1.4.0" ? [...TEMPLATE_METHODS] : [],
  };
  vi.spyOn(engine, "capabilities").mockResolvedValue(capabilities);
  return engine;
}

describe.each([["en", en], ["ko", ko]] as const)("template panels locale=%s", (locale, t) => {
  it("explains when the host version is too old", async () => {
    const engine = templateEngine("1.3.9");
    render(<HwpEditor locale={locale} engine={engine} file={original} />);
    fireEvent.click(await screen.findByRole("tab", { name: t["tabs.templates"] }));
    expect(await screen.findByText(new RegExp("1\\.4\\.0"))).toBeTruthy();
    expect(screen.getByText((text) => text.includes(t["templates.remedy"]))).toBeTruthy();
    expect(engine.slots).not.toHaveBeenCalled();
  });

  it("explains when a current host omits a method", async () => {
    const engine = templateEngine();
    Object.defineProperty(engine, "slots", { value: undefined });
    render(<HwpEditor locale={locale} engine={engine} file={original} />);
    fireEvent.click(await screen.findByRole("tab", { name: t["tabs.templates"] }));
    expect(await screen.findByText((text) => text.includes(t["templates.methodSlots"]))).toBeTruthy();
    expect(screen.getByText((text) => text.includes(t["templates.remedy"]))).toBeTruthy();
  });

  it("previews without changing the store, then applies as one undo step", async () => {
    const engine = templateEngine();
    const onChange = vi.fn();
    render(<HwpEditor locale={locale} engine={engine} file={original} onChange={onChange} />);
    fireEvent.click(await screen.findByRole("tab", { name: t["tabs.templates"] }));
    const input = await screen.findByLabelText("문서번호");
    fireEvent.change(input, { target: { value: "2026-001" } });
    fireEvent.change(screen.getByLabelText("결재 상태"), { target: { value: "승인" } });
    fireEvent.click(screen.getByRole("button", { name: t["templates.previewFill"] }));
    await screen.findByRole("button", { name: t["templates.apply"] });
    expect(engine.fill).toHaveBeenCalledWith(original, { document_no: "2026-001", approval: "승인" });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: t["templates.apply"] }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(filled));
    expect((screen.getByRole("button", { name: t["toolbar.revert"] }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: t["toolbar.revert"] }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(original));
  });

  it("keeps template application disabled in read-only mode", async () => {
    const engine = templateEngine();
    render(<HwpEditor locale={locale} engine={engine} file={original} readOnly />);
    fireEvent.click(await screen.findByRole("tab", { name: t["tabs.templates"] }));
    const input = await screen.findByLabelText("문서번호");
    expect((input as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: t["templates.previewFill"] }) as HTMLButtonElement).disabled).toBe(true);
  });
});

it("ignores slot results from a document that was replaced during the request", async () => {
  let finishOld: ((value: TemplateInputs) => void) | undefined;
  const engine = templateEngine("1.4.0", (doc) => doc.name === original.name
    ? new Promise((resolve) => { finishOld = resolve; })
    : Promise.resolve({ items: [{ key: "current_only", label: "Current field", kind: "slot", required: false }] }));
  const { rerender } = render(<HwpEditor engine={engine} file={original} />);
  fireEvent.click(await screen.findByRole("tab", { name: en["tabs.templates"] }));
  rerender(<HwpEditor engine={engine} file={filled} />);
  await screen.findByLabelText("Current field");
  finishOld?.({ items: [{ key: "stale", label: "Stale field", kind: "slot", required: false }] });
  await waitFor(() => expect(screen.queryByLabelText("Stale field")).toBeNull());
});

it("refuses an embedded create that resolves after the host switched file (t18-1)", async () => {
  // The reload of the newly selected file is held open, so the store still
  // holds the old document when the create lands: comparing the document
  // alone still matched, and only the load generation says it is stale.
  const other: DocumentHandle = { name: "other.hwpx", data: new TextEncoder().encode("other") };
  let release: (() => void) | undefined;
  let releaseReload: (() => void) | undefined;
  const engine = templateEngine();
  const readDocument = engine.read.bind(engine);
  engine.read = async (document) => {
    if (document.name === other.name) {
      await new Promise<void>((resolve) => { releaseReload = resolve; });
    }
    return readDocument(document);
  };
  engine.create = vi.fn(() => new Promise((resolve) => { release = () => resolve(filled); }));
  const onError = vi.fn();
  const { rerender } = render(<HwpEditor engine={engine} file={original} onError={onError} />);
  fireEvent.click(await screen.findByRole("button", { name: en["toolbar.newDocument"] }));

  const create = await screen.findByRole("button", { name: en["templates.createEmbedded"] }) as HTMLButtonElement;
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.click(create);
  await waitFor(() => expect(engine.create).toHaveBeenCalled());

  rerender(<HwpEditor engine={engine} file={other} onError={onError} />);
  await waitFor(() => expect(releaseReload).toBeDefined());
  expect(onError).not.toHaveBeenCalled();
  release?.();

  await waitFor(() => expect(onError).toHaveBeenCalled());
  expect((onError.mock.calls[0]?.[0] as Error).message).toBe(en["error.staleCompose"]);
  releaseReload?.();
  await waitFor(() => expect(engine.calls.read.at(-1)?.name).toBe(other.name));
  expect(engine.calls.read.some((document) => document.name === filled.name)).toBe(false);
});

it("refuses a template apply whose preview predates the host's file switch (t18-1 apply)", async () => {
  // The preview was produced from the old document, and the host switched
  // files after asking for it. The reload of the new file is held open, so the
  // store still holds the old document and identity alone cannot see the
  // switch: that window is what the generation captured at preview time covers.
  const other: DocumentHandle = { name: "other.hwpx", data: new TextEncoder().encode("other") };
  let releaseReload: (() => void) | undefined;
  const engine = templateEngine();
  const readDocument = engine.read.bind(engine);
  engine.read = async (document) => {
    if (document.name === other.name) {
      await new Promise<void>((resolve) => { releaseReload = resolve; });
    }
    return readDocument(document);
  };
  const onChange = vi.fn();
  const { rerender } = render(<HwpEditor engine={engine} file={original} onChange={onChange} />);
  fireEvent.click(await screen.findByRole("tab", { name: en["tabs.templates"] }));
  fireEvent.change(await screen.findByLabelText("문서번호"), { target: { value: "2026-001" } });
  fireEvent.click(screen.getByRole("button", { name: en["templates.previewFill"] }));
  const apply = await screen.findByRole("button", { name: en["templates.apply"] }) as HTMLButtonElement;

  rerender(<HwpEditor engine={engine} file={other} onChange={onChange} />);
  await waitFor(() => expect(releaseReload).toBeDefined());
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(apply);

  expect((await screen.findByRole("alert")).textContent).toContain(en["error.stalePreview"]);
  expect(onChange).not.toHaveBeenCalled();
  releaseReload?.();
  await waitFor(() => expect(engine.calls.read.at(-1)?.name).toBe(other.name));
  expect(onChange).not.toHaveBeenCalled();
});

it("refuses a template apply made while the switched-to file is still loading (t25)", async () => {
  // The opposite order of the test above: the preview is requested *after*
  // the switch, so it carries the new generation and the epoch check cannot
  // see the problem. The store still holds the old document, though, so the
  // apply would replace the file the host has already chosen - refused at
  // the replacement instead.
  const other: DocumentHandle = { name: "other.hwpx", data: new TextEncoder().encode("other") };
  let releaseReload: (() => void) | undefined;
  const engine = templateEngine();
  const readDocument = engine.read.bind(engine);
  engine.read = async (document) => {
    if (document.name === other.name) {
      await new Promise<void>((resolve) => { releaseReload = resolve; });
    }
    return readDocument(document);
  };
  const onChange = vi.fn();
  const onError = vi.fn();
  const { rerender } = render(<HwpEditor engine={engine} file={original} onChange={onChange} onError={onError} />);
  fireEvent.click(await screen.findByRole("tab", { name: en["tabs.templates"] }));
  fireEvent.change(await screen.findByLabelText("문서번호"), { target: { value: "2026-001" } });

  rerender(<HwpEditor engine={engine} file={other} onChange={onChange} onError={onError} />);
  await waitFor(() => expect(releaseReload).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: en["templates.previewFill"] }));
  const apply = await screen.findByRole("button", { name: en["templates.apply"] });
  fireEvent.click(apply);

  expect((await screen.findByRole("alert")).textContent).toContain(en["error.loadingReplacement"]);
  expect(onChange).not.toHaveBeenCalled();
  // The filled document was never read: the replacement was refused before
  // the editor touched it.
  expect(engine.calls.read.some((document) => document.name === filled.name)).toBe(false);

  releaseReload?.();
  await waitFor(() => expect(engine.calls.read.at(-1)?.name).toBe(other.name));
  expect(onChange).not.toHaveBeenCalled();
});

it("clears the previous lint error when the profile or document changes", async () => {
  const engine = templateEngine();
  engine.lint = vi.fn(async () => { throw new Error("lint failed"); });
  const { rerender } = render(<HwpEditor engine={engine} file={original} />);
  fireEvent.click(await screen.findByRole("tab", { name: en["tabs.lint"] }));
  fireEvent.click(screen.getByRole("button", { name: en["lint.run"] }));
  expect((await screen.findByRole("alert")).textContent).toContain("lint failed");

  fireEvent.change(screen.getByLabelText(en["lint.profile"]), { target: { value: "report" } });
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: en["lint.run"] }));
  expect((await screen.findByRole("alert")).textContent).toContain("lint failed");

  rerender(<HwpEditor engine={engine} file={filled} />);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

/**
 * #58 item 3: a lint failure belongs to the request that asked for it. When
 * the document was switched, the profile was changed or the panel was
 * unmounted while the lint ran, the answer describes a request nobody is
 * waiting for: it takes no line, and the host is not told the work failed,
 * because it was the request's subject and not the request that moved.
 */
describe("a lint failure belongs to the request that asked for it (#58 item 3)", () => {
  /** A lint that answers only when the test releases it. */
  function heldLint() {
    const held: Array<(reason: Error) => void> = [];
    const engine = templateEngine();
    engine.lint = vi.fn(async () => {
      await new Promise<never>((_resolve, reject) => { held.push(reject); });
      throw new Error("a held lint never returns");
    });
    return {
      engine,
      started: (): number => held.length,
      /** Fail the in-flight lint, then let the panel's reaction settle. */
      fail: async (): Promise<void> => {
        const reject = held.shift();
        if (reject === undefined) throw new Error("no lint was in flight");
        await act(async () => {
          reject(new Error("lint failed"));
          await new Promise((resolve) => { setTimeout(resolve, 0); });
        });
      },
    };
  }

  /** Open the lint tab and press Run on the held lint. */
  async function runHeld(lint: ReturnType<typeof heldLint>): Promise<void> {
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.lint"] }));
    fireEvent.click(screen.getByRole("button", { name: en["lint.run"] }));
    await waitFor(() => expect(lint.started()).toBe(1));
  }

  it("paints the line and reaches the host while nothing moved", async () => {
    // The control: the same harness, with no transition under it, must reach
    // both destinations, or the three assertions below prove nothing.
    const lint = heldLint();
    const onError = vi.fn();
    render(<HwpEditor engine={lint.engine} file={original} onError={onError} />);
    await runHeld(lint);
    await lint.fail();

    const line = await screen.findByRole("alert");
    expect(line.textContent).toContain(en["error.prefix.lint"]);
    expect(line.textContent).toContain("lint failed");
    expect((onError.mock.calls[0]?.[0] as Error).message).toBe("lint failed");
  });

  it("reaches no onError when the document was switched under it", async () => {
    const lint = heldLint();
    const onError = vi.fn();
    const view = render(<HwpEditor engine={lint.engine} file={original} onError={onError} />);
    await runHeld(lint);

    view.rerender(<HwpEditor engine={lint.engine} file={filled} onError={onError} />);
    // The switch has LANDED, so the panel's own effect has already moved its
    // generation past the held request: the failure is stale, not early.
    await screen.findByText(filled.name);
    await lint.fail();

    expect(onError).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reaches no onError when the profile was changed under it", async () => {
    const lint = heldLint();
    const onError = vi.fn();
    render(<HwpEditor engine={lint.engine} file={original} onError={onError} />);
    await runHeld(lint);

    fireEvent.change(screen.getByLabelText(en["lint.profile"]), { target: { value: "report" } });
    await waitFor(() =>
      expect((screen.getByLabelText(en["lint.profile"]) as HTMLSelectElement).value).toBe("report"));
    await lint.fail();

    expect(onError).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reaches no onError when the panel was unmounted under it", async () => {
    const lint = heldLint();
    const onError = vi.fn();
    const view = render(<HwpEditor engine={lint.engine} file={original} onError={onError} />);
    await runHeld(lint);

    view.unmount();
    await lint.fail();

    // The line has no surface left to be painted on; the host is the party
    // that could still be told, and it must not be.
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("venue lint", () => {
  const venue = (id: string, url = `https://example.org/${id}`): VenueProfileV1 => ({ contract: "venue-profile-v1", id, source: { url, read_date: "2026-12-13" } });
  const venueEngine = (paperFeatures: PaperFeature[] = ["venue-lint"]) => {
    const engine = templateEngine();
    vi.spyOn(engine, "capabilities").mockResolvedValue({ version: "2.7.0", editable: true, formats: ["hwpx"], templateMethods: [...TEMPLATE_METHODS], paperFeatures });
    return engine;
  };
  // jsdom's File has no arrayBuffer().
  const profileFile = (name: string, text: string) => Object.defineProperty(new File([text], name), "arrayBuffer", { value: async () => new TextEncoder().encode(text).buffer });
  const pick = () => screen.getByLabelText(en["lint.venue"]) as HTMLSelectElement;
  const run = () => fireEvent.click(screen.getByRole("button", { name: en["lint.run"] }));

  it("lints against a host profile, names its source and keeps the choice across tabs", async () => {
    const engine = venueEngine();
    const report: LintReport = { findings: [
      { rule_id: "paper/page-limit", severity: "warning", line: 1, col: 1, message: "12 pages of 10" },
      { rule_id: "R1", severity: "warning", line: 4, col: 2, message: "general" },
    ] };
    vi.spyOn(engine, "lint").mockResolvedValue(report as never);
    // New profile objects on each render, as an inline prop gives.
    const view = render(<HwpEditor engine={engine} file={original} venueProfiles={[venue("society")]} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.lint"] }));
    expect(screen.queryByLabelText(en["lint.variant"])).toBeNull();
    fireEvent.change(pick(), { target: { value: "host:society:0" } });
    expect(screen.getByText(text => text.includes("https://example.org/society") && text.includes("2026-12-13") && text.includes(en["lint.venueNote"]))).toBeTruthy();
    run();
    const pageLimit = (await screen.findByText("12 pages of 10")).closest("li")!;
    expect(engine.lint).toHaveBeenLastCalledWith(original, { profile: "gongmun", venue: venue("society"), variant: "review" });
    // A venue rule has no place in the text; a general rule keeps its line.
    expect(pageLimit.textContent).not.toContain(en["lint.location"]({ line: 1, col: 1 }));
    expect(screen.getByText(en["lint.location"]({ line: 4, col: 2 }))).toBeTruthy();

    view.rerender(<HwpEditor engine={engine} file={original} venueProfiles={[venue("society")]} />);
    expect(screen.getByText("12 pages of 10")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(en["lint.variant"]), { target: { value: "final" } });
    await waitFor(() => expect(screen.queryByText("12 pages of 10")).toBeNull());

    fireEvent.click(screen.getByRole("tab", { name: en["tabs.templates"] }));
    fireEvent.click(screen.getByRole("tab", { name: en["tabs.lint"] }));
    expect(pick().value).toBe("host:society:0");
    run();
    await waitFor(() => expect(engine.lint).toHaveBeenLastCalledWith(original, expect.objectContaining({ variant: "final" })));
    fireEvent.change(pick(), { target: { value: "" } });
    run();
    await waitFor(() => expect(engine.lint).toHaveBeenLastCalledWith(original, "gongmun"));
  });

  it("offers two profiles of one id as two choices", async () => {
    const engine = venueEngine();
    const older = venue("society"), newer = { ...venue("society"), source: { ...older.source, read_date: "2027-01-02" } };
    render(<HwpEditor engine={engine} file={original} venueProfiles={[older, newer]} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.lint"] }));
    const second = screen.getByRole("option", { name: "society (2027-01-02)" }) as HTMLOptionElement;
    fireEvent.change(pick(), { target: { value: second.value } });
    run();
    await waitFor(() => expect(engine.lint).toHaveBeenLastCalledWith(original, { profile: "gongmun", venue: newer, variant: "review" }));
  });

  it("opens a profile file and names why another file is not one", async () => {
    const engine = venueEngine();
    render(<HwpEditor engine={engine} file={original} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.lint"] }));
    const input = screen.getByLabelText(en["lint.venueFile"]);
    fireEvent.change(input, { target: { files: [profileFile("bad.json", JSON.stringify({ ...venue("opened"), page_limt: 3 }))] } });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("bad.json");
    expect(alert.textContent).toContain("profile.page_limt");
    expect(pick().value).toBe("");
    fireEvent.change(input, { target: { files: [profileFile("big.json", " ".repeat(64 * 1024 + 1))] } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(en["lint.venueTooLarge"]({ name: "big.json", kiB: 64 })));
    expect(screen.getByRole("alert").textContent).not.toContain("venue-profile-v1");
    fireEvent.change(input, { target: { files: [profileFile("good.json", JSON.stringify(venue("opened")))] } });
    await waitFor(() => expect(pick().value).toBe("file"));
    expect(screen.queryByRole("alert")).toBeNull();
    run();
    await waitFor(() => expect(engine.lint).toHaveBeenLastCalledWith(original, { profile: "gongmun", venue: venue("opened"), variant: "review" }));
  });

  it("says why the venue is disabled and sends none", async () => {
    const engine = venueEngine([]);
    render(<HwpEditor engine={engine} file={original} venueProfiles={[venue("society")]} />);
    fireEvent.click(await screen.findByRole("tab", { name: en["tabs.lint"] }));
    expect(screen.getByText(en["lint.venueUnsupported"])).toBeTruthy();
    expect(pick().disabled).toBe(true);
    expect((screen.getByLabelText(en["lint.venueFile"]) as HTMLInputElement).disabled).toBe(true);
    run();
    await waitFor(() => expect(engine.lint).toHaveBeenLastCalledWith(original, "gongmun"));
  });
});

it("refuses a malformed list default before rendering list fields", async () => {
  render(<HwpEditor engine={templateEngine()} file={original} />);
  fireEvent.click(await screen.findByRole("tab", {name:en["tabs.templates"]}));
  await screen.findByLabelText("문서번호");
  const file=new File(["{}"],"bad.json",{type:"application/json"});
  Object.defineProperty(file,"text",{value:async()=>JSON.stringify({version:"1.0",variables:{rows:{type:"list",fields:{name:{type:"string"}},default:[null]}},source:{mode:"compose",document:{}}})});
  fireEvent.change(screen.getByLabelText(en["templates.specLabel"]),{target:{files:[file]}});
  expect((await screen.findByRole("alert")).textContent).toContain(en["templates.invalidList"]({variable:"rows"}));
  expect(screen.queryByRole("button",{name:en["templates.listAdd"]})).toBeNull();
});

it("explains missing host methods even on a recent engine version", async () => {
  const engine=templateEngine();
  delete (engine as HwpEngine).slots;
  render(<HwpEditor engine={engine} file={original} />);
  fireEvent.click(await screen.findByRole("tab",{name:en["tabs.templates"]}));
  const message=en["templates.methodMissing"]({method:en["templates.methodSlots"]});
  expect(await screen.findByText((text)=>text.includes(message))).toBeTruthy();
});

it("builds typed scalar and list inputs without asking for data JSON", async () => {
  const engine=templateEngine() as HwpEngine;
  const template=vi.fn(async()=>({document:filled,report:{schema_version:"1.0",mode:"compose",deterministic:true}}));
  engine.template=template;
  render(<HwpEditor engine={engine} file={original} />);
  fireEvent.click(await screen.findByRole("tab",{name:en["tabs.templates"]}));
  await screen.findByLabelText("문서번호");
  const variables={title:{type:"string",default:"Hello"},budget:{type:"number",default:1},date:{type:"date",default:"2026-11-11"},enabled:{type:"bool",default:true},mode:{type:"enum",values:["A","B"],default:"A"},rows:{type:"list",fields:{name:{type:"string"},count:{type:"number"}},default:[{name:"sample",count:2}]}};
  const spec={version:"1.0",variables,source:{mode:"compose",document:{}}};
  const file=new File(["{}"],"typed.json",{type:"application/json"});
  Object.defineProperty(file,"text",{value:async()=>JSON.stringify(spec)});
  fireEvent.change(screen.getByLabelText(en["templates.specLabel"]),{target:{files:[file]}});
  expect((await screen.findByLabelText("budget") as HTMLInputElement).type).toBe("number");
  expect((screen.getByLabelText("date") as HTMLInputElement).type).toBe("date");
  expect((screen.getByLabelText("enabled") as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText("mode") as HTMLSelectElement).value).toBe("A");
  fireEvent.change(screen.getByLabelText(en["templates.listFieldAria"]({row:1,field:"count"})),{target:{value:"3"}});
  fireEvent.click(screen.getByRole("button",{name:en["templates.previewSpec"]}));
  await waitFor(()=>expect(template).toHaveBeenCalledWith(spec,{version:"1.0",values:{title:"Hello",budget:1,date:"2026-11-11",enabled:true,mode:"A",rows:[{name:"sample",count:3}]}},original.name));
});

it("allows typed TemplateSpec on a host that omits document fill", async () => {
  const engine=templateEngine();
  delete (engine as HwpEngine).fill;
  render(<HwpEditor engine={engine} file={original} />);
  fireEvent.click(await screen.findByRole("tab",{name:en["tabs.templates"]}));
  expect((await screen.findByLabelText(en["templates.specLabel"]) as HTMLInputElement).disabled).toBe(false);
});

it("treats prototype-named document slots as input data", async () => {
  const engine=templateEngine("1.4.0",async()=>({items:[{key:"constructor",label:"Constructor slot",kind:"slot",required:true}]}));
  render(<HwpEditor engine={engine} file={original} />);
  fireEvent.click(await screen.findByRole("tab",{name:en["tabs.templates"]}));
  const input=await screen.findByLabelText("Constructor slot");
  expect((input as HTMLInputElement).value).toBe("");
  fireEvent.change(input,{target:{value:"safe"}});
  fireEvent.click(screen.getByRole("button",{name:en["templates.previewFill"]}));
  await waitFor(()=>expect(engine.fill).toHaveBeenCalledWith(original,{constructor:"safe"}));
});

it("refuses queue and normal apply mid-replacement, leaving exactly one undo", async () => {
  const engine=templateEngine();
  const originalRead=engine.read;
  let finishRead: ((value: ReturnType<typeof makeEnvelope>) => void) | undefined;
  engine.read=vi.fn(document=>document===filled ? new Promise<ReturnType<typeof makeEnvelope>>(resolve=>{finishRead=resolve;}) : originalRead(document));
  const onChange=vi.fn(), onError=vi.fn(), ref=createRef<HwpEditorHandle>();
  render(<HwpEditor ref={ref} engine={engine} file={original} onChange={onChange} onError={onError} />);
  fireEvent.click(await screen.findByRole("tab",{name:en["tabs.templates"]}));
  fireEvent.change(await screen.findByLabelText("문서번호"),{target:{value:"2026-101"}});
  fireEvent.click(screen.getByRole("button",{name:en["templates.previewFill"]}));
  fireEvent.click(await screen.findByRole("button",{name:en["templates.apply"]}));
  await waitFor(()=>expect(finishRead).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("tab",{name:en["tabs.fields"]}));
  const field=await screen.findByLabelText(en["fields.fieldValueAria"]({name:"date"}));
  expect((field as HTMLInputElement).disabled).toBe(true);
  fireEvent.change(field,{target:{value:"2026-11-11"}});
  const queue=screen.getByRole("button",{name:en["fields.setValue"]});
  expect((queue as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(queue);
  const apply=screen.getByRole("button",{name:en["toolbar.applying"]});
  expect((apply as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(apply);
  await ref.current!.apply();
  expect(engine.calls.edit).toEqual([]);
  finishRead!(makeEnvelope());
  await waitFor(()=>expect(onChange).toHaveBeenLastCalledWith(filled));
  expect(onError).not.toHaveBeenCalled();
  const pendingZero=en["toolbar.pendingEdits"]({count:0});
  expect(screen.getByLabelText(pendingZero).textContent).toBe(pendingZero);
  fireEvent.click(screen.getByRole("button",{name:en["toolbar.revert"]}));
  await waitFor(()=>expect(onChange).toHaveBeenLastCalledWith(original));
  expect((screen.getByRole("button",{name:en["toolbar.revert"]}) as HTMLButtonElement).disabled).toBe(true);
});

it("submits unchecked required bool variables and new list bool fields as false", async () => {
  const engine=templateEngine() as HwpEngine;
  const template=vi.fn(async()=>({document:filled,report:{schema_version:"1.0",mode:"compose",deterministic:true}}));
  engine.template=template;
  render(<HwpEditor engine={engine} file={original} />);
  fireEvent.click(await screen.findByRole("tab",{name:en["tabs.templates"]}));
  await screen.findByLabelText("문서번호");
  const spec={version:"1.0",variables:{approved:{type:"bool",required:true},preset:{type:"bool",default:true},rows:{type:"list",fields:{accepted:{type:"bool",required:true},preset:{type:"bool",default:true}}}},source:{mode:"compose",document:{}}};
  const file=new File(["{}"],"bools.json",{type:"application/json"});
  Object.defineProperty(file,"text",{value:async()=>JSON.stringify(spec)});
  fireEvent.change(screen.getByLabelText(en["templates.specLabel"]),{target:{files:[file]}});
  expect((await screen.findByLabelText("approved") as HTMLInputElement).checked).toBe(false);
  expect((screen.getByLabelText("preset") as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("button",{name:en["templates.listAdd"]}));
  expect((screen.getByLabelText(en["templates.listFieldAria"]({row:1,field:"accepted"})) as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByRole("button",{name:en["templates.previewSpec"]}));
  await waitFor(()=>expect(template).toHaveBeenCalledWith(spec,{version:"1.0",values:{approved:false,preset:true,rows:[{accepted:false,preset:true}]}},original.name));
});
