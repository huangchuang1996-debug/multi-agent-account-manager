#!/usr/bin/env node
// Offline static validator for the parameterized R76 candidate-build workflow.
// It validates policy and reproducibility markers only; it is not a compiler,
// not a GitHub Actions runner, and not physical-package acceptance evidence.

import {readFileSync} from 'node:fs';

const workflowPath = process.argv[2] ?? '.github/workflows/r76-build-960762f.yml';
const text = readFileSync(workflowPath, 'utf8');
const checks = [];
const check = (name, ok, detail = '') => checks.push({name, ok: Boolean(ok), detail});
const count = (re) => (text.match(re) ?? []).length;

const jobs = ['validate', 'macos-dmg', 'windows-nsis', 'ios-device'];
const checkoutOrderScripts = (() => {
  const lines = text.split(/\r?\n/);
  return jobs.map((job) => {
    const jobStart = lines.findIndex((line) => line === `  ${job}:`);
    if (jobStart < 0) return '';
    let jobEnd = lines.length;
    for (let i = jobStart + 1; i < lines.length; i += 1) {
      if (/^  [A-Za-z0-9_-]+:\s*$/.test(lines[i])) {
        jobEnd = i;
        break;
      }
    }
    const stepIndex = lines.findIndex((line, index) => index > jobStart && index < jobEnd && line === '      - name: Verify immutable checkout');
    const runIndex = lines.findIndex((line, index) => index > stepIndex && index < jobEnd && line === '        run: |');
    if (stepIndex < 0 || runIndex < 0) return '';
    const body = [];
    for (let i = runIndex + 1; i < jobEnd; i += 1) {
      if (!lines[i].startsWith('          ')) break;
      body.push(lines[i].slice(10));
    }
    return body.join('\n');
  });
})();

const hasWriteBeforeCleanAssertion = (script) => {
  const lines = script.split(/\r?\n/);
  const cleanIndex = lines.findIndex((line) => {
    const t = line.trim();
    return t === 'test -z "$status_before_write"' || t === 'test -z "$(git status --porcelain)"';
  });
  const writeIndex = lines.findIndex((line) => {
    const t = line.trim();
    return /^mkdir\s/.test(t) || /^cp\s/.test(t) || /^touch\s/.test(t) || /\btee\s+(?:-a\s+)?evidence\//.test(t) || />\s*evidence\//.test(t);
  });
  return cleanIndex < 0 || (writeIndex >= 0 && writeIndex < cleanIndex);
};

