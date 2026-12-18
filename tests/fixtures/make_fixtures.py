"""Build the Phase 0 test set locally (the usual public sources are blocked here)."""
import random, textwrap, math
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import numpy as np

import os
D = os.path.dirname(os.path.abspath(__file__)) + "/"
pdfmetrics.registerFont(TTFont("Serif", "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf"))
pdfmetrics.registerFont(TTFont("SerifB", "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf"))

PAPER = (
    "Listening has become a common way to take in long documents. In a survey of 1,204 commuters, "
    "62% said they would rather hear a report than read it on a phone screen [12]. Yet most text-to-speech "
    "readers still stumble over the structure of the page: they announce running headers, read page numbers "
    "aloud, and split words that were hyphenated across a line break.\u00b9 This paper measures how often "
    "these errors occur and proposes a simple cleaning pipeline. We tested the pipeline on documents from "
    "1998 to 2024, including scanned books, research papers, and government reports (Smith et al., 2021). "
    "Dr. Lee and Prof. Adeyemi annotated each error by hand. The results suggest that removing repeated "
    "headers and rejoining broken words fixes the majority of complaints, while tables and equations need "
    "a different approach, such as describing them in plain sentences instead of reading every symbol."
)

def hyphen_wrap(text, font, size, width, c):
    """Greedy wrap that hyphenates long words at the line end, like a typeset journal."""
    words, lines, cur = text.split(), [], ""
    for w in words:
        trial = (cur + " " + w).strip()
        if c.stringWidth(trial, font, size) <= width:
            cur = trial; continue
        # try to hyphenate w
        done = False
        if len(w) > 7:
            for cut in range(len(w) - 3, 3, -1):
                head = (cur + " " + w[:cut] + "-").strip()
                if c.stringWidth(head, font, size) <= width and w[:cut].isalpha():
                    lines.append(head); cur = w[cut:]; done = True; break
        if not done:
            lines.append(cur); cur = w
    lines.append(cur)
    return lines

def two_column_pdf():
    c = canvas.Canvas(D + "two_column_paper.pdf", pagesize=letter)
    W, H = letter
    colw, gap, top, bottom = 250, 24, H - 90, 110
    body = (PAPER + " ") * 3
    lines = hyphen_wrap(body, "Serif", 9.5, colw, c)
    li, page = 0, 1
    while li < len(lines):
        c.setFont("Serif", 8); c.drawString(50, H - 50, "Journal of Listening Studies \u00b7 Vol. 12")
        c.drawRightString(W - 50, H - 50, f"Chapter 3 \u00b7 {46 + page}")
        if page == 1:
            c.setFont("SerifB", 15); c.drawString(50, H - 75, "Why Readers Sound Wrong")
        for col in range(2):
            x = 50 + col * (colw + gap); y = top - (12 if page == 1 else 0)
            while y > bottom and li < len(lines):
                c.setFont("Serif", 9.5); c.drawString(x, y, lines[li]); y -= 12.5; li += 1
        c.setFont("Serif", 7.5)
        c.drawString(50, 80, "\u00b9 Hyphenation is used by typesetters to keep line lengths even.")
        c.drawCentredString(W / 2, 50, str(46 + page))
        c.showPage(); page += 1
    # textbook-style page with a table and an equation
    c.setFont("Serif", 8); c.drawString(50, H - 50, "Journal of Listening Studies \u00b7 Vol. 12")
    c.drawRightString(W - 50, H - 50, f"Chapter 3 \u00b7 {46 + page}")
    c.setFont("SerifB", 12); c.drawString(50, H - 90, "Table 2. Error rates by document type")
    rows = [("Document type", "Errors per page", "Fixed by cleaning"), ("Research paper", "7.4", "81%"),
            ("Scanned book", "11.2", "64%"), ("News article", "2.1", "93%")]
    y = H - 115
    for r in rows:
        c.setFont("SerifB" if r is rows[0] else "Serif", 9.5)
        for i, cell in enumerate(r): c.drawString(60 + i * 160, y, cell)
        y -= 16
    c.setFont("Serif", 10); y -= 20
    c.drawString(50, y, "The error rate for a document with n pages is estimated by")
    y -= 24; c.setFont("Serif", 12); c.drawCentredString(W / 2, y, "E = (1/n) \u2211 e\u1d62 ,  i = 1 \u2026 n          (3)")
    y -= 24; c.setFont("Serif", 10)
    c.drawString(50, y, "where e\u1d62 is the number of errors on page i. See Fig. 4 for the full distribution.")
    c.setFont("Serif", 8); c.drawCentredString(W / 2, 50, str(46 + page))
    c.showPage(); c.save()

BOOK = (
    "CHAPTER IV\n\nThe Long Road North\n\n"
    "Mrs. Abena Mensah left Kumasi on the 3rd of March, 1957, three days before independence. She carried "
    "a single suitcase and a letter from her brother, who had promised to meet her at the station in Tamale. "
    "\"You will know me by my hat,\" he had written, \"and by the fact that I will be the only man there "
    "who is not late.\" She smiled every time she read it. The bus was crowded and hot, and the road was "
    "worse than anyone had said. By noon the driver had stopped twice to let the engine cool, and a goat "
    "had climbed onto the roof. Nobody seemed surprised. She took out her book, the second volume of a "
    "history she had been reading since Christmas, and tried to find her place."
)

