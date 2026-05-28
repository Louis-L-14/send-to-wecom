---
name: send-to-wecom
description: Publish or update local files and folders as Enterprise WeChat / WeCom online documents through the local BOT-only wecom-cli bridge. Use when the user asks to send, sync, publish, upload-as-doc, or update Markdown, text, docx, csv, xlsx, or local HTML/prototype folders into WeCom docs. V1 does not upload raw files to WeDrive/shared-space folders.
---

# Send To WeCom

## Core Contract

Use this skill to publish local content into WeCom online documents through the current `wecom-cli` robot authorization. V1 is BOT-only:

- It creates or edits WeCom online documents.
- It does not upload raw files to WeDrive.
- It does not place documents into a shared-space folder, because the current BOT `create_doc` schema has no `spaceid`, `fatherid`, or `folderid`.
- It never writes to WeCom unless the user explicitly authorizes execution.

## Tool Entry

Run the bundled script from the skill folder:

```bash
cd $HOME/.codex/skills/send-to-wecom/scripts
npm install --silent
node send_to_wecom.mjs doctor
node send_to_wecom.mjs auth init
node send_to_wecom.mjs capabilities
node send_to_wecom.mjs sync --inputs /absolute/path/file.md /absolute/path/folder
node send_to_wecom.mjs sync --inputs /absolute/path/file.md --execute --confirm
```

Default mode is dry-run. Real writes require both `--execute` and `--confirm`.

## Supported Inputs

- `.md`, `.markdown`: published as-is.
- `.txt`: wrapped as Markdown with a title.
- `.docx`: text is extracted into Markdown.
- `.csv`, `.xlsx`: converted to Markdown tables with row/column limits.
- Directories, including HTML prototypes or attachment packages: published as an index document with directory tree, entry HTML files, text previews, and raw assets not uploaded.

Unsupported binary files are not uploaded. For directories, they are listed in the index document and in the sync report.

## Workflow

1. Run `doctor` if the environment or authorization state is uncertain.
2. Run `capabilities` when the user asks what the current WeCom BOT can do.
3. For publish/update requests, run `sync --inputs ...` first and review the plan:
   - `create`: source has no manifest entry.
   - `update`: source has a manifest entry and content hash changed.
   - `skip`: source hash is unchanged.
   - `unsupported`: top-level file cannot be converted in V1.
   - `orphan`: manifest entry exists but local source is missing; V1 only reports it.
4. Execute only after explicit user confirmation with `--execute --confirm`.
5. Report created/updated/skipped/orphan counts, plus doc IDs and URLs returned by WeCom.

## Manifest

The global manifest is stored at:

```text
$HOME/.codex/send-to-wecom/manifest.json
```

It records local path, source kind, content hash, title, `docid`, `url`, last sync time, converter, and status. It must not store secrets, tokens, cookies, corp secrets, bot secrets, or API keys.

Use:

```bash
node send_to_wecom.mjs manifest list
node send_to_wecom.mjs manifest get --path /absolute/path/file.md
```

## Safety Notes

- Use absolute input paths when possible.
- Do not promise shared-space placement in V1.
- Do not claim raw assets were uploaded; HTML/prototype folders become index documents only.
- If the user needs true file upload or shared-space placement, explain that this is V2 and requires WeDrive/Wedoc OpenAPI authorization with `access_token`, `spaceid`, and `fatherid`.
