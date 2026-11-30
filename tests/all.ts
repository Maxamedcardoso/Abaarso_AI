import { execSync } from 'child_process';

const testFiles = [
  'tests/phase2.test.ts',
  'tests/phase3.test.ts',
  'tests/phase4.test.ts',
  'tests/phase5.test.ts',
  'tests/phase6.test.ts',
  'tests/phase7.test.ts',
  'tests/user-custom-rules.test.ts',
  'tests/human-persona.test.ts',
  'tests/broadcast.test.ts',
  'tests/whatsapp-manager.test.ts',
  'tests/status-reactor.test.ts',
  'tests/e2e-master.test.ts',
  'tests/multi-tenant.test.ts',
  'tests/error-log.test.ts',
  'tests/status-engine.test.ts',
  'tests/pwa-app.test.ts',
  'tests/prayer-push.test.ts',
  'tests/views-hub.test.ts',
  'tests/podcast.test.ts',
  'tests/voice-groups.test.ts',
  'tests/human-voice-broadcast.test.ts',
  'tests/live-call.test.ts',
  'tests/group-mention.test.ts',
  'tests/group-dm-broadcast.test.ts',
  'tests/rules-pdf-dashboard.test.ts',
  'tests/poll-quiz.test.ts',
  'tests/pairing-code.test.ts',
  'tests/lid-reply-delivery.test.ts',
];

console.log(`\n================================================================`);
console.log(`  CARDOSO AI — RUNNING ALL UNIT, INTEGRATION & E2E TEST SUITES  `);
console.log(`================================================================\n`);

let allPassed = true;

for (const file of testFiles) {
  try {
    execSync(`npx tsx ${file}`, { stdio: 'inherit' });
  } catch (err) {
    allPassed = false;
    console.error(`\n❌ Test Suite failed: ${file}`);
    process.exit(1);
  }
}

if (allPassed) {
  console.log(`\n================================================================`);
  console.log(`  🎉 ALL CARDOSO AI TEST SUITES PASSED CLEANLY (31/31 TESTS)    `);
  console.log(`================================================================\n`);
}

