import {
  DOCUMENT_PALETTES, MEMO_RECIPE, RecipeError, resolveRecipe, segmentIdPath,
  type BudgetItem, type LayoutRow, type MemoData, type MemoTask, type ResolvedRecipe,
} from "@hwp-editor/core";

export const parts = [
  "approval", "title", "metadata", "summary", "indicators", "total", "comparison", "targets",
  "tasks", "budget", "risks", "request", "source",
] as const;
export type Part = typeof parts[number];
export type Collection = "budget" | "tasks";
type Prose = Exclude<Part, Collection | "approval" | "comparison" | "total">;
type Inputs<T> = Record<keyof T, string>;
export type MemoDraft = {
  example: boolean;
  palette: keyof typeof DOCUMENT_PALETTES;
  approval: string[];
  data: Record<Prose, string>;
  comparison: Inputs<NonNullable<MemoData["comparison"]>>;
  budget: Inputs<BudgetItem>[];
  tasks: Inputs<MemoTask>[];
};

/** These are document values. Switching the language of the controls never edits the file. */
export function memoDraft(example: boolean): MemoDraft {
  const draft: MemoDraft = {
    example, palette: "navy", approval: ["담당", "검토", "팀장", "대표"],
    data: { title: "", metadata: "", summary: "", indicators: "", targets: "", risks: "", request: "", source: "" },
    comparison: { before: "", after: "", beforePercent: "", afterPercent: "" },
    tasks: [{ id: "task1", category: "plan", label: "", startMonth: "", endMonth: "" }],
    budget: [{ id: "cost1", category: "equipment", label: "", quantity: "", unitPrice: "", unit: "" }],
  };
  if (!example) return draft;
  return {
    ...draft,
    data: {
      title: "2027 제주 해양 AI 교실 운영안",
      metadata: "STAIx 제주 교육팀 · 2026. 12. 7. · 예시",
      summary: "함덕·김녕·세화 해변에서 두 명씩 짝을 지어 관찰 사진을 찍고 AI가 제안한 분류를 검토합니다.",
      indicators: "참여 학교 6곳 · 학생 120명 · 태블릿 60대 · 사진 목표 1,200장",
      targets: "모둠마다 사진 20장을 기록하고 해변 세 곳의 관찰 지도를 만듭니다.",
      risks: "기상 악화 시 교실에서 지난 사진을 분류합니다. 중복 사진은 모둠 번호와 촬영 기록으로 확인합니다.",
      request: "학교별 기기 수량을 확인하고 이름과 얼굴이 노출되지 않은 자료만 제출해 주세요.",
      source: "STAIx 제주 해양 AI 교육 사업 계획 · 연습용 가상 자료",
    },
    comparison: { before: "90", after: "120", beforePercent: "65", afterPercent: "80" },
    tasks: [
      { id: "plan", category: "plan", label: "수업 설계", startMonth: "1", endMonth: "3" },
      { id: "training", category: "training", label: "교사 연수", startMonth: "3", endMonth: "4" },
      { id: "field", category: "field", label: "해변 관찰", startMonth: "5", endMonth: "10" },
      { id: "review", category: "review", label: "기록 검토", startMonth: "11", endMonth: "12" },
    ],
    budget: [
      { id: "tablet", category: "equipment", label: "태블릿", quantity: "60", unitPrice: "80", unit: "대" },
      { id: "lab", category: "training", label: "분류 실습 환경", quantity: "1", unitPrice: "1200", unit: "식" },
      { id: "print", category: "print", label: "교재·인쇄", quantity: "1", unitPrice: "300", unit: "식" },
    ],
  };
}

// Keep incomplete input as typed. In particular Number("") would silently commit zero.
function decimal(value: string): number {
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value.trim()) ? Number(value) : NaN;
}

