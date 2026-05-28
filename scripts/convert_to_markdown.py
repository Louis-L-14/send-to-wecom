#!/usr/bin/env python3
import argparse
import csv
import html.parser
import json
import os
import sys
from pathlib import Path

ROW_LIMIT = 120
COL_LIMIT = 30
TREE_LIMIT = 500
HTML_SUMMARY_LIMIT = 20
TEXT_PREVIEW_CHARS = 1200

SUPPORTED_FILE_EXTS = {".md", ".markdown", ".txt", ".docx", ".csv", ".xlsx", ".html", ".htm"}
RAW_ASSET_EXTS = {
    ".css", ".js", ".mjs", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg",
    ".ico", ".pdf", ".zip", ".rar", ".7z", ".mp4", ".mov", ".mp3", ".wav",
    ".ttf", ".otf", ".woff", ".woff2", ".json", ".map"
}
SKIP_DIRS = {".git", "node_modules", ".conda", ".venv", "__pycache__", ".cache", "dist", "build"}


def json_out(payload, code=0):
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return code


def title_from_path(path):
    name = Path(path).stem if Path(path).is_file() else Path(path).name
    return name.strip() or "Untitled"


def fence_text(text):
    return text.replace("```", "`\u200b``")


def md_escape_cell(value):
    text = "" if value is None else str(value)
    return text.replace("\n", "<br>").replace("|", "\\|").strip()


def markdown_table(rows):
    if not rows:
        return "_No rows found._"
    width = max(len(row) for row in rows)
    normalized = [row + [""] * (width - len(row)) for row in rows]
    header = [md_escape_cell(cell) or f"Column {idx + 1}" for idx, cell in enumerate(normalized[0])]
    body = normalized[1:]
    lines = [
        "| " + " | ".join(header) + " |",
        "| " + " | ".join(["---"] * width) + " |",
    ]
    for row in body:
        lines.append("| " + " | ".join(md_escape_cell(cell) for cell in row) + " |")
    return "\n".join(lines)


