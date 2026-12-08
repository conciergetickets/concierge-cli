const cell = (v) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Render rows as an aligned text table. */
export function table(rows, columns) {
  if (!rows.length) return "(none)";
  columns ??= [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => rows.some((r) => typeof r[c] !== "object" || r[c] === null)).slice(0, 8);
  const data = rows.map((r) => columns.map((c) => cell(r[c]).replace(/\s+/g, " ").slice(0, 60)));
  const widths = columns.map((c, i) => Math.max(c.length, ...data.map((d) => d[i].length)));
  const line = (cells) => cells.map((v, i) => v.padEnd(widths[i])).join("  ").trimEnd();
  return [line(columns.map((c) => c.toUpperCase())), ...data.map(line)].join("\n");
}

/** Key/value view for a single object. */
export function kv(obj) {
  const w = Math.max(...Object.keys(obj).map((k) => k.length));
  return Object.entries(obj).map(([k, v]) => `${k.padEnd(w)}  ${typeof v === "object" && v !== null ? JSON.stringify(v) : cell(v)}`).join("\n");
}

export function render(value, columns) {
  if (Array.isArray(value)) return table(value.map((v) => (v && typeof v === "object" ? v : { value: v })), columns);
  if (value && typeof value === "object") return kv(value);
  return cell(value);
}