export function resolveDraft(draft: MemoDraft): ResolvedRecipe {
  const { data, comparison, tasks, budget, palette, approval } = draft;
  const values: MemoData = {
    ...data,
    comparison: {
      before: decimal(comparison.before), after: decimal(comparison.after),
      beforePercent: decimal(comparison.beforePercent), afterPercent: decimal(comparison.afterPercent),
    },
    tasks: tasks.map(row => ({ ...row, startMonth: decimal(row.startMonth), endMonth: decimal(row.endMonth) })),
    budget: budget.map(row => ({ ...row, quantity: decimal(row.quantity), unitPrice: decimal(row.unitPrice) })),
  };
  // Localize only the fixed captions in the shipped JSON. Never search or substitute in user text.
  const recipe = structuredClone(MEMO_RECIPE);
  const labels = new Map([
    ["overview", "1. 보고 요지"], ["comparison", "2. 비교와 목표"], ["schedule", "3. 추진 과제와 월별 일정"],
    ["schedule-key", "추진하는 달은 X로 표시합니다."], ["costs", "4. 소요 예산"], ["cost-unit", "단위 · 만원"],
  ]);
  const prefixes = new Map([["summary-total", "소요 예산(만원) · "], ["risks", "예상 문제와 대책 · "], ["request", "협조 요청 · "]]);
  const headings = new Map([
    ["approval-roles", approval], ["metrics", ["지표", "이전", "목표", "변화"]],
    ["levels", ["학생 수"]], ["rates", ["수료율"]], ["months", ["과제"]],
    ["cost-labels", ["항목", "수량", "단위", "단가", "금액", "비중"]], ["cost-total", ["합계"]],
  ]);
  for (const [i, role] of approval.entries()) {
    if (!role.trim() || role.length > 32 || /\p{Cc}/u.test(role)) {
      throw new RecipeError("recipe_data", `approval[${i}]`, "Invalid approval role. Enter 1 to 32 characters on one line, then retry");
    }
  }
  for (const part of recipe.sections[0]!.parts) {
    if (part.type === "paragraph" && typeof part.content !== "string") {
      const label = labels.get(part.id);
      const prefix = prefixes.get(part.id);
      if (label && "text" in part.content) part.content.text = label;
      if (prefix && "field" in part.content) part.content.prefix = prefix;
    } else if (part.type === "table") {
      for (const row of part.rows) headings.get(row.id)?.forEach((label, i) => { row.cells[i] = label; });
    }
  }
  return resolveRecipe(recipe, values, DOCUMENT_PALETTES[palette]);
}

export interface Selection {
  part: Part;
  index?: number;
  key?: string;
}

export function fieldSelection(field: string): Selection | null {
  const row = /^(budget|tasks|approval)\[(\d+)\](?:\.(\w+))?$/.exec(field);
  if (row) return { part: row[1] as Collection | "approval", index: Number(row[2]),
    ...(row[3] && { key: row[3] === "amount" ? "quantity" : row[3] }) };
  if (field.startsWith("comparison.")) return { part: "comparison", key: field === "comparison.absoluteChange" ? "after" : field.slice(11) };
  const key = field.replace(/^data\./, "").split(".")[0];
  const part = parts.find(p => p === key);
  return part ? { part } : null;
}

export function partPage(part: Part): number {
  return parts.indexOf(part) < parts.indexOf("tasks") ? 1 : 2;
}

// The verified memo has one section anchor and one top-level paragraph per emitted block.
// Only exact layout rows are targets. Missing geometry, headings and derived cells have no fallback.
const blocks = MEMO_RECIPE.sections[0]!.parts.filter(p => p.type !== "unavailable");
export function memoTarget(row: LayoutRow, draft: MemoDraft): Selection | undefined {
  if (!/^[a-f0-9]{16}(?:\.\d+)+$/i.test(row.id)) return;
  const address = segmentIdPath(row.id);
  const [section, paragraph, control, cell] = address;
  if (section !== 0 || !paragraph || !row.box) return;
  const block = blocks[paragraph - 1];
  if (row.kind === "para" && address.length === 2 && block?.type === "paragraph") {
    const id = block.id === "summary-total" ? "total" : block.id;
    const part = parts.find(p => p === id);
    if (part) return { part };
  }
  if (row.kind !== "cell" || address.length !== 4 || control !== 0 || cell === undefined || block?.type !== "table") return;
  const index = Math.floor(cell / block.columns.length) - 1;
  const column = cell % block.columns.length;
  if (block.id === "approval" && index === -1) return { part: "approval", index: column };
  if (block.id === "measures") {
    const key = [["before", "after"], ["beforePercent", "afterPercent"]][index]?.[column - 1];
    if (key) return { part: "comparison", key };
  }
  if (block.id === "budget" && draft.budget[index]) {
    const key = ["label", "quantity", "unit", "unitPrice"][column];
    if (key) return { part: "budget", index, key };
  }
  if (block.id === "calendar" && column === 0 && draft.tasks[index]) return { part: "tasks", index, key: "label" };
  return;
}
