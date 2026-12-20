#!/usr/bin/env python3
"""Extract readable text from PowerPoint slides into a UTF-8 text file."""
import sys
from pptx import Presentation

if len(sys.argv) != 3:
    raise SystemExit("Usage: pptx_to_text.py input.pptx output.txt")

presentation = Presentation(sys.argv[1])
lines = []
for slide_number, slide in enumerate(presentation.slides, start=1):
    lines.append(f"Слайд {slide_number}")
    for shape in slide.shapes:
        if getattr(shape, "has_text_frame", False):
            value = shape.text.strip()
            if value:
                lines.extend(value.splitlines())
        if getattr(shape, "has_table", False):
            for row in shape.table.rows:
                cells = [cell.text.strip().replace("\n", " ") for cell in row.cells]
                if any(cells):
                    lines.append(" | ".join(cells))
    lines.append("")
with open(sys.argv[2], "w", encoding="utf-8") as output:
    output.write("\n".join(lines))
