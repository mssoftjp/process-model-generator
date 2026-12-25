// A single drawing sheet. The compiler bundle must also work offline on Node 18.
import { createZip } from './zip.mjs';
import { columnPx, grid, renderDrawing, rowPx, type DrawingSection } from './xlsx-drawing.ts';
import type { Box } from './node-labels.ts';

const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006';
const types = 'application/vnd.openxmlformats-officedocument.';

function relationships(targets: Record<string, string>): string {
  const links = Object.entries(targets).map(([kind, path], i) =>
    `<Relationship Id="rId${i + 1}" Type="${rel}/${kind}" Target="${path}"/>`);
  return `<Relationships xmlns="${pkg}/relationships">${links.join('')}</Relationships>`;
}

const tileScale = 75;

function pageBreaks(axis: 'row' | 'col', count: number, capacity: number, boxes: Box[]) {
  const horizontal = axis === 'col';
  const cell = horizontal ? columnPx : rowPx;
  const spans = boxes.map(b => horizontal ? [b.x, b.x + b.w] as const : [b.y, b.y + b.h] as const);
  const breaks: string[] = [];
  // Back up to a clear cell boundary. Ignore continuous swimlane backgrounds.
  let start = 0;
  while (start + capacity < count && breaks.length < 1026) {
    const limit = start + capacity;
    let cut = limit;
    for (let i = limit; i >= start + capacity * 0.6; i--) {
      if (!spans.some(([a, b]) => a - 2 < i * cell && i * cell < b + 2)) {
        cut = i;
        break;
      }
    }
    breaks.push(`<brk id="${cut}" min="0" max="${horizontal ? 1048575 : 16383}" man="1"/>`);
    start = cut;
  }
  if (!breaks.length) return '';
  return `<${axis}Breaks count="${breaks.length}" manualBreakCount="${breaks.length}">${breaks.join('')}</${axis}Breaks>`;
}

function printLayout(width: number, height: number, boxes: Box[]) {
  const columns = Math.max(1, Math.ceil(width / columnPx)), rows = Math.max(1, Math.ceil(height / rowPx));
  if (columns > 16384 || rows > 1048576) throw new Error('Diagram exceeds Excel sheet limits');
  let last = '';
  for (let i = columns; i > 0; i = Math.floor((i - 1) / 26)) {
    last = String.fromCharCode(65 + (i - 1) % 26) + last;
  }
  const w = columns * columnPx, h = rows * rowPx;
  // Allow quarter-inch margins on both sides at 96 dpi. Keep ordinary
  // diagrams together and tile only when even A3 would shrink below 60%.
  const available = (mm: number) => mm * 96 / 25.4 - 48;
  const long = Math.max(w, h), short = Math.min(w, h);
  const scale = (a: number, b: number) => Math.min(available(a) / long, available(b) / short);
  const paper = scale(297, 210) >= 0.7 ? 9 : 8;
  const tile = paper === 8 && scale(420, 297) < 0.6;
  const landscape = w >= h;
  // Excel for the web collapses multi-page fit counts to a single page.
  const scaling = tile ? `scale="${tileScale}"` : 'fitToWidth="1" fitToHeight="1"';
  const capacity = (mm: number, cell: number) => Math.floor(available(mm) * 100 / tileScale / cell);
  const breaks = tile ? pageBreaks('row', rows, capacity(landscape ? 297 : 420, rowPx), boxes) +
    pageBreaks('col', columns, capacity(landscape ? 420 : 297, columnPx), boxes) : '';
  return { last, rows, paper, orientation: landscape ? 'landscape' : 'portrait', tile, scaling, breaks };
}

export function renderXlsx(sections: DrawingSection[], width: number, height: number): Buffer {
  const drawing = renderDrawing(sections);
  const page = printLayout(Math.max(width, drawing.right + 4), Math.max(height, drawing.bottom + 4), drawing.printBoxes);
  const parts = {
    '[Content_Types].xml': `<Types xmlns="${pkg}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${types}spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${types}spreadsheetml.styles+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${types}spreadsheetml.worksheet+xml"/>
      <Override PartName="/xl/drawings/drawing1.xml" ContentType="${types}drawing+xml"/>
    </Types>`,
    '_rels/.rels': relationships({ officeDocument: 'xl/workbook.xml' }),
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>
      <sheet name="Process" sheetId="1" r:id="rId1"/>
    </sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Process!$A$1:$${page.last}$${page.rows}</definedName></definedNames></workbook>`,
    'xl/_rels/workbook.xml.rels': relationships({ worksheet: 'worksheets/sheet1.xml', styles: 'styles.xml' }),
    'xl/styles.xml': `<styleSheet xmlns="${main}">
      <fonts count="1"><font><sz val="12"/><name val="Arial"/></font></fonts>
      <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
      <borders count="1"><border/></borders>
      <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
      <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
      <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
    </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}" xmlns:r="${rel}">
      <sheetPr><pageSetUpPr fitToPage="${page.tile ? 0 : 1}"/></sheetPr>
      <dimension ref="A1:${page.last}${page.rows}"/>
      <sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews>
      <sheetFormatPr defaultColWidth="${grid.columnWidth}" defaultRowHeight="${grid.rowPt}" customHeight="1"/>
      <sheetData/>
      <printOptions horizontalCentered="${page.tile ? 0 : 1}"/>
      <pageMargins left="0.25" right="0.25" top="0.25" bottom="0.25" header="0.1" footer="0.1"/>
      <pageSetup paperSize="${page.paper}" orientation="${page.orientation}" ${page.scaling} pageOrder="${page.orientation === 'landscape' ? 'overThenDown' : 'downThenOver'}"/>
      ${page.breaks}
      <drawing r:id="rId1"/>
    </worksheet>`,
    'xl/worksheets/_rels/sheet1.xml.rels': relationships({ drawing: '../drawings/drawing1.xml' }),
    'xl/drawings/drawing1.xml': drawing.xml,
  };
  return createZip(Object.entries(parts).map(([path, xml]) => ({
    path, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${xml}`,
  })));
}
