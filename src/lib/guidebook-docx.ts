import { deflateRawSync } from 'node:zlib';
import {
  GUIDEBOOK_CHAPTERS,
  GUIDEBOOK_META,
  type GuideBlock,
} from '@/lib/guidebook-data';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ---------------------------------------------------------------------------
// Minimal Zero-Dependency ZIP Writer (DEFLATE + CRC32) for OOXML (.docx)
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const compressed = deflateRawSync(uncompressed, { level: 6 });
    const crc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

// ---------------------------------------------------------------------------
// OOXML Document Builders (Tahoma 12pt, A4, Margin 4-3-3-3 cm, Table #D9D9D9)
// ---------------------------------------------------------------------------
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function para(
  runsXml: string,
  opts?: {
    style?: string;
    align?: 'left' | 'center' | 'right' | 'both';
    spacingBefore?: number;
    spacingAfter?: number;
    numId?: number;
    pageBreakBefore?: boolean;
    keepNext?: boolean;
  }
): string {
  const pPr: string[] = [];
  if (opts?.style) pPr.push(`<w:pStyle w:val="${opts.style}"/>`);
  if (opts?.keepNext) pPr.push('<w:keepNext/>');
  if (opts?.pageBreakBefore) pPr.push('<w:pageBreakBefore/>');
  if (opts?.numId) {
    pPr.push(`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${opts.numId}"/></w:numPr>`);
  }
  if (opts?.spacingBefore !== undefined || opts?.spacingAfter !== undefined) {
    const before = opts.spacingBefore !== undefined ? ` w:before="${opts.spacingBefore}"` : '';
    const after = opts.spacingAfter !== undefined ? ` w:after="${opts.spacingAfter}"` : '';
    pPr.push(`<w:spacing${before}${after}/>`);
  }
  if (opts?.align) pPr.push(`<w:jc w:val="${opts.align}"/>`);
  const pPrXml = pPr.length > 0 ? `<w:pPr>${pPr.join('')}</w:pPr>` : '';
  return `<w:p>${pPrXml}${runsXml}</w:p>`;
}

