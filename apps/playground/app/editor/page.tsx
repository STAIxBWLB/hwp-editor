"use client";

/**
 * Phase 5 e2e surface: the real @hwp-editor/react UI over the HTTP engine
 * (/api/hwp-editor/* routes → real hwp binary). Same fixture picker as the
 * API harness on the index page; selecting a fixture loads it into the
 * editor immediately.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { createHttpEngine, parseVenueProfile, sniffDocumentFormat } from "@hwp-editor/core";
import type { DocumentHandle, ImageAsset, PaperBuildResult, PaperMapV1 } from "@hwp-editor/core";
import { HwpEditor } from "@hwp-editor/react";
import "@hwp-editor/react/style.css";
import venueProfile from "../../manuscripts/venue-profile-demo.json";

const engine = createHttpEngine("/api/hwp-editor");
/** Under the server's default 50 MiB request cap, which also counts the multipart framing. Checked before the file is read into memory. */
const MAX_DOCUMENT_BYTES = 49 * 1024 * 1024;
const venueProfiles = [parseVenueProfile(venueProfile)];

function download(name: string, data: BlobPart, type = "application/octet-stream"): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = window.document.createElement("a");
  link.href = url;
  link.download = name;
  window.document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export default function EditorPage() {
  const [fixtures, setFixtures] = useState<string[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [file, setFile] = useState<DocumentHandle | null>(null);
  const [paperManuscript, setPaperManuscript] = useState<string | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  /** Moves with each document choice, so a slow read of an earlier local file is dropped. */
  const choice = useRef(0);

  const downloadPaperMap = useCallback((map: PaperMapV1): void => {
    const name = (file?.name ?? "document").split(/[\\/]/).at(-1)?.replace(/\.(?:hwp|hwpx)$/i, "") || "document";
    download(`${name}.paper-map.json`, `${JSON.stringify(map, null, 2)}\n`, "application/json");
  }, [file]);

  const loadSeededManuscript = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch("/fixtures/paper-manuscript-demo.md");
      if (!res.ok) throw new Error(`manuscript fetch failed: ${res.status}`);
      setPaperManuscript(await res.text());
      setFetchError(null);
    } catch (error) {
      setFetchError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const loadManuscriptFile = useCallback(async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.currentTarget;
    const selectedFile = input.files?.[0];
    if (selectedFile === undefined) return;
    try {
      setPaperManuscript(await selectedFile.text());
      setFetchError(null);
    } catch (error) {
      setFetchError(error instanceof Error ? error.message : String(error));
    } finally {
      input.value = "";
    }
  }, []);

  const openDocument = useCallback(async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.currentTarget;
    const selectedFile = input.files?.[0];
    if (selectedFile === undefined) return;
    let current = choice.current;
    try {
      if (selectedFile.size > MAX_DOCUMENT_BYTES) throw new Error("This document is larger than 49 MiB, which leaves no room in the server's 50 MiB request limit; choose a smaller one.");
      // Close the open document now, so the editor drops a running build instead of delivering it over this choice.
      current = ++choice.current;
      setFile(null);
      setSelected("");
      const data = new Uint8Array(await selectedFile.arrayBuffer());
      if (current !== choice.current) return;
      setFile({ name: selectedFile.name, data });
      setFetchError(null);
    } catch (error) {
      if (current === choice.current) setFetchError(error instanceof Error ? error.message : String(error));
    } finally {
      input.value = "";
    }
  }, []);

  const receivePaperBuild = useCallback((result: PaperBuildResult): void => {
    const format = sniffDocumentFormat(result.document);
    if (format === null) {
      setFetchError("Paper build returned an unsupported document format.");
      return;
    }
    const baseName = (file?.name ?? "paper-manuscript").split(/[\\/]/).at(-1)?.replace(/\.(?:hwp|hwpx)$/i, "") || "paper-manuscript";
    const name = `${baseName}-${result.report.variant}.${format}`;
    const output = { name, data: result.document };
    setFile(output);
    setSelected("");
    setFetchError(null);
    download(name, result.document as BlobPart);
  }, [file]);

  const downloadDocument = useCallback((document: DocumentHandle): void => {
    download(document.name, document.data as BlobPart);
  }, []);

  const savePaperManuscript = useCallback((manuscript: string, images: ImageAsset[]): void => {
    download("paper-manuscript.md", manuscript, "text/markdown");
    for (const image of images) download(image.name, image.data as BlobPart);
  }, []);

  useEffect(() => {
    fetch("/fixtures/manifest.json")
      .then((res) => (res.ok ? res.json() : { fixtures: [] }))
      .then((body: { fixtures?: string[] }) => {
        const list = body.fixtures ?? [];
        setFixtures(list);
        setSelected((current) => (current === "" ? (list[0] ?? "") : current));
      })
      .catch(() => setFixtures([]));
  }, []);

  useEffect(() => {
    if (selected === "") return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/fixtures/${selected}`);
        if (!res.ok) throw new Error(`fixture fetch failed: ${res.status}`);
        const data = new Uint8Array(await res.arrayBuffer());
        if (!cancelled) {
          setFile({ name: selected, data });
          setFetchError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setFetchError(error instanceof Error ? error.message : String(error));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selected]);

  return (
    <main style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <header style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <h1 style={{ fontSize: 16, margin: 0 }}>hwp-editor playground — editor</h1>
        <label>
          fixture:{" "}
          <select
            aria-label="fixture"
            value={selected}
            onChange={(e) => {
              // As in openDocument: a running build must not be delivered while the fixture is fetched.
              choice.current += 1;
              if (e.target.value !== "") setFile(null);
              setSelected(e.target.value);
            }}
          >
            {fixtures.length === 0
              ? <option value="">(none — run pnpm seed)</option>
              : <option value="">(choose a fixture)</option>}
            {fixtures.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Document (.hwp, .hwpx):{" "}
          <input type="file" accept=".hwp,.hwpx" onChange={event => void openDocument(event)} />
        </label>
        {fetchError !== null && <span role="alert">fixture 로드 실패: {fetchError}</span>}
        <button type="button" onClick={() => void loadSeededManuscript()}>Load seeded manuscript</button>
        <label>
          Manuscript (.md):{" "}
          <input type="file" accept=".md,text/markdown" onChange={event => void loadManuscriptFile(event)} />
        </label>
      </header>
      <div style={{ flex: 1, minHeight: 0, marginTop: 12 }}>
        <HwpEditor
          engine={engine}
          file={file}
          paperManuscript={paperManuscript}
          venueProfiles={venueProfiles}
          onPaperMap={downloadPaperMap}
          onPaperBuild={receivePaperBuild}
          onPaperAnonymize={downloadDocument}
          onPaperExport={downloadDocument}
          onPaperManuscript={savePaperManuscript}
        />
      </div>
    </main>
  );
}