check('workflow_dispatch present', /^  workflow_dispatch:/m.test(text));
check('no automatic push trigger', !/^  push:/m.test(text));
check('no pull_request trigger', !/^  pull_request(_target)?:/m.test(text));
check('no schedule trigger', !/^  schedule:/m.test(text));
check('candidate commit input required without default SHA', /      commit:\n        description: 'Full lowercase 40-hex candidate commit SHA/.test(text) && /      commit:[\s\S]*?default: ''/.test(text));
check('candidate tree input required without default SHA', /      tree:\n        description: 'Full lowercase 40-hex tree SHA/.test(text) && /      tree:[\s\S]*?default: ''/.test(text));
check('old integration commit not hardcoded', !text.includes('960762fb1a909c3acc1384c2b4bdebc9242ea7d1'));
check('old integration tree not hardcoded', !text.includes('9ccfb02ed6d3b2de978e8acfbe5e9d7350d35bea'));
check('preflight validates full lowercase commit SHA', text.includes('printf \'%s\' "$INPUT_COMMIT" | grep -Eq \'^[0-9a-f]{40}$\''));
check('preflight validates full lowercase tree SHA', text.includes('printf \'%s\' "$INPUT_TREE" | grep -Eq \'^[0-9a-f]{40}$\''));
check('preflight exports commit and tree', text.includes('echo "commit=$INPUT_COMMIT" >> "$GITHUB_OUTPUT"') && text.includes('echo "tree=$INPUT_TREE" >> "$GITHUB_OUTPUT"'));
check('one-time authorization gate required', text.includes('INPUT_CONFIRMATION') && text.includes('AUTHORIZED-NO-EXTRA-COST'));
check('repository locked', text.includes("EXPECTED_REPOSITORY: 'huangchuang1996-debug/prism-brain'") && text.includes('test "$REPOSITORY" = "$EXPECTED_REPOSITORY"'));
check('minimal top-level read permission', /^permissions:\n  contents: read$/m.test(text));
check('no secrets context', !/secrets\./.test(text));
check('no persistent checkout credentials', count(/persist-credentials: false/g) === 4, `count=${count(/persist-credentials: false/g)}`);
check('checkout exact candidate sha in every build job', count(/ref: \$\{\{ needs\.preflight\.outputs\.commit \}\}/g) === 4, `count=${count(/ref: \$\{\{ needs\.preflight\.outputs\.commit \}\}/g)}`);
check('candidate commit env supplied in four verify steps', count(/EXPECTED_COMMIT: \$\{\{ needs\.preflight\.outputs\.commit \}\}/g) === 4, `count=${count(/EXPECTED_COMMIT: \$\{\{ needs\.preflight\.outputs\.commit \}\}/g)}`);
check('candidate tree env supplied in four verify steps', count(/EXPECTED_TREE: \$\{\{ needs\.preflight\.outputs\.tree \}\}/g) === 4, `count=${count(/EXPECTED_TREE: \$\{\{ needs\.preflight\.outputs\.tree \}\}/g)}`);
check('immutable tree verification in every checkout job', count(/HEAD\^\{tree\}/g) >= 4, `count=${count(/HEAD\^\{tree\}/g)}`);
check('actions pinned to full commit sha', (() => {
  const uses = [...text.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
  return uses.length > 0 && uses.every((u) => /@[0-9a-f]{40}$/.test(u));
})());
check('node pinned', text.includes("NODE_VERSION: '22.20.0'"));
check('rust pinned', text.includes("RUST_VERSION: '1.92.0'"));
check('go pinned for ios sing-box', text.includes("GO_VERSION: '1.25.0'"));
check('xcodegen pinned and sha256 locked', text.includes("XCODEGEN_VERSION: '2.49.1'") && text.includes('85a9fc411a8d0c1679093b9cd56f6cc4d6b360758eb8a0819cc730e10730f63b'));
check('xcode path pinned', text.includes("XCODE_PATH: '/Applications/Xcode_16.4.app'"));
check('checkout status captured before clean assertion in four jobs', count(/status_before_write=\$\(git status --porcelain\)/g) === 4 && count(/test -z "\$status_before_write"/g) === 4, `captures=${count(/status_before_write=\$\(git status --porcelain\)/g)} assertions=${count(/test -z "\$status_before_write"/g)}`);
check('checkout evidence writes after clean assertion in four jobs', checkoutOrderScripts.length === 4 && checkoutOrderScripts.every((script) => script && !hasWriteBeforeCleanAssertion(script)));
check('job timeouts present for all five jobs', count(/timeout-minutes:/g) === 5, `count=${count(/timeout-minutes:/g)}`);
check('artifact retention is one day in all upload steps', count(/retention-days: 1/g) === 4, `count=${count(/retention-days: 1/g)}`);
check('artifact names do not hardcode integration short SHA', !text.includes('r76-960762f-'));
check('validation evidence job separated', /01-rust-ts-types-and-regression/.test(text));
check('macos dmg evidence job separated', /02-macos-universal-dmg-compile-package/.test(text));
check('windows nsis evidence job separated', /03-windows-nsis-compile-package/.test(text));
check('ios device evidence job separated', /04-ios-device-compile-package-unsigned-audit/.test(text));
const desktopBuildLines = [...text.matchAll(/npm run tauri -- build[^\n]*/g)].map((match) => match[0]);
check('desktop builds use tauri.desktop.conf.json overlay', desktopBuildLines.length === 2 && desktopBuildLines.every((line) => line.includes('--config src-tauri/tauri.desktop.conf.json')), `lines=${desktopBuildLines.length}`);
check('desktop builds use ci and locked cargo flags', desktopBuildLines.length === 2 && desktopBuildLines.every((line) => line.includes('--ci -- --locked')), `lines=${desktopBuildLines.length}`);
check('desktop targets explicit', desktopBuildLines.some((line) => line.includes('--target universal-apple-darwin')) && desktopBuildLines.some((line) => line.includes('--target x86_64-pc-windows-msvc')));
const macosSection = text.match(/^  macos-dmg:[\s\S]*?(?=^  windows-nsis:)/m)?.[0] ?? '';
const windowsSection = text.match(/^  windows-nsis:[\s\S]*?(?=^  ios-device:)/m)?.[0] ?? '';
check('sing-box sidecar fetch present in desktop jobs', macosSection.includes('node scripts/fetch-sing-box.mjs --targets aarch64-apple-darwin,x86_64-apple-darwin') && windowsSection.includes('node scripts/fetch-sing-box.mjs --targets x86_64-pc-windows-msvc'));
check('sing-box fetch runs before desktop tauri build', (() => {
  const orderOk = (section) => {
    const fetchIndex = section.indexOf('node scripts/fetch-sing-box.mjs');
    const buildIndex = section.indexOf('npm run tauri -- build');
    return fetchIndex >= 0 && buildIndex > fetchIndex;
  };
  return orderOk(macosSection) && orderOk(windowsSection);
})());
check('sing-box hashes use non-secret vars and fail closed when unset', macosSection.includes('vars.SING_BOX_SHA256_AARCH64_APPLE_DARWIN') && macosSection.includes('vars.SING_BOX_SHA256_X86_64_APPLE_DARWIN') && windowsSection.includes('vars.SING_BOX_SHA256_X86_64_PC_WINDOWS_MSVC') && !/secrets\.SING_BOX/.test(text));
check('desktop artifact filenames gated to overlay delivery version', macosSection.includes('evidence/macos-delivery-version.txt') && windowsSection.includes('evidence/windows-delivery-version.txt') && count(/delivery_version_mismatch/g) === 2 && count(/artifact_filename_check=pass/g) === 2, `mismatch_count=${count(/delivery_version_mismatch/g)} pass_count=${count(/artifact_filename_check=pass/g)}`);
check('typescript typecheck captured', text.includes('typescript-typecheck.log'));
check('node regression captured', text.includes('node-regression.log'));
check('rust regression captured', text.includes('rust-regression.log'));
check('macos signature audit captured', text.includes('macos-signature-audit.txt'));
check('windows authenticode audit captured', text.includes('windows-authenticode-audit.txt'));
check('ios signing-strip script audit captured', text.includes('ios-signing-strip-script-audit.txt'));
check('ios output explicitly non-installable', text.includes('unsigned_ipa_cannot_count_as_installable_requires_authorized_external_signing'));
check('mac unsigned output not installable by default', text.includes('unsigned_or_unnotarized_cannot_count_as_installable'));
check('windows unsigned output not installable by default', text.includes('unsigned_cannot_count_as_installable'));
check('no release creation', !/gh\s+release|softprops\/action-gh-release|upload-release-asset/i.test(text));
check('no deployment commands', !/wrangler\s+deploy|\bscp\b|\bssh\b|rsync\s/i.test(text));
check('no package publishing', !/npm\s+publish|cargo\s+publish/i.test(text));
check('no workflow self-modification', !/\.github\/workflows.*(sed|cp|mv|write)/i.test(text));

let failed = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  if (!c.ok) failed += 1;
}
console.log(`STATIC_CONFIG_VALIDATION pass=${checks.length - failed} fail=${failed} file=${workflowPath}`);
if (failed) process.exit(1);
