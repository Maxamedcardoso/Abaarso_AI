import fs from 'fs';
import path from 'path';

/**
 * CARDOSO AI — CLI Master Commands & Rules PDF Generator
 * Uses the single source of truth (`src/services/user-guide-pdf.service.ts` / `commands-catalog.ts`)
 * so the static PDF file ALWAYS contains every rule and every command in the codebase.
 */
export async function generateCommandsPDF() {
  let mod;
  try {
    mod = await import('../src/services/user-guide-pdf.service.js');
  } catch {
    mod = await import('../dist/services/user-guide-pdf.service.js');
  }

  const pdfBuffer = mod.generateMasterRulesAndCommandsPdfBuffer({
    subscriberName: 'CARDOSO AI — Mulkiilaha & Macmiisha',
    phone: process.env.ADMIN_PHONE_NUMBERS?.split(',')[0]?.replace(/\D/g, '') || '',
    category: 'personal',
    portalUrl: process.env.PUBLIC_URL ? `${process.env.PUBLIC_URL.replace(/\/+$/, '')}/rules` : '/rules',
  });

  const outputPath = path.resolve('./CARDOSO_AI_COMMANDS_GUIDE.pdf');
  fs.writeFileSync(outputPath, pdfBuffer);
  console.log(`✅ [PDF Generated] ${outputPath} (${pdfBuffer.length} bytes)`);
  return outputPath;
}

if (process.argv[1] && process.argv[1].endsWith('generate-commands-pdf.js')) {
  generateCommandsPDF().catch((err) => {
    console.error('❌ Failed generating PDF:', err);
    process.exit(1);
  });
}
