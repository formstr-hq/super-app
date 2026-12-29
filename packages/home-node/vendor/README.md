`formstr-mcp-0.13.0-drive.d5243c6.tgz` is `@formstr/mcp` built from common-packages commit `d5243c6`
(branch `pr/drive-mcp-tools`), without its source map. npm's 0.12.0 lacks `publish_page`, `--modules`,
`FORMSTR_MCP_NCRYPTSEC` and the Drive file tools. Agents still get only the Pages tools: the agents' key has no
Drive of its own.

It stays here while Karm may still need more tools; the MCP gets its npm release once Karm is nearly
complete. Then depend on that version in `package.json` and delete this folder.

`formstr-kanban-sdk-0.3.0.tgz` is `@formstr/kanban-sdk` built from common-packages branch `pr/kanban-team-boards`: the
first with team boards, which shared projects need. The app also uses it, as `@formstr/kanban-team`; its Kanban screens are
still on npm's 0.1.1, whose roles have other names.

`formstr-drive-sdk-0.2.2.tgz` is `@formstr/drive-sdk` built from common-packages `main` (`faed820`), without its source
maps. npm's 0.2.1 lacks the `id` and `folder` the Drive app needs to list a file.
