# hey db

**A focused PostgreSQL desktop app for the work you do every day.**

Browse your database, write SQL, and edit query results in a clean workspace. Open source, local-first, and built with Tauri 2 and Rust.

[Download from heymydb.com](https://heymydb.com) · [Request a feature](https://github.com/heysmmprovider/hey-db/issues/new?template=feature_request.yml) · [Contribute](CONTRIBUTING.md)

![hey db workspace with synthetic sample data](docs/workspace.png)

## Install

Download hey db from **[heymydb.com](https://heymydb.com)**, or use the installer included in this repository. You do not need Node.js, Rust, or a development setup to use the app.

| Download | Requirements |
| --- | --- |
| [hey db for Mac — Apple Silicon (.dmg)](downloads/hey-db-macos-arm64.dmg?raw=true) | macOS 13 Ventura or later; an M-series Mac |

1. Open the downloaded `.dmg` file.
2. Drag **hey db** into **Applications**.
3. Open hey db, add your PostgreSQL connection, or try the built-in demo with synthetic data.

The included 0.1.9 disk image is signed with Developer ID and notarized by Apple. The notarization ticket is attached to the disk image. macOS may still ask you to confirm the first launch. If macOS cannot verify the developer, check the version and checksum before opening the app. See [Apple’s guidance on opening downloaded apps](https://support.apple.com/en-us/102445).

[Installer details and checksum](downloads/README.md). The included installer is for Apple Silicon only. Intel Mac, Windows, and Linux installers are not included; developers can [build from source](docs/development.md#build). Windows and Linux have not yet received manual platform QA.

## What you can do

- New PostgreSQL connections start in read-only mode with verified TLS. Existing connections keep their saved access setting.
- Schema explorer with table/view discovery, columns, primary keys, and index definitions.
- Each SQL tab keeps its connection, draft, selection and undo history. Opening a table leaves edited drafts intact. Right-click a tab to close it, all other tabs, tabs to its right or left, or all tabs. If any of those tabs contain drafts or pending edits, you can cancel before anything closes.
- A result grid that virtualizes both rows and columns. Integers, decimals, timestamps, and other values remain strings so JavaScript cannot round your data.
- Inline cell edits, pending-change highlights, discard, parameterized UPDATE previews, and transactional Apply.
- Filter loaded rows with ⌘F in the grid, move between cells with arrow keys and copy a cell with ⌘C. Export the full loaded result as CSV, TSV or JSON.
- System, light, and dark appearance; a resizable SQL pane; a collapsible sidebar.
- An explicit, in-memory demo with synthetic data. The demo only executes its supplied sample queries.

PostgreSQL is the focus of this release. The database layer is kept separate from the interface to make future database support easier to add.

## Choose how to handle writes

Click the **Read-only**, **Review writes** or **Direct writes** badge next to the database name. Choose an **Access mode** in connection settings and click **Connect & save**. The choice applies to every tab for that connection.

- **Read-only** blocks ordinary writes. New connections start here.
- **Review writes** shows the SQL and destination before running writes or multi-statement scripts. Some operations, including DROP, TRUNCATE, procedural DO blocks and DELETE or UPDATE without a WHERE clause, require typing the database name. Existing writable connections keep this mode after upgrading.
- **Direct writes** skips SQL review and database-name confirmation, even for destructive commands. Cell edits stay staged until you click **Apply changes** or press ⌘S, which saves them immediately without a preview.

## Edit a result

In the demo or on a connection using **Review writes**, try the following example with the sample products table.

```sql
SELECT id, name, status, stock
FROM public.products
WHERE status = 'active'
ORDER BY id
LIMIT 100;
```

1. Double-click `Monitor stand`, type `Monitor Holder`, and press Enter. The cell is marked as pending.
2. Click **Review changes** or press ⌘S. Compare the old and new values. Expand **SQL and parameters** to inspect the generated update.
3. Click **Apply 1 update** to save the pending changes, or discard them to keep the original values.

The generated statement uses the original primary key and checks the originally loaded value:

```sql
UPDATE ONLY "public"."products"
SET "name" = $1
WHERE "id" = $2
  AND "name"::text IS NOT DISTINCT FROM $3;
```

Parameters are `Monitor Holder`, `1003`, and `Monitor stand`. They are sent separately using PostgreSQL's text parameter format; values are never interpolated into SQL. NULL and empty strings are distinct. Multi-column primary keys are supported.

All staged rows commit in one transaction. If an edited value changed externally, a row was deleted, a constraint fails, or any update affects a number of rows other than one, the batch rolls back. Table identity and projected column metadata are checked again before applying. Database triggers and rules retain their normal PostgreSQL behavior.

Results are editable only for direct columns from one ordinary table and when the entire primary key is selected. Views, joins, expressions, aggregates, DISTINCT, CTEs, inherited/partitioned tables, missing keys, and duplicate projections remain read-only. Primary keys, identity columns, and generated columns cannot be edited in this release.

## Local data and privacy

There is no account, telemetry, hosted backend, or remote UI. The application connects directly to the PostgreSQL host you select.

- Connection metadata is stored in Tauri's per-user application-data directory (`~/Library/Application Support/app.heydb.desktop/` on macOS).
- Remembered passwords use macOS Keychain, Windows Credential Manager, or Linux Secret Service. Changing the host, port, username, database or TLS setting creates a separate connection and requires fresh credentials. Without “Remember password,” the password is used for the connection and is not written to settings.
- To forget a connection, open its settings in the sidebar, choose **Delete connection**, and confirm. This closes its tabs, disconnects the session, and removes the saved settings and password from this computer. The PostgreSQL database and its data stay intact.
- SQL tabs, loaded results, and pending edits stay in memory. Closing the window discards this work. The desktop app asks first if there are edited drafts or pending cell edits.
- CSV files are written only to a destination you choose. Exports include loaded values, excluding staged edits; leading spreadsheet formula characters are prefixed with an apostrophe.
- The application does not log SQL text, credentials, or result contents. Error messages are shown locally.
- Use synthetic data in issues, tests, screenshots, and contributions. Never commit connection settings, database dumps, credentials, certificates, or `.env` files.

TLS defaults to certificate and hostname verification. **TLS · Skip certificate verification** requires encryption and accepts self-signed certificates. It skips both certificate and hostname checks, so an attacker could impersonate the server. Use it only on a trusted network. **No TLS** is intended for local development. Custom CA selection and SSH tunnels are not implemented yet.

## Current scope

### Running SQL in 0.1.9

- **Run statement** (⌘Enter) runs the statement at the cursor. Selecting SQL changes the action to **Run selection**. Select a complete transaction to run it together.
- **Run all** (⇧⌘Enter) uses the entire editor. Multi-statement scripts prompt for confirmation unless you selected **Direct writes**.
- Ordinary reads and refreshes run in PostgreSQL read-only transactions, even on a connection configured for writes.
- Use a PostgreSQL role with limited privileges for browsing. Review prompts cannot detect every dangerous condition or prevent side effects outside PostgreSQL. Functions that require writes may fail when called from a normal SELECT.

### Transaction behavior

Statements run sequentially. Use `BEGIN; … COMMIT;` (or `START TRANSACTION`) to run a migration in one transaction, or finish with `ROLLBACK` to discard its changes. Include the complete transaction in one run; transactions cannot stay open between runs. PostgreSQL isolation levels and `READ ONLY` / `READ WRITE` modes are supported, while read-only connections always remain read-only. Statements outside an explicit block each run in their own transaction. A failure, cancellation, or result limit rolls back the current transaction and stops the script; earlier commits remain committed.

SQL statement boundaries are validated before execution, with a limit of 1 MiB and 1,000 statements per run. PostgreSQL `DO $$ … $$` blocks are supported, including tagged dollar quotes, single-quoted bodies, and an optional `LANGUAGE` clause before or after the body. PostgreSQL validates and executes the body inside the current transaction; an uncaught exception rolls back that transaction and stops the script. `DO` blocks are never replayed by Refresh, and cannot commit or roll back from inside their bodies because the app runs them within a transaction.

The grid shows the last data result, including a query just before `COMMIT`, and execution details mark statements committed only after their transaction commits. Server notices and warnings, such as `RAISE NOTICE` output from a `DO` block or a deferred trigger's message at `COMMIT`, are shown per statement in the execution details; messages from a statement that fails are not kept. Refresh reruns only the final eligible query. It is disabled for locking queries and queries that relied on SET LOCAL. Results from older tabs on the same connection require a refresh before editing. Inside an explicit transaction block, `SET LOCAL name = value` (or `TO value`) is accepted and applies until the block ends; `SET LOCAL` outside a block, transaction settings (`transaction_read_only`, `transaction_isolation`, `transaction_deferrable`), `role`, and `session_authorization` are rejected before anything runs. Incomplete or nested transactions, savepoints, transaction chaining, other session commands, COPY, and CALL are not supported. Commands that PostgreSQL forbids inside a transaction (such as VACUUM) are therefore not supported yet. There is a 120-second statement timeout and a five-second lock timeout.

Results are limited to 1,000 rows and 8 MiB of retained values. When the limit is reached, the remainder is canceled and that query's transaction is rolled back; oversized write results return an error without committing. A single server row can still require transient memory before its size is checked. Use WHERE, ORDER BY, and LIMIT to browse larger datasets. CSV exports include only loaded rows. Queries are serialized per connection; run separate sessions for independent work.

Table and column suggestions load when connecting or selecting a database and refresh after execution or a database refresh. Type a table name, `schema.`, or a table alias followed by `.` to see matches; press Ctrl + Space to open suggestions manually. Unqualified columns are suggested from tables referenced in the current SELECT, UPDATE, INSERT, or DELETE, including joins.

There is no persistent tab restore, full SQL semantic analysis, grid insertion/deletion, SQL file management, or support for other database engines yet. The Rust database boundary keeps future adapters separate from the interface.

## Have a feature in mind?

**[Request a feature](https://github.com/heysmmprovider/hey-db/issues/new?template=feature_request.yml)** — ideas are welcome, whether you need a small convenience or a new workflow. Tell us what you are trying to do, how you handle it today, and what would make it easier. Check [existing issues](https://github.com/heysmmprovider/hey-db/issues) first so related ideas can stay together.

Bug reports and pull requests are welcome too. See the [contribution guide](CONTRIBUTING.md) for how to help. Please use synthetic or redacted examples; never include credentials, connection strings, private hostnames, or customer data.

## Build and contribute

The stack is **Tauri 2 + Rust** for the desktop shell and database work, **React + TypeScript** for the interface, and **CodeMirror** for the SQL editor. Tauri uses the operating system’s webview.

With Node.js 22.12+, a current stable Rust toolchain, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) installed:

```sh
git clone https://github.com/heysmmprovider/hey-db.git
cd hey-db
npm ci
npm run desktop
```

See the [development guide](docs/development.md) for platform builds, tests, and release packaging.

## Sponsors

Thanks to our sponsors for supporting hey db and its open-source development.

**[heysmmreseller.com](https://heysmmreseller.com)** · **[smmroyale.com](https://smmroyale.com)** · **[smmrangers.com](https://smmrangers.com)**

| | | |
| --- | --- | --- |
| [buycanadianfollowers.ca](https://buycanadianfollowers.ca) | [followboostme.com](https://followboostme.com) | [acquistafollower.com](https://acquistafollower.com) |
| [kopenvolgers.nl](https://kopenvolgers.nl) | [followzentrum.de](https://followzentrum.de) | [comprarseguidor.es](https://comprarseguidor.es) |
| [ukfollowers.co.uk](https://ukfollowers.co.uk) | [compraseguidores.mx](https://compraseguidores.mx) | [americanfollowers.com](https://americanfollowers.com) |
| [canadianfollowers.ca](https://canadianfollowers.ca) | [kopenlikes.nl](https://kopenlikes.nl) | [topfollowerkaufen.de](https://topfollowerkaufen.de) |
| [toplikeskaufen.de](https://toplikeskaufen.de) | [followkaufen.de](https://followkaufen.de) | [britishfollowers.co.uk](https://britishfollowers.co.uk) |

## License

[MIT](LICENSE). Free to use, modify, and distribute under the license terms.
