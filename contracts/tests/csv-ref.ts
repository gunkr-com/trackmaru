// Reference implementation of the export.md query_csv formula protection (r1d, privacy M3P-01), checked against
// cases/csv_protect.json. Product modules implement the same rule themselves; they must not import this file.
// Applies to cells whose schema type is string only (never to numbers or booleans).
const TRIGGER = /^(?:[=+\-@\t\r\n']|[ ﻿][ \t\r\n﻿]*[=+\-@])/;

export const csvProtect = (value: string): string => (TRIGGER.test(value) ? `'${value}` : value);

export const csvUnprotect = (cell: string): string => (cell.startsWith("'") ? cell.slice(1) : cell);
