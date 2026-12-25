`formstr-mcp-0.13.0-pages.410714d.tgz` is `@formstr/mcp` built from common-packages commit `410714d`
(branch `pr/pages-mcp-unattended`): the first with `publish_page`, `--modules` and `FORMSTR_MCP_NCRYPTSEC`,
which npm's 0.12.0 doesn't have.

It stays here while Karm may still need more tools; the MCP gets its npm release once Karm is nearly
complete. Then depend on that version in `package.json` and delete this folder.

`formstr-kanban-sdk-0.3.0.tgz` is `@formstr/kanban-sdk` built from common-packages branch `pr/kanban-team-boards`: the
first with team boards, which shared projects need. The app also uses it, as `@formstr/kanban-team`; its Kanban screens are
still on npm's 0.1.1, whose roles have other names.
