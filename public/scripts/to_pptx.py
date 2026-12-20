import os, sys, re, math
from pathlib import Path
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN
from PIL import Image
import fitz

src, dst = sys.argv[1], sys.argv[2]
ext = Path(src).suffix.lower()
prs = Presentation()
blank = prs.slide_layouts[6]

def add_title(title, body=''):
    slide = prs.slides.add_slide(blank)
    box = slide.shapes.add_textbox(Inches(.65), Inches(.45), Inches(12), Inches(.85))
    p = box.text_frame.paragraphs[0]; p.text = title[:180]; p.font.size = Pt(26); p.font.bold = True
    if body:
        box2 = slide.shapes.add_textbox(Inches(.8), Inches(1.55), Inches(11.7), Inches(5.3))
        tf = box2.text_frame; tf.word_wrap = True
        for i, line in enumerate(body.splitlines()[:22]):
            p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            p.text = line[:500]; p.font.size = Pt(18); p.space_after = Pt(8)
    return slide

def add_image(path):
    slide = prs.slides.add_slide(blank)
    with Image.open(path) as im:
        w, h = im.size
    sw, sh = prs.slide_width, prs.slide_height
    scale = min(sw / w, sh / h)
    nw, nh = int(w * scale), int(h * scale)
    slide.shapes.add_picture(path, int((sw-nw)/2), int((sh-nh)/2), width=nw, height=nh)

if ext in {'.pptx'}:
    prs = Presentation(src)
elif ext == '.ppt':
    raise RuntimeError('PPT faylini avval LibreOffice orqali PPTX formatiga aylantiring.')
elif ext == '.pdf':
    doc = fitz.open(src)
    if len(doc) == 0: raise RuntimeError('PDF ichida sahifa topilmadi')
    for page in doc:
        pix = page.get_pixmap(matrix=fitz.Matrix(1.5, 1.5), alpha=False)
        tmp = f'{dst}.page-{page.number}.jpg'; pix.save(tmp)
        add_image(tmp); os.remove(tmp)
elif ext in {'.png','.jpg','.jpeg','.webp','.bmp','.tif','.tiff'}:
    add_image(src)
elif ext == '.docx':
    from docx import Document
    d = Document(src)
    chunks, current = [], []
    for p in d.paragraphs:
        txt = p.text.strip()
        if txt: current.append(txt)
        if len(current) >= 7:
            chunks.append(current); current=[]
    if current: chunks.append(current)
    for i, chunk in enumerate(chunks or [['(Bo‘sh hujjat)']], 1):
        add_title(f'{Path(src).stem} — {i}', '\n'.join(chunk))
    for ti, table in enumerate(d.tables, 1):
        rows = [' | '.join(c.text.replace('\n',' ') for c in row.cells) for row in table.rows]
        for start in range(0, len(rows), 18): add_title(f'Table {ti}', '\n'.join(rows[start:start+18]))
elif ext in {'.txt','.rtf'}:
    text = Path(src).read_text(encoding='utf-8', errors='replace')
    if ext == '.rtf': text = re.sub(r'\\[a-zA-Z]+-?\d* ?|[{}]', '', text)
    lines = text.splitlines() or ['(Bo‘sh hujjat)']
    for i in range(0, len(lines), 18): add_title(f'{Path(src).stem} — {i//18+1}', '\n'.join(lines[i:i+18]))
else:
    raise RuntimeError(f'{ext} formatidan PPTX yaratish hozircha qo‘llab-quvvatlanmaydi')

if len(prs.slides) == 0: add_title(Path(src).stem, 'No content')
prs.save(dst)
