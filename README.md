# send-to-wecom

Publish local files and folders as Enterprise WeChat / WeCom online documents from Codex.

`send-to-wecom` is a BOT-only Codex Skill. It uses the official `@wecom/cli` package to create or update WeCom online documents from local content. It does not upload raw files to WeDrive, and it does not place documents into a shared-space folder.

## What It Does

- Publishes `.md`, `.markdown`, `.txt`, `.docx`, `.csv`, `.xlsx`, `.html`, and local folders as WeCom online documents.
- Uses a global manifest to update existing WeCom documents instead of creating duplicates.
- Converts HTML/prototype folders into index documents that list entry pages, text previews, and raw assets not uploaded.
- Defaults to dry-run and requires `--execute --confirm` before any WeCom write.

## Boundaries

V1 does not:

- Upload original files or attachments to WeDrive.
- Put documents into a specific shared-space folder.
- Bypass enterprise robot permissions.

True WeDrive upload or folder placement requires a separate OpenAPI integration with enterprise authorization, `access_token`, `spaceid`, and `fatherid`.

## Install

Clone this repository into your Codex skills folder:

```bash
mkdir -p "$HOME/.codex/skills"
git clone https://github.com/Louis-L-14/send-to-wecom.git "$HOME/.codex/skills/send-to-wecom"
cd "$HOME/.codex/skills/send-to-wecom/scripts"
npm install --silent
python3 -m pip install -r ../requirements.txt
```

If you use a managed Python environment, install `python-docx` and `openpyxl` there instead. You can point the script at a specific Python executable with:

```bash
export SEND_TO_WECOM_PYTHON=/path/to/python3
```

## Authorize WeCom

Authorization is per user and per machine. Users do not inherit the publisher's authorization.

Run:

```bash
cd "$HOME/.codex/skills/send-to-wecom/scripts"
node send_to_wecom.mjs auth init
```

This starts:

```bash
wecom-cli init --noninteractive
```

Follow the QR authorization flow shown by `wecom-cli`. After authorization, credentials are stored by `wecom-cli` in your own home config, typically under `$HOME/.config/wecom/`. Do not commit that folder.

Check setup:

```bash
node send_to_wecom.mjs doctor
node send_to_wecom.mjs capabilities
```

If `doctor` reports `authorized: false`, follow its `nextAction`.

## Usage

Dry-run a sync plan:

```bash
node send_to_wecom.mjs sync --inputs /absolute/path/file.md /absolute/path/folder
```

Execute after reviewing the plan:

```bash
node send_to_wecom.mjs sync --inputs /absolute/path/file.md /absolute/path/folder --execute --confirm
```

Inspect manifest records:

```bash
node send_to_wecom.mjs manifest list
node send_to_wecom.mjs manifest get --path /absolute/path/file.md
```

## Manifest

The manifest lives at:

```text
$HOME/.codex/send-to-wecom/manifest.json
```

It records local source paths, hashes, document IDs, URLs, converter names, and sync timestamps. It never stores WeCom secrets, tokens, cookies, corp secrets, bot secrets, or API keys.

## Supported Inputs

| Input | Behavior |
| --- | --- |
| `.md`, `.markdown` | Published as-is |
| `.txt` | Wrapped as Markdown with a title |
| `.docx` | Extracted to Markdown text and tables |
| `.csv` | Converted to a Markdown table |
| `.xlsx` | Converted to Markdown tables by sheet |
| `.html`, `.htm` | Published as a page preview document |
| folder | Creates a folder index document and publishes supported child files |

Unsupported binary files are reported but not uploaded.

## FAQ

### Will other users use my WeCom authorization?

No. Each user must run `node send_to_wecom.mjs auth init` on their own machine.

### Why did authorization succeed but document creation fail?

Your enterprise may not allow the robot to use WeCom Docs permissions. Run `node send_to_wecom.mjs capabilities` and check the returned status.

### Can it sync into a shared-space folder?

Not in V1. The current BOT `create_doc` schema exposes only document name and type, not `spaceid`, `fatherid`, or `folderid`.

### Can it upload images, PDFs, zips, CSS, or JS files?

Not as raw files in V1. Folder sync creates an index document that lists raw assets and makes clear they were not uploaded.