class TextHTMLParser(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.title_parts = []
        self.text_parts = []
        self.links = []
        self.in_title = False
        self.skip_depth = 0

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        if tag in {"script", "style", "noscript"}:
            self.skip_depth += 1
        if tag == "title":
            self.in_title = True
        if tag in {"a", "link"} and attr.get("href"):
            self.links.append(attr["href"])
        if tag in {"img", "script"} and attr.get("src"):
            self.links.append(attr["src"])

    def handle_endtag(self, tag):
        if tag in {"script", "style", "noscript"} and self.skip_depth:
            self.skip_depth -= 1
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        text = " ".join(data.split())
        if not text:
            return
        if self.in_title:
            self.title_parts.append(text)
        elif self.skip_depth == 0:
            self.text_parts.append(text)


def parse_html(path):
    raw = Path(path).read_text(encoding="utf-8", errors="ignore")
    parser = TextHTMLParser()
    parser.feed(raw)
    title = " ".join(parser.title_parts).strip() or title_from_path(path)
    text = " ".join(parser.text_parts).strip()
    return {
        "title": title,
        "text": text[:TEXT_PREVIEW_CHARS],
        "links": parser.links[:80],
    }


def convert_markdown(path):
    content = Path(path).read_text(encoding="utf-8", errors="ignore")
    return {
        "source_kind": "markdown",
        "title": title_from_path(path),
        "markdown": content,
        "converter": "markdown:raw",
    }


def convert_text(path):
    content = Path(path).read_text(encoding="utf-8", errors="ignore")
    title = title_from_path(path)
    return {
        "source_kind": "text",
        "title": title,
        "markdown": f"# {title}\n\n````text\n{fence_text(content)}\n````\n",
        "converter": "text:plain",
    }


def convert_docx(path):
    try:
        import docx
    except Exception as exc:
        raise RuntimeError(f"python-docx is required for .docx conversion: {exc}")

    document = docx.Document(path)
    parts = []
    for para in document.paragraphs:
        text = para.text.strip()
        if text:
            parts.append(text)
    for table in document.tables:
        rows = []
        for row in table.rows:
            rows.append([cell.text.strip() for cell in row.cells][:COL_LIMIT])
        if rows:
            parts.append(markdown_table(rows[:ROW_LIMIT]))
    title = title_from_path(path)
    body = "\n\n".join(parts).strip() or "_No extractable text found._"
    return {
        "source_kind": "docx",
        "title": title,
        "markdown": f"# {title}\n\n{body}\n",
        "converter": "docx:python-docx",
    }


def convert_csv(path):
    rows = []
    truncated = False
    with open(path, newline="", encoding="utf-8-sig", errors="ignore") as handle:
        reader = csv.reader(handle)
        for row_index, row in enumerate(reader):
            if row_index >= ROW_LIMIT:
                truncated = True
                break
            rows.append(row[:COL_LIMIT])
    title = title_from_path(path)
    note = f"\n\n> Truncated to first {ROW_LIMIT} rows and {COL_LIMIT} columns." if truncated else ""
    return {
        "source_kind": "csv",
        "title": title,
        "markdown": f"# {title}\n\n{markdown_table(rows)}{note}\n",
        "converter": "csv:stdlib",
    }


def convert_xlsx(path):
    try:
        import openpyxl
    except Exception as exc:
        raise RuntimeError(f"openpyxl is required for .xlsx conversion: {exc}")

    workbook = openpyxl.load_workbook(path, read_only=True, data_only=True)
    title = title_from_path(path)
    sections = [f"# {title}"]
    for sheet in workbook.worksheets[:8]:
        rows = []
        truncated = False
        for row_index, row in enumerate(sheet.iter_rows(values_only=True)):
            if row_index >= ROW_LIMIT:
                truncated = True
                break
            rows.append(["" if cell is None else cell for cell in row[:COL_LIMIT]])
        sections.append(f"## {sheet.title}\n\n{markdown_table(rows)}")
        if truncated:
            sections.append(f"> Sheet truncated to first {ROW_LIMIT} rows and {COL_LIMIT} columns.")
    return {
        "source_kind": "xlsx",
        "title": title,
        "markdown": "\n\n".join(sections).strip() + "\n",
        "converter": "xlsx:openpyxl",
    }


def convert_html_file(path):
    parsed = parse_html(path)
    links = "\n".join(f"- `{link}`" for link in parsed["links"]) or "_No linked assets found._"
    text = parsed["text"] or "_No extractable text found._"
    title = parsed["title"] or title_from_path(path)
    return {
        "source_kind": "html",
        "title": title,
        "markdown": f"# {title}\n\n## Text Preview\n\n{text}\n\n## Referenced Assets\n\n{links}\n",
        "converter": "html:index-preview",
    }


def should_skip_dir(name):
    return name in SKIP_DIRS or (name.startswith(".") and name not in {".well-known"})


def walk_files(root):
    root = Path(root)
    count = 0
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [name for name in sorted(dirnames) if not should_skip_dir(name)]
        for filename in sorted(filenames):
            if filename == ".DS_Store":
                continue
            path = Path(dirpath) / filename
            rel = path.relative_to(root)
            count += 1
            yield path, rel, count


def tree_for_directory(root):
    lines = []
    truncated = False
    for path, rel, count in walk_files(root):
        if count > TREE_LIMIT:
            truncated = True
            break
        lines.append(str(rel))
    if truncated:
        lines.append(f"... truncated after {TREE_LIMIT} files")
    return lines


def convert_directory(path):
    root = Path(path)
    title = f"Index - {root.name}"
    entries = []
    html_summaries = []
    raw_assets = []
    unsupported = []

    for file_path, rel, _count in walk_files(root):
        ext = file_path.suffix.lower()
        rel_text = str(rel)
        if file_path.name.lower() in {"index.html", "main.html", "home.html"}:
            entries.append(rel_text)
        if ext in {".html", ".htm"} and len(html_summaries) < HTML_SUMMARY_LIMIT:
            try:
                parsed = parse_html(file_path)
                html_summaries.append({
                    "path": rel_text,
                    "title": parsed["title"],
                    "text": parsed["text"],
                })
            except Exception as exc:
                unsupported.append(f"{rel_text} ({exc})")
        elif ext in RAW_ASSET_EXTS:
            raw_assets.append(rel_text)
        elif ext not in SUPPORTED_FILE_EXTS:
            unsupported.append(rel_text)

    tree = "\n".join(tree_for_directory(root)) or "_Directory is empty._"
    entry_text = "\n".join(f"- `{entry}`" for entry in entries) or "_No conventional HTML entry file found._"
    asset_text = "\n".join(f"- `{item}`" for item in raw_assets[:200]) or "_No raw assets detected._"
    unsupported_text = "\n".join(f"- `{item}`" for item in unsupported[:200]) or "_No unsupported files detected._"

    summary_blocks = []
    for item in html_summaries:
        preview = item["text"] or "_No extractable text found._"
        summary_blocks.append(f"### `{item['path']}`\n\nTitle: {item['title']}\n\n{preview}")
    summaries = "\n\n".join(summary_blocks) or "_No HTML pages summarized._"

    markdown = f"""# {title}

> send-to-wecom V1 creates an index document for local packages. Raw files are not uploaded.

## Local Path

`{root}`

## Entry Files

{entry_text}

## Directory Tree

```text
{tree}
```

## HTML Page Summaries

{summaries}

## Raw Assets Not Uploaded

{asset_text}

## Unsupported Files

{unsupported_text}
"""
    return {
        "source_kind": "directory-index",
        "title": title,
        "markdown": markdown,
        "converter": "directory:index",
        "raw_assets": raw_assets,
        "unsupported_files": unsupported,
    }


def convert_source(path):
    source = Path(path).expanduser().resolve()
    if not source.exists():
        raise FileNotFoundError(str(source))
    if source.is_dir():
        return convert_directory(source)

    ext = source.suffix.lower()
    if ext in {".md", ".markdown"}:
        return convert_markdown(source)
    if ext == ".txt":
        return convert_text(source)
    if ext == ".docx":
        return convert_docx(source)
    if ext == ".csv":
        return convert_csv(source)
    if ext == ".xlsx":
        return convert_xlsx(source)
    if ext in {".html", ".htm"}:
        return convert_html_file(source)
    raise ValueError(f"Unsupported file type: {ext or '(no extension)'}")


def dependency_check():
    import importlib.util
    return {
        "python": sys.executable,
        "modules": {
            "docx": importlib.util.find_spec("docx") is not None,
            "openpyxl": importlib.util.find_spec("openpyxl") is not None,
        },
    }


def main():
    parser = argparse.ArgumentParser(description="Convert local sources to Markdown for send-to-wecom.")
    parser.add_argument("--source")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    if args.check:
        return json_out(dependency_check())
    if not args.source:
        return json_out({"ok": False, "error": "--source is required"}, 2)

    try:
        source = Path(args.source).expanduser().resolve()
        result = convert_source(source)
        result.update({
            "ok": True,
            "source_path": str(source),
            "markdown_length": len(result.get("markdown", "")),
        })
        return json_out(result)
    except Exception as exc:
        return json_out({"ok": False, "source_path": args.source, "error": str(exc)}, 1)


if __name__ == "__main__":
    raise SystemExit(main())
