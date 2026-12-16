# ADR-0031: CSV export from `<xo-table>`

Status: Accepted, implemented (`<xo-table export>`, `client.download()`, the `export` hint, XO256 and XO257). Differences:

- A number is never prefixed, even a negative one (`-5` is data, not a formula); only text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return is.
- `export.pageSize` and the operation names live in one hint object: `"export": { "pageSize": 500, "listUsers": "exportUsers" }`. The runtime reads the list's `export` operation and the page size from `operations.json` (`csv: true` marks an operation that answers `text/csv`).
- Pages are read with `client.load`, so they pass through the entity store like any list; the loop checks the cancel between pages (a request in flight finishes).
- The progress and the "cut" message on the button are English text, not yet in the i18n catalog (the button label is: `xoong.table.export`). XO257 is also reported while the hints are read.
- A list with no `limit`/`offset` exports the single answer it gets and says so (XO256 warns).

Serves the "Next" list of the roadmap (third item). Follows [ADR-0008](0008-admin-set.md) (the admin set).

## Context

Every admin screen is eventually asked for "export to Excel". The table already knows what the person is looking at: the list operation, its
filters and sort, the visible columns (the column picker) and their labels, and the ticked rows. Without support, each project writes a loop
over the pages, a CSV encoder that forgets quoting or formula injection, and a download link.

## Decision

**`<xo-table export>` adds an Export button that downloads the rows the person is looking at as CSV: all pages of the list operation with the
current filters and sort, the visible columns, and the ticked rows only when some are ticked. A dedicated export operation is used instead
when the hints name one.**

```html
<xo-table columns="name,email,role" sortable filters="name" page-size="20" export="people.csv"></xo-table>
```

1. **Which rows.** With rows ticked: those rows. Otherwise every page, fetched through the same list operation with the same parameters and a
   larger `limit` (hint `export.pageSize`, default 200), one page after another, until `total` is reached or a limit is hit (`export-limit`,
   default 10 000 rows; the button then says the file is cut and how many rows it holds). The button shows the progress and cancels on a second
   click. Pages come through the client, so they use the same credentials and error handling.
2. **Which columns and values.** The visible columns in their order, with their labels as headers. Values are the raw values of the record
   (a number stays a number, a date-time stays ISO 8601), not the formatted text of the cell, so the file can be computed with. A slot column
   (custom cell) exports the field it is named after; a column with no field is left out.
3. **The file.** RFC 4180 CSV, UTF-8 with a byte order mark (Excel then reads accents correctly), `\r\n` line ends. A cell that starts with
   `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with `'` (formula injection). Downloaded with a `Blob` and `<a download>`; the
   name comes from the attribute (`export` alone: the operation id and the date).
4. **A server export wins.** When the hints name one (`{ "export": { "listUsers": "exportUsers" } }`) and that operation answers `text/csv`,
   the button calls it with the current filters and sort and downloads its answer. Large or sensitive exports belong on the server.
5. **Checks.** `xoong check` reports a table with `export` whose list operation has no `limit`/`offset` parameters (only the loaded page can
   be exported, and the button says so), and an export hint that names an operation that does not answer `text/csv`.
6. **Size.** The encoder and the loop are loaded on the first click (a dynamic import), so a table without `export` pays nothing.

## Consequences

- "Export" on any admin table is one attribute, and `xoong generate` can add it to every list screen behind a flag.
- Excel's own format (`.xlsx`) stays a recipe: it needs a zip writer, which is too much for the package and is better done on the server.
- Not in scope: export of a whole database, scheduled exports, PDF.
