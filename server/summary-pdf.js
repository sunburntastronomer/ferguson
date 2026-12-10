// Draws the Australian Patient Summary as a PDF, from the same view the FHIR document's narrative is made from.
import PDFDocument from 'pdfkit';

const ACCENT = '#4338ca', MUTED = '#64748b', LINE = '#e2e8f0', INK = '#0f172a';

// The built-in PDF fonts only have the Windows-1252 characters: swap the rest for plain ones
const SWAP = { '≤': '<=', '≥': '>=', '→': '->', '←': '<-', '−': '-', ' ': ' ', ' ': ' ', ' ': ' ', '✓': 'Yes', '·': '·' };
export function plain(s) {
  return String(s ?? '').replace(/[^\x20-\x7e\xa0-\xff–—‘’“”•…€\n]/g, (ch) => SWAP[ch] ?? (ch.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e\xa0-\xff]/g, '') || '?'));
}

// Share of the page width for each column, by the number of columns (wider first column: names)
const WIDTHS = { 2: [0.7, 0.3], 3: [0.4, 0.2, 0.4], 4: [0.36, 0.24, 0.2, 0.2], 5: [0.3, 0.2, 0.22, 0.1, 0.18] };
const COLS = { 'Problem|From|To|Status': [0.46, 0.18, 0.18, 0.18], 'Report|Date|Conclusion': [0.28, 0.14, 0.58], 'Procedure|Date|Notes': [0.34, 0.16, 0.5],
  'Medicine|Guidance|Action': [0.22, 0.5, 0.28], 'Medicine|Dose|Since|For': [0.3, 0.32, 0.14, 0.24],
  'Medicine|Dose|Stopped|For': [0.3, 0.32, 0.14, 0.24] };

/** @returns {Promise<Buffer>} */
export function renderPdf(view) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 48, bottom: 56, left: 48, right: 48 }, bufferPages: true,
    info: { Title: view.title, Author: view.patient.name, Creator: 'Ferguson', Subject: 'Australian Patient Summary (HL7 AU PS 1.0.0)' } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });

  const left = doc.page.margins.left, width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const room = (h) => { if (doc.y + h > bottom()) doc.addPage(); };

  // Heading: title, then who it is about
  doc.font('Helvetica-Bold').fontSize(18).fillColor(ACCENT).text(plain(view.title), left, doc.y);
  doc.moveDown(0.2);
  doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(plain(view.patient.name));
  const facts = [view.patient.born && `Born ${view.patient.born}`, view.patient.sex && `Sex: ${view.patient.sex}`,
    ...view.patient.ids.map((i) => `${i.label}: ${i.value}`), view.patient.address].filter(Boolean);
  doc.font('Helvetica').fontSize(10).fillColor(INK).text(plain(facts.join('   ·   ')));
  doc.moveDown(0.4);
  doc.fontSize(9).fillColor(MUTED).text(plain(view.about));
  doc.moveDown(0.6);
  doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(LINE).lineWidth(1).stroke();
  doc.moveDown(0.8);

  for (const s of view.sections) {
    room(60);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(ACCENT).text(plain(s.title), left, doc.y);
    doc.moveDown(0.3);
    if (s.empty) {
      doc.font('Helvetica').fontSize(10).fillColor(INK).text(plain(s.empty), left, doc.y);
      doc.moveDown(1);
      continue;
    }
    for (const b of s.blocks) {
      if (b.caption) {
        room(40);
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(MUTED).text(plain(b.caption), left, doc.y);
        doc.moveDown(0.2);
      }
      table(doc, b, left, width, bottom);
      doc.moveDown(0.6);
    }
    doc.moveDown(0.4);
  }

  // Footer on every page
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(pages.start + i);
    const keep = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // writing inside the bottom margin would otherwise start a new page
    doc.font('Helvetica').fontSize(8).fillColor(MUTED)
      .text(plain(`${view.title} · ${view.patient.name} · produced ${view.day} · page ${i + 1} of ${pages.count}`), left, doc.page.height - 36, { width, align: 'center', lineBreak: false });
    doc.page.margins.bottom = keep;
  }
  doc.end();
  return done;
}

function table(doc, b, left, width, bottom) {
  const shares = COLS[b.columns.join('|')] ?? WIDTHS[b.columns.length] ?? b.columns.map(() => 1 / b.columns.length);
  const widths = shares.map((s) => s * width);
  const pad = 3;
  const drawRow = (cells, bold) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 8.5 : 9);
    const h = Math.max(...cells.map((c, i) => doc.heightOfString(plain(c) || ' ', { width: widths[i] - pad * 2 }))) + pad * 2;
    if (doc.y + h > bottom()) { doc.addPage(); if (!bold) drawRow(b.columns, true); doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 8.5 : 9); }
    const y = doc.y;
    let x = left;
    cells.forEach((c, i) => {
      doc.fillColor(bold ? MUTED : INK).text(plain(c), x + pad, y + pad, { width: widths[i] - pad * 2 });
      x += widths[i];
    });
    doc.moveTo(left, y + h).lineTo(left + width, y + h).strokeColor(LINE).lineWidth(0.5).stroke();
    doc.x = left;
    doc.y = y + h;
  };
  drawRow(b.columns, true);
  for (const r of b.rows) drawRow(r, false);
}
