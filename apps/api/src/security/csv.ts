// CSV cells for staff exports. A leading = + - @ tab or return is prefixed
// with a quote so spreadsheets never run it as a formula; commas, quotes and
// line breaks are quoted.
export function csvCell(value: string) {
  const safe = /^[=+@\t\r-]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** Rows to a CSV file with a byte-order mark, so Excel reads ₦ and names. */
export function csvFile(rows: readonly (readonly string[])[]) {
  return `${String.fromCharCode(0xfeff)}${rows
    .map((row) => row.map(csvCell).join(','))
    .join('\n')}\n`;
}
