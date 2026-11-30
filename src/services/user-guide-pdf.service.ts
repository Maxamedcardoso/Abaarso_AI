import { BotCategory } from '../tenants/plan-catalog.js';
import {
  COMMAND_CATEGORIES,
  PLATFORM_RULES,
  getAllCommandsFlat,
  getCommandsCatalogSummary,
} from './commands-catalog.js';

export interface SubscriberGuidePdfInput {
  subscriberName: string;
  phone: string;
  category: BotCategory;
  portalUrl?: string;
  pairingCode?: string | null;
}

/**
 * Strips non-Latin1 characters (e.g. emojis) and normalizes Unicode punctuation
 * so built-in PDF Type1 /Helvetica and /Courier fonts render crisply in every PDF viewer.
 */
function toPdfSafeText(raw: string): string {
  return String(raw || '')
    .replace(/[—–]/g, '-')
    .replace(/[➔➜➝➞➡]/g, '->')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/•/g, '*')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapePdfLiteral(str: string): string {
  return toPdfSafeText(str)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapLine(text: string, maxChars: number): string[] {
  const words = toPdfSafeText(text).split(' ').filter(Boolean);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ` ${w}`;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function accentToRgb(accent: 'cyan' | 'emerald' | 'amber' | 'violet' | 'red'): [number, number, number] {
  switch (accent) {
    case 'emerald':
      return [16, 185, 129];
    case 'amber':
      return [245, 158, 11];
    case 'violet':
      return [139, 92, 246];
    case 'red':
      return [220, 38, 38];
    default:
      return [6, 182, 212];
  }
}

class CleanPdfDoc {
  private readonly pageWidth = 595.28;
  private readonly pageHeight = 841.89;
  private readonly margin = 34;
  private pages: string[] = [];
  private ops: string[] = [];
  private currentY = 841.89 - 34 - 44;

  public startNewPage(): void {
    if (this.ops.length > 0) {
      this.pages.push(this.ops.join('\n'));
      this.ops = [];
    }
    this.currentY = this.pageHeight - this.margin - 44;
  }

  public ensureSpace(needed: number): void {
    if (this.currentY - needed < this.margin + 28) {
      this.startNewPage();
    }
  }

  private setRgb(r: number, g: number, b: number, fill = true): void {
    this.ops.push(`${(r / 255).toFixed(3)} ${(g / 255).toFixed(3)} ${(b / 255).toFixed(3)} ${fill ? 'rg' : 'RG'}`);
  }

  public drawRect(
    x: number,
    y: number,
    w: number,
    h: number,
    fillColor: [number, number, number] | null,
    strokeColor: [number, number, number] | null = null,
    lineWidth = 1
  ): void {
    if (strokeColor) {
      this.setRgb(strokeColor[0], strokeColor[1], strokeColor[2], false);
      this.ops.push(`${lineWidth} w`);
    }
    if (fillColor) {
      this.setRgb(fillColor[0], fillColor[1], fillColor[2], true);
    }
    const op = fillColor && strokeColor ? 'B' : fillColor ? 'f' : 'S';
    this.ops.push(`${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${op}`);
  }

  public drawText(
    text: string,
    x: number,
    y: number,
    options: { bold?: boolean; mono?: boolean; size?: number; color?: [number, number, number] } = {}
  ): void {
    const font = options.bold ? '/F2' : options.mono ? '/F3' : '/F1';
    const size = options.size ?? 9.5;
    const color = options.color ?? [15, 23, 42];
    this.setRgb(color[0], color[1], color[2], true);
    const escaped = escapePdfLiteral(text);
    this.ops.push(`BT ${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${escaped}) Tj ET`);
  }

  public addSectionHeader(
    title: string,
    subtitle?: string,
    accent: [number, number, number] = [6, 182, 212]
  ): void {
    this.ensureSpace(44);
    this.currentY -= 8;
    this.drawRect(this.margin, this.currentY - 14, 4, 16, accent);
    this.drawText(title, this.margin + 10, this.currentY - 10, { bold: true, size: 11, color: [15, 23, 42] });
    this.currentY -= 17;
    if (subtitle) {
      const subLines = wrapLine(subtitle, 96).slice(0, 2);
      for (const sl of subLines) {
        this.drawText(sl, this.margin + 10, this.currentY - 2, { size: 8.2, color: [71, 85, 105] });
        this.currentY -= 10.5;
      }
    }
    this.currentY -= 2;
  }

  public addInfoBox(title: string, bodyLines: string[], accent: [number, number, number] = [6, 182, 212]): void {
    const wrapped: string[] = [];
    for (const raw of bodyLines) {
      wrapped.push(...wrapLine(raw, 90));
    }
    const h = 22 + wrapped.length * 11.5;
    this.ensureSpace(h + 8);
    const w = this.pageWidth - this.margin * 2;
    const y = this.currentY - h;
    this.drawRect(this.margin, y, w, h, [248, 250, 252], [203, 213, 225], 0.8);
    this.drawRect(this.margin, y, 4, h, accent);
    this.drawText(title, this.margin + 12, this.currentY - 13, { bold: true, size: 9.2, color: [15, 23, 42] });
    let lineY = this.currentY - 26;
    for (const line of wrapped) {
      this.drawText(line, this.margin + 12, lineY, { size: 8.2, color: [30, 41, 59] });
      lineY -= 11.5;
    }
    this.currentY = y - 7;
  }

  public addCommandCard(
    cmd: string,
    who: string,
    desc: string,
    example: string,
    note?: string,
    isNew?: boolean
  ): void {
    const descLines = wrapLine(desc, 92).slice(0, 3);
    const noteLines = note ? wrapLine(`Fiiro: ${note}`, 96).slice(0, 2) : [];
    const exText = toPdfSafeText(`Tusaale: ${example}`).slice(0, 96);
    const cardH = 34 + descLines.length * 10.5 + noteLines.length * 9.5;
    this.ensureSpace(cardH + 5);

    const w = this.pageWidth - this.margin * 2;
    const cardY = this.currentY - cardH;

    this.drawRect(this.margin, cardY, w, cardH, [248, 250, 252], [226, 232, 240], 0.75);

    // Dynamic width command pill (clamped so it never collides with role badge)
    const safeCmd = toPdfSafeText(cmd).slice(0, 52);
    const cmdPillW = Math.min(w - 150, Math.max(120, safeCmd.length * 4.8 + 18));
    this.drawRect(this.margin + 8, cardY + cardH - 16, cmdPillW, 13, [15, 23, 42]);
    this.drawText(safeCmd, this.margin + 13, cardY + cardH - 12.5, {
      bold: true,
      mono: true,
      size: 7.5,
      color: [56, 189, 248],
    });

    // Optional NEW pill
    if (isNew) {
      const newX = this.margin + 8 + cmdPillW + 5;
      if (newX + 34 < this.margin + w - 98) {
        this.drawRect(newX, cardY + cardH - 16, 32, 13, [6, 182, 212]);
        this.drawText('CUSUB', newX + 4, cardY + cardH - 12.5, { bold: true, size: 6.5, color: [255, 255, 255] });
      }
    }

    // Role Badge
    const isAdmin = /ADMIN|OWNER/i.test(who);
    const badgeColor: [number, number, number] = isAdmin ? [185, 28, 28] : [5, 150, 105];
    const badgeBg: [number, number, number] = isAdmin ? [254, 242, 242] : [236, 253, 245];
    const badgeW = 90;
    this.drawRect(this.margin + w - badgeW - 8, cardY + cardH - 16, badgeW, 13, badgeBg, badgeColor, 0.7);
    this.drawText(toPdfSafeText(who).slice(0, 18), this.margin + w - badgeW - 3, cardY + cardH - 12.5, {
      bold: true,
      size: 6.8,
      color: badgeColor,
    });

    // Description
    let dy = cardY + cardH - 27;
    for (const dl of descLines) {
      this.drawText(dl, this.margin + 10, dy, { size: 8, color: [30, 41, 59] });
      dy -= 10.5;
    }

    // Example line
    this.drawText(exText, this.margin + 10, dy - 1, { mono: true, size: 7.2, color: [71, 85, 105] });
    dy -= 10;

    // Optional note
    for (const nl of noteLines) {
      this.drawText(nl, this.margin + 10, dy, { size: 7.2, color: [180, 83, 9] });
      dy -= 9.5;
    }

    this.currentY = cardY - 5;
  }

  public addQuickTableRow(
    cmd: string,
    role: string,
    summary: string,
    isHeader = false,
    isEven = false
  ): void {
    const rowH = isHeader ? 16 : 13.5;
    this.ensureSpace(rowH + 2);
    const m = this.margin;
    const w = this.pageWidth - m * 2;
    const col1W = 155;
    const col2W = 78;
    const y = this.currentY - rowH;

    if (isHeader) {
      this.drawRect(m, y, w, rowH, [15, 23, 42]);
      this.drawText(cmd, m + 5, y + 5, { bold: true, size: 7.5, color: [255, 255, 255] });
      this.drawText(role, m + col1W + 5, y + 5, { bold: true, size: 7.5, color: [255, 255, 255] });
      this.drawText(summary, m + col1W + col2W + 5, y + 5, { bold: true, size: 7.5, color: [255, 255, 255] });
    } else {
      const bg: [number, number, number] = isEven ? [255, 255, 255] : [248, 250, 252];
      this.drawRect(m, y, w, rowH, bg, [226, 232, 240], 0.45);
      const isAdmin = /ADMIN|OWNER/i.test(role);
      this.drawText(toPdfSafeText(cmd).slice(0, 32), m + 4, y + 4, { bold: true, mono: true, size: 6.7, color: [15, 23, 42] });
      this.drawText(toPdfSafeText(role).slice(0, 15), m + col1W + 4, y + 4, {
        bold: true,
        size: 6.6,
        color: isAdmin ? [185, 28, 28] : [5, 150, 105],
      });
      this.drawText(toPdfSafeText(summary).slice(0, 68), m + col1W + col2W + 4, y + 4, {
        size: 6.8,
        color: [51, 65, 85],
      });
    }
    this.currentY = y;
  }

  public addCover(title: string, subtitle: string, metaLine: string): void {
    const w = this.pageWidth - this.margin * 2;
    const h = 84;
    const y = this.currentY - h;
    this.drawRect(this.margin, y, w, h, [15, 23, 42], [30, 41, 59], 1);
    this.drawRect(this.margin, y - 2, w, 2, [6, 182, 212]);
    this.drawText(title, this.margin + 14, this.currentY - 24, { bold: true, size: 13.5, color: [255, 255, 255] });
    this.drawText(subtitle, this.margin + 14, this.currentY - 43, { bold: true, size: 10, color: [56, 189, 248] });
    this.drawText(metaLine, this.margin + 14, this.currentY - 65, { size: 7.8, color: [203, 213, 225] });
    this.currentY = y - 12;
  }

  private renderChrome(pageIndex: number, totalPages: number): string {
    const savedOps = this.ops;
    const savedY = this.currentY;
    this.ops = [];

    const w = this.pageWidth;
    const h = this.pageHeight;
    const m = this.margin;
    this.drawRect(m, h - m - 22, w - m * 2, 22, [15, 23, 42]);
    this.drawRect(m, h - m - 24, w - m * 2, 2, [6, 182, 212]);
    this.drawText('CARDOSO AI - BUUGGA XEERARKA & DHAMMAAN AMARRADA (!RULES)', m + 10, h - m - 15, {
      bold: true,
      size: 8.2,
      color: [255, 255, 255],
    });
    this.drawText(`Bogga ${pageIndex + 1} / ${totalPages}`, w - m - 58, h - m - 15, {
      bold: true,
      size: 8,
      color: [56, 189, 248],
    });

    this.drawRect(m, m + 14, w - m * 2, 0.8, null, [203, 213, 225]);
    this.drawText('CARDOSO AI Multi-Tenant WhatsApp Platform | Qor !rules ama booqo /rules Dashboard-ka', m, m + 4, {
      size: 7.3,
      color: [100, 116, 139],
    });

    const chromeStr = this.ops.join('\n');
    this.ops = savedOps;
    this.currentY = savedY;
    return chromeStr;
  }

  public buildBuffer(): Buffer {
    if (this.ops.length > 0) {
      this.pages.push(this.ops.join('\n'));
      this.ops = [];
    }

    const totalPages = this.pages.length;
    const objects: string[] = [];
    const addObj = (content: string): number => {
      objects.push(content);
      return objects.length;
    };

    addObj('<< /Type /Catalog /Pages 2 0 R >>');
    objects.push('');
    addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
    addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold >>');

    const pageIds: number[] = [];
    for (let i = 0; i < totalPages; i++) {
      const chrome = this.renderChrome(i, totalPages);
      const stream = `${chrome}\n${this.pages[i]}`;
      const len = Buffer.byteLength(stream, 'latin1');
      const streamId = addObj(`<< /Length ${len} >>\nstream\n${stream}\nendstream`);
      const pageId = addObj(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.pageWidth} ${this.pageHeight}] /Contents ${streamId} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> >>`
      );
      pageIds.push(pageId);
    }

    objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>`;

    const chunks: string[] = ['%PDF-1.4\n'];
    const offsets: number[] = [0];
    let byteCursor = Buffer.byteLength(chunks[0], 'latin1');

    for (let i = 0; i < objects.length; i++) {
      offsets.push(byteCursor);
      const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
      chunks.push(entry);
      byteCursor += Buffer.byteLength(entry, 'latin1');
    }

    const xrefOffset = byteCursor;
    chunks.push(`xref\n0 ${objects.length + 1}\n`);
    chunks.push('0000000000 65535 f \n');
    for (let i = 1; i <= objects.length; i++) {
      chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
    }
    chunks.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

    return Buffer.from(chunks.join(''), 'latin1');
  }
}

/**
 * Generates a complete, zero-dependency Somali/English PDF User Guide & Official Rules Book
 * containing pairing steps, ALL platform rules, and EVERY command in the codebase.
 */
export function generateSubscriberGuidePdfBuffer(input: SubscriberGuidePdfInput): Buffer {
  const doc = new CleanPdfDoc();
  const summary = getCommandsCatalogSummary();
  const catLabel =
    input.category === 'business'
      ? 'Ganacsato & Dukaamo (Business Bot)'
      : input.category === 'education'
      ? 'Waxbarasho & Machadyo (Education Bot)'
      : 'Qof Caadi ah (Personal Assistant)';

  doc.addCover(
    'CARDOSO AI - BUUGGA XEERARKA & DHAMMAAN AMARRADA',
    `Soo Dhawoow: ${input.subscriberName} | Nooca: ${catLabel}`,
    `Lambar: +${input.phone || '--'} | ${summary.totalCommands} Amar (${summary.totalCategories} Qaybood) | ${summary.totalRules} Xeer | ${new Date().toISOString().slice(0, 10)}`
  );

  // ── 1. WhatsApp Pairing & Dashboard ────────────────────────────────────────
  doc.addSectionHeader(
    '1. SIDA WHATSAPP-KA LOOGU XIDHO (8-LAMBAR PAIRING CODE)',
    'Raac 4-tan tallaabo si aad bot-kaaga WhatsApp ugu shiddo daqiiqad gudaheed:',
    [16, 185, 129]
  );

  doc.addInfoBox('Tallaabooyinka Ku Xidhista WhatsApp & Web Dashboard:', [
    '1) Fur WhatsApp-ka taleefankaaga -> Saddexda dhibcood (ama Settings) -> Linked Devices.',
    '2) Taabo "Link a Device" kadibna hoosta ka dooro "Link with phone number instead".',
    input.pairingCode
      ? `3) Geli koodhkan 8-da god ah: ${input.pairingCode} (Haddii koodhku dhaco, WhatsApp qor !pair ama ka soo saar Dashboard-ka).`
      : '3) Geli koodhka 8-da lambar ah ee laguugu soo diray fariinta (ama WhatsApp qor !pair si aad mid cusub u hesho).',
    `4) Dashboard-ka & Qaybta Rules-ka: ${input.portalUrl || '/portal ama /rules'} (Halkaas ka arag dhammaan amarrada & xeerarka!).`,
  ], [16, 185, 129]);

  const roleNotes =
    input.category === 'business'
      ? [
          '* Gali alaabta, qiimaha & Zaad/eDahab gudaha Dashboard-ka (xitaa CSV/TXT/JSON ayaad Import ku soo gelin kartaa).',
          '* Delivery Labadaba: Bot-ku wuxuu yaqaan dhammaan magaalooyinka & xaafadaha Soomaalida.',
          '* Ka Hortagga Tuugada Rasiidhada: Hubinta SLSH vs USD, magaca meheradda & Tix-ka (hal rasiid 2 jeer ma maro!).',
          '* Orders Inbox: Dalab kasta & rasiid kasta Dashboard-ka ayuu toos ugu kaydsamaa.',
        ]
      : input.category === 'education'
      ? [
          '* Gali koorsooyinka, jadwalka, shuruudaha & kharashka gudaha Dashboard-ka.',
          '* Ardayda & waalidiinta ayuu u sharaxaa barnaamijyada, isagoo diiwaangelinaya ardayga raba inuu isqoro.',
        ]
      : [
          '* 100% Human WhatsApp Persona: Hadallo gaagaaban oo dabiici ah, stickers aamusan & Group Stealth (@all aamusnaan).',
          '* Away Mode & People Memory: Magaca & qofka uu yahay qofku wuu xasuusanayaa sheekadiisuna way xidhnaanaysaa.',
        ];

  doc.addInfoBox(`2. Waxqabadka Gaarka ah ee Qaybtaada (${catLabel}):`, roleNotes, [139, 92, 246]);

  // ── 2. Platform Rules & Security Architecture ──────────────────────────────
  doc.addSectionHeader(
    '3. XEERARKA RASMIGA AH, AMNIGA & ANTI-BAN (OFFICIAL RULES)',
    'Xeerarkan waxay ilaalinayaan amniga akoonkaaga, qarsoodigaaga & badbaadada lambarkaaga WhatsApp.',
    [220, 38, 38]
  );

  for (const rule of PLATFORM_RULES) {
    doc.addInfoBox(
      `[${rule.badge}] ${rule.title}`,
      [rule.summary, ...rule.points.map((p) => `* ${p}`)],
      accentToRgb(rule.accent)
    );
  }

  // ── 3. ALL Command Categories (Complete Inventory from Codebase) ───────────
  doc.startNewPage();
  for (let cIdx = 0; cIdx < COMMAND_CATEGORIES.length; cIdx++) {
    const cat = COMMAND_CATEGORIES[cIdx];
    doc.addSectionHeader(
      `QAYBTA ${cIdx + 1}: ${cat.title.toUpperCase()}`,
      cat.subtitle,
      accentToRgb(cat.accent)
    );
    for (const cmd of cat.commands) {
      doc.addCommandCard(cmd.cmd, `[${cmd.roleLabel}]`, cmd.desc, cmd.example, cmd.note, cmd.isNew);
    }
  }

  // ── 4. Compact Master Quick-Reference Table ────────────────────────────────
  doc.startNewPage();
  doc.addSectionHeader(
    'SHAXDA KOOBAN EE DHAMMAAN AMARRADA (MASTER QUICK REFERENCE)',
    `Wadarta: ${summary.totalCommands} amar (${summary.adminCommands} Admin | ${summary.publicCommands} Qof Kasta) - Dhammaan waa firfircoon yihiin.`,
    [6, 182, 212]
  );

  doc.addQuickTableRow('AMARKA (COMMAND)', 'CIDA LEH', 'SHAQADA UU QABANAYO', true);
  const flatCommands = getAllCommandsFlat();
  for (let i = 0; i < flatCommands.length; i++) {
    const c = flatCommands[i];
    doc.addQuickTableRow(c.cmd, c.roleLabel, c.desc, false, i % 2 === 0);
  }

  return doc.buildBuffer();
}

/**
 * Generates the standalone Master Rules & All Commands PDF (used by `/api/rules/pdf` and `!rules`).
 */
export function generateMasterRulesAndCommandsPdfBuffer(options?: {
  subscriberName?: string;
  phone?: string;
  category?: BotCategory;
  portalUrl?: string;
  pairingCode?: string | null;
}): Buffer {
  return generateSubscriberGuidePdfBuffer({
    subscriberName: options?.subscriberName || 'Mulkiilaha / Macmiilka CARDOSO AI',
    phone: options?.phone || '',
    category: options?.category || 'personal',
    portalUrl: options?.portalUrl || '/rules',
    pairingCode: options?.pairingCode ?? null,
  });
}
