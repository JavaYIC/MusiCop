import { readFile } from 'node:fs/promises';

// Keep the player bundle and CSP unchanged. The trusted test harness evaluates
// the local scanner only in its disposable Electron or browser profile.
export async function accessibilityAudit() {
  const active = process.argv.includes('--a11y');
  const axe = active ? await readFile(new URL(import.meta.resolve('axe-core/axe.min.js')), 'utf8') : '';
  let count = 0;
  return {
    async run(page, name, errors) {
      if (!active) return;
      if (!await page.evaluate(() => Boolean(window.axe))) await page.evaluate(axe);
      const findings = await page.evaluate(async () => {
        const result = await window.axe.run(document, { runOnly: {
          type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'],
        } });
        return result.violations.map(rule => ({
          rule: rule.id, count: rule.nodes.length,
          targets: rule.nodes.slice(0, 3).map(item => item.target.join(' ')),
          summary: rule.nodes[0]?.failureSummary?.slice(0, 220),
        }));
      });
      count++;
      if (findings.length) {
        console.warn(name, JSON.stringify(findings));
        errors.push({ name, findings });
      }
    },
    report() { if (active) console.log('axe-core pages and states scanned:', count); },
  };
}