def book_page_image(path):
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", 30)
    img = Image.new("L", (1275, 1650), 250); d = ImageDraw.Draw(img)
    d.text((110, 70), "THE LONG ROAD NORTH", font=ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", 22), fill=40)
    d.text((1120, 70), "83", font=ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", 22), fill=40)
    y = 160
    for para in BOOK.split("\n\n"):
        for line in textwrap.wrap(para, 62):
            d.text((110, y), line, font=font, fill=25); y += 44
        y += 24
    img.save(path)
    return img

def scanned(img):
    arr = np.array(img.rotate(1.3, fillcolor=235, resample=Image.BICUBIC)).astype(float)
    arr += np.random.default_rng(1).normal(0, 14, arr.shape)
    s = Image.fromarray(np.clip(arr, 0, 255).astype("uint8")).filter(ImageFilter.GaussianBlur(0.7))
    s.save(D + "scanned_page.png"); s.convert("RGB").save(D + "scanned_book.pdf", resolution=150)

def phone_photo(img):
    w, h = img.size
    rgb = Image.merge("RGB", [img] * 3)
    # perspective: top narrower than bottom, as if shot at an angle
    coeffs = find_coeffs([(60, 40), (w - 90, 10), (w, h), (0, h - 30)], [(0, 0), (w, 0), (w, h), (0, h)])
    p = rgb.transform((w, h), Image.PERSPECTIVE, coeffs, Image.BICUBIC, fillcolor=(90, 80, 70))
    a = np.array(p).astype(float)
    yy, xx = np.mgrid[0:h, 0:w]
    shade = 0.65 + 0.35 * (1 - ((xx - w * 0.3) ** 2 + (yy - h * 0.2) ** 2) / (w ** 2 + h ** 2))
    a = a * shade[..., None] * np.array([1.0, 0.95, 0.85])
    a += np.random.default_rng(2).normal(0, 9, a.shape)
    Image.fromarray(np.clip(a, 0, 255).astype("uint8")).filter(ImageFilter.GaussianBlur(1.1)).resize((960, 1240)).save(D + "phone_photo.jpg", quality=72)

def find_coeffs(pa, pb):
    m = []
    for p1, p2 in zip(pa, pb):
        m.append([p1[0], p1[1], 1, 0, 0, 0, -p2[0] * p1[0], -p2[0] * p1[1]])
        m.append([0, 0, 0, p1[0], p1[1], 1, -p2[1] * p1[0], -p2[1] * p1[1]])
    A = np.array(m, dtype=float); B = np.array(pb).reshape(8)
    return np.linalg.solve(A, B).tolist()

def epub():
    from ebooklib import epub as E
    b = E.EpubBook(); b.set_identifier("p0-test"); b.set_title("The Long Road North"); b.set_language("en"); b.add_author("Test Author")
    c1 = E.EpubHtml(title="Chapter IV", file_name="ch4.xhtml", lang="en")
    paras = BOOK.split("\n\n")
    c1.content = f"<h1>{paras[0]}</h1><h2>{paras[1]}</h2>" + "".join(f"<p>{p}</p>" for p in paras[2:]) + \
        "<p>The history said the road was finished in 1923.<sup><a href='#fn1' epub:type='noteref'>1</a></sup> It did not look finished.</p>" \
        "<aside id='fn1' epub:type='footnote'><p>1. Colonial records disagree on this date.</p></aside>"
    c2 = E.EpubHtml(title="Chapter V", file_name="ch5.xhtml", lang="en")
    c2.content = "<h1>CHAPTER V</h1><h2>Tamale</h2><p>Her brother was, in fact, late. He arrived at 4:45 p.m., forty-five minutes after the bus, wearing no hat at all.</p>"
    for ch in (c1, c2): b.add_item(ch)
    b.toc = (c1, c2); b.spine = ["nav", c1, c2]; b.add_item(E.EpubNcx()); b.add_item(E.EpubNav())
    E.write_epub(D + "clean_book.epub", b)

def docx():
    from docx import Document
    d = Document(); d.add_heading("Meeting notes, Q3 review", 1)
    d.add_paragraph("Revenue grew 14% year over year, to $2.3M. The team agreed to revisit pricing on Oct. 3.")
    t = d.add_table(rows=3, cols=2); t.style = "Table Grid"
    for r, (a, b_) in enumerate([("Region", "Growth"), ("North", "9%"), ("South", "21%")]):
        t.cell(r, 0).text = a; t.cell(r, 1).text = b_
    d.save(D + "notes.docx")

ARTICLE = """<!doctype html><html><head><title>City adds 40 miles of bike lanes | Metro Daily</title></head><body>
<nav><a href='/'>Home</a> <a href='/sports'>Sports</a> <a href='/weather'>Weather</a> <a href='/subscribe'>Subscribe for $1</a></nav>
<div class='ad'>ADVERTISEMENT - Save 50% on mattresses today only!</div>
<article><h1>City adds 40 miles of bike lanes</h1><p class='byline'>By Jordan Park | Updated 9:14 a.m. ET</p>
<p>The city will add 40 miles of protected bike lanes by 2027, officials said Tuesday, the largest expansion since the program began in 2007.</p>
<p>The plan, which costs about $38 million, focuses on neighborhoods with the highest rates of traffic injuries. "Every block we protect is a block where someone gets home safely," the transportation commissioner said.</p>
<figure><img src='lane.jpg'><figcaption>A protected lane on 5th Ave. Photo: Metro Daily</figcaption></figure>
<p>Critics say the city has missed its targets before. In 2023 it built 18 miles against a goal of 30.</p>
<div class='related'>Related: 10 best pizza spots | Weekend weather</div>
<p>Construction starts in April.</p></article>
<section class='comments'><h3>Comments (212)</h3><p>finally!!</p><p>what about parking??</p></section>
<footer>&copy; 2026 Metro Daily. All rights reserved. Privacy | Terms</footer></body></html>"""

if __name__ == "__main__":
    two_column_pdf(); img = book_page_image(D + "book_page_clean.png"); scanned(img); phone_photo(img); epub(); docx()
    open(D + "article.html", "w").write(ARTICLE)
    print("ok")
