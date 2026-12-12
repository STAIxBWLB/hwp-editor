"use client";

/**
 * Phase 5 e2e surface: the real @hwp-editor/react UI over the HTTP engine
 * (/api/hwp-editor/* routes → real hwp binary). Same fixture picker as the
 * API harness on the index page; selecting a fixture loads it into the
 * editor immediately.
 */

import { useCallback, useEffect, useState } from "react";
import type { ChangeEvent } from "react";
import { createHttpEngine, sniffDocumentFormat } from "@hwp-editor/core";
import type { DocumentHandle, PaperBuildResult, PaperMapV1 } from "@hwp-editor/core";
import { HwpEditor } from "@hwp-editor/react";
import "@hwp-editor/react/style.css";

const engine = createHttpEngine("/api/hwp-editor");

export default function EditorPage() {
  const [fixtures, setFixtures] = useState<string[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [file, setFile] = useState<DocumentHandle | null>(null);
  const [paperManuscript, setPaperManuscript] = useState<string | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const downloadPaperMap = useCallback((map: PaperMapV1): void => {
    const name = (file?.name ?? "document").split(/[\\/]/).at(-1)?.replace(/\.(?:hwp|hwpx)$/i, "") || "document";
    const blob = new Blob([`${JSON.stringify(map, null, 2)}\n`], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `${name}.paper-map.json`;
    window.document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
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
    const blob = new Blob([result.document as BlobPart], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const link = window.document.createElement("a");
    link.href = url;
    link.download = name;
    window.document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }, [file]);

  const receivePaperAnonymize = useCallback((document: DocumentHandle): void => {
    const blob = new Blob([document.data as BlobPart], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const link = window.document.createElement("a");
    link.href = url;
    link.download = document.name;
    window.document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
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
            onChange={(e) => setSelected(e.target.value)}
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
          onPaperMap={downloadPaperMap}
          onPaperBuild={receivePaperBuild}
          onPaperAnonymize={receivePaperAnonymize}
        />
      </div>
    </main>
  );
}
