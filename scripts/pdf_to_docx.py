import sys
from pdf2docx import Converter

if len(sys.argv) < 3:
    sys.exit("Usage: python pdf_to_docx.py <input.pdf> <output.docx>")

pdf_path = sys.argv[1]
docx_path = sys.argv[2]

cv = Converter(pdf_path)
try:
    cv.convert(docx_path)
finally:
    cv.close()