function run(text: string, opts?: { bold?: boolean; italic?: boolean; sizePt?: number; color?: string }): string {
  const rPr: string[] = [];
  if (opts?.bold) rPr.push('<w:b/><w:bCs/>');
  if (opts?.italic) rPr.push('<w:i/><w:iCs/>');
  if (opts?.color) rPr.push(`<w:color w:val="${opts.color}"/>`);
  if (opts?.sizePt) {
    const sz = Math.round(opts.sizePt * 2);
    rPr.push(`<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>`);
  }
  const rPrXml = rPr.length > 0 ? `<w:rPr>${rPr.join('')}</w:rPr>` : '';
  return `<w:r>${rPrXml}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function renderTable(
  caption: string,
  headers: string[],
  rows: string[][],
  colWidths?: number[]
): string {
  const totalWidth = 7937;
  const widths =
    colWidths && colWidths.length === headers.length
      ? colWidths
      : headers.map(() => Math.floor(totalWidth / headers.length));

  const gridCols = widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('');

  const cellBorder =
    '<w:tcBorders>' +
    '<w:top w:val="single" w:sz="4" w:space="0" w:color="000000"/>' +
    '<w:left w:val="single" w:sz="4" w:space="0" w:color="000000"/>' +
    '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/>' +
    '<w:right w:val="single" w:sz="4" w:space="0" w:color="000000"/>' +
    '</w:tcBorders>';

  const headerCells = headers
    .map(
      (h, idx) =>
        `<w:tc><w:tcPr><w:tcW w:w="${widths[idx]}" w:type="dxa"/>${cellBorder}<w:shd w:val="clear" w:color="auto" w:fill="D9D9D9"/><w:tcMar><w:top w:w="40" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tcMar></w:tcPr>` +
        para(run(h, { bold: true }), { align: 'center', spacingAfter: 0 }) +
        '</w:tc>'
    )
    .join('');

  const bodyRows = rows
    .map((r) => {
      const cells = headers
        .map(
          (_, idx) =>
            `<w:tc><w:tcPr><w:tcW w:w="${widths[idx]}" w:type="dxa"/>${cellBorder}<w:tcMar><w:top w:w="40" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tcMar></w:tcPr>` +
            para(run(r[idx] || ''), { align: 'left', spacingAfter: 0 }) +
            '</w:tc>'
        )
        .join('');
      return `<w:tr>${cells}</w:tr>`;
    })
    .join('');

  const captionXml = para(run(caption, { bold: true, sizePt: 11 }), {
    spacingBefore: 120,
    spacingAfter: 60,
    keepNext: true,
  });

  const tableXml =
    `<w:tbl><w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/>` +
    '<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="000000"/><w:left w:val="single" w:sz="4" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="4" w:space="0" w:color="000000"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="000000"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="000000"/></w:tblBorders>' +
    `</w:tblPr><w:tblGrid>${gridCols}</w:tblGrid><w:tr><w:trPr><w:tblHeader/></w:trPr>${headerCells}</w:tr>${bodyRows}</w:tbl>` +
    para(run(''), { spacingAfter: 120 });

  return captionXml + tableXml;
}

export function buildGuidebookDocxBuffer(): Buffer {
  let nextOrderedNumId = 2; // numId 1 = bullet list, 2+ = per-list restarted decimal numbering
  const bodyChunks: string[] = [];

  const renderBlock = (block: GuideBlock): string => {
    if (block.type === 'paragraph') {
      const runs = block.boldPrefix
        ? run(block.boldPrefix, { bold: true }) + run(block.text)
        : run(block.text);
      return para(runs, { spacingAfter: 120 });
    }
    if (block.type === 'note') {
      return para(run(`${block.label}: `, { bold: true }) + run(block.text), {
        spacingBefore: 60,
        spacingAfter: 120,
      });
    }
    if (block.type === 'list') {
      const numId = block.ordered ? nextOrderedNumId++ : 1;
      return block.items
        .map((item) => para(run(item), { style: 'ListParagraph', numId, spacingAfter: 60 }))
        .join('');
    }
    return renderTable(block.caption, block.headers, block.rows, block.colWidths);
  };

  // --- HALAMAN SAMPUL (COVER) ---
  bodyChunks.push(
    para(run(GUIDEBOOK_META.title, { bold: true, sizePt: 16 }), {
      align: 'center',
      spacingBefore: 1800,
      spacingAfter: 120,
    }),
    para(run(GUIDEBOOK_META.subtitle, { bold: true, sizePt: 14 }), {
      align: 'center',
      spacingAfter: 120,
    }),
    para(run(GUIDEBOOK_META.company, { bold: true, sizePt: 12 }), {
      align: 'center',
      spacingAfter: 1200,
    }),
    para(run(GUIDEBOOK_META.audience, { sizePt: 12 }), { align: 'center', spacingAfter: 80 }),
    para(run(GUIDEBOOK_META.hardwareNote, { sizePt: 11 }), { align: 'center', spacingAfter: 2400 }),
    para(run(GUIDEBOOK_META.version, { bold: true, sizePt: 12 }), { align: 'center', spacingAfter: 80 }),
    `<w:p><w:pPr><w:jc w:val="center"/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1701" w:right="1701" w:bottom="1701" w:left="2268" w:header="709" w:footer="709" w:gutter="0"/><w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr></w:pPr>${run(GUIDEBOOK_META.dateLabel, { sizePt: 12 })}</w:p>`
  );

  // --- DAFTAR ISI ---
  bodyChunks.push(
    para(run('DAFTAR ISI', { bold: true, sizePt: 13 }), { align: 'center', spacingAfter: 240 })
  );
  bodyChunks.push(
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\h \\o "1-2" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>'
  );
  for (const ch of GUIDEBOOK_CHAPTERS) {
    bodyChunks.push(
      para(run(`${ch.number} ${ch.title}`, { bold: true }), { style: 'TOC1', spacingBefore: 80 })
    );
    for (const sec of ch.sections) {
      bodyChunks.push(para(run(`${sec.code} ${sec.title}`), { style: 'TOC2', spacingAfter: 40 }));
    }
  }
  bodyChunks.push('<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>');
  bodyChunks.push(
    para(
      run(
        'Catatan: Untuk memunculkan nomor halaman otomatis di Microsoft Word, klik kanan pada Daftar Isi lalu pilih Update Field -> Update entire table.',
        { italic: true, sizePt: 10, color: '44546A' }
      ),
      { spacingBefore: 180, spacingAfter: 120 }
    )
  );

  // --- BAB 1 .. BAB 6 ---
  for (const ch of GUIDEBOOK_CHAPTERS) {
    bodyChunks.push(
      para(run(`${ch.number} ${ch.title}`, { bold: true, sizePt: 13 }), {
        style: 'Heading1',
        align: 'center',
        spacingAfter: 360,
        pageBreakBefore: true,
        keepNext: true,
      })
    );

    for (const sec of ch.sections) {
      bodyChunks.push(
        para(run(`${sec.code} ${sec.title}`, { bold: true, sizePt: 12 }), {
          style: 'Heading2',
          spacingBefore: 240,
          spacingAfter: 120,
          keepNext: true,
        })
      );
      for (const blk of sec.blocks) {
        bodyChunks.push(renderBlock(blk));
      }
      if (sec.subheadings) {
        for (const sub of sec.subheadings) {
          bodyChunks.push(
            para(run(sub.title, { bold: true, sizePt: 12 }), {
              style: 'Heading3',
              spacingBefore: 120,
              spacingAfter: 60,
              keepNext: true,
            })
          );
          for (const blk of sub.blocks) {
            bodyChunks.push(renderBlock(blk));
          }
        }
      }
    }
  }

  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document ${W_NS}><w:body>${bodyChunks.join('')}` +
    `<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1701" w:right="1701" w:bottom="1701" w:left="2268" w:header="709" w:footer="709" w:gutter="0"/><w:pgNumType w:start="1"/><w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr>` +
    `</w:body></w:document>`;

  // Build numbering.xml supporting bullet numId=1 and decimal numId=2..nextOrderedNumId-1
  const orderedNumDefs: string[] = [];
  for (let id = 2; id < nextOrderedNumId; id++) {
    orderedNumDefs.push(
      `<w:num w:numId="${id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`
    );
  }
  const numberingXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:numbering ${W_NS}>` +
    `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="426" w:hanging="426"/></w:pPr><w:rPr><w:rFonts w:ascii="Tahoma" w:eastAsia="Tahoma" w:hAnsi="Tahoma" w:cs="Tahoma"/><w:color w:val="000000"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:lvl></w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="426" w:hanging="426"/></w:pPr><w:rPr><w:rFonts w:ascii="Tahoma" w:eastAsia="Tahoma" w:hAnsi="Tahoma" w:cs="Tahoma"/><w:color w:val="000000"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:lvl></w:abstractNum>` +
    `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>` +
    orderedNumDefs.join('') +
    `</w:numbering>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles ${W_NS}>` +
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Tahoma" w:eastAsia="Tahoma" w:hAnsi="Tahoma" w:cs="Tahoma"/><w:color w:val="000000"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="id-ID" w:eastAsia="id-ID"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:after="360"/><w:jc w:val="center"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:bCs/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:bCs/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="120" w:after="60"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:bCs/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:before="60"/></w:pPr><w:rPr><w:b/><w:bCs/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:ind w:left="360"/></w:pPr></w:style>` +
    `</w:styles>`;

  const footerXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:ftr ${W_NS}><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`;

  const settingsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:settings ${W_NS}><w:updateFields w:val="true"/><w:defaultTabStop w:val="720"/></w:settings>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>` +
    `<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>` +
    `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>` +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `</Relationships>`;

  const docRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>` +
    `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>` +
    `</Relationships>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRelsXml, 'utf8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(docRelsXml, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
    { name: 'word/styles.xml', data: Buffer.from(stylesXml, 'utf8') },
    { name: 'word/numbering.xml', data: Buffer.from(numberingXml, 'utf8') },
    { name: 'word/footer1.xml', data: Buffer.from(footerXml, 'utf8') },
    { name: 'word/settings.xml', data: Buffer.from(settingsXml, 'utf8') },
  ]);
}
