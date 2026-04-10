import { Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface SiteResult {
  name: string;
  status: string;
  pageData: any;
  screenshotPath?: string;
}

class DataReporter implements Reporter {
  private results: SiteResult[] = [];

  onTestEnd(test: TestCase, result: TestResult) {
    const name = test.title.replace('extract: ', '');
    const attachment = result.attachments.find(a => a.name.endsWith('-pageData.json'));
    let pageData = null;
    if (attachment?.body) {
      try { pageData = JSON.parse(attachment.body.toString()); } catch {}
    }
    this.results.push({
      name,
      status: result.status,
      pageData,
      screenshotPath: `screenshots/${name}-panel.png`,
    });
  }

  async onEnd() {
    const html = this.renderHTML();
    const outPath = path.resolve(__dirname, '../../test-results/extraction-report.html');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, html);
    console.log(`\n📊 Extraction report: ${outPath}\n`);
  }

  private renderHTML(): string {
    const sites = this.results.map(r => this.renderSite(r)).join('\n');
    return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Screen Agent — Extraction Report</title>
<style>
  body { font-family: -apple-system, system-ui, sans-serif; max-width: 1400px; margin: 2rem auto; padding: 0 1rem; background: #0f1115; color: #e5e7eb; }
  h1 { font-size: 1.5rem; margin-bottom: 2rem; }
  .site { background: #1a1d24; border: 1px solid #2a2f3a; border-radius: 12px; padding: 1.5rem; margin-bottom: 1.5rem; }
  .site h2 { margin: 0 0 0.5rem; font-size: 1.2rem; }
  .status-passed { color: #34d399; }
  .status-failed { color: #f87171; }
  .stats { display: flex; gap: 1.5rem; flex-wrap: wrap; margin: 1rem 0; font-size: 0.875rem; color: #9ca3af; }
  .stat { background: #0f1115; padding: 0.5rem 0.75rem; border-radius: 6px; }
  .group { margin: 1rem 0; }
  .group h3 { font-size: 0.875rem; text-transform: uppercase; color: #9ca3af; margin: 0 0 0.5rem; }
  .chips { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .chip { background: #2a2f3a; padding: 0.25rem 0.75rem; border-radius: 999px; font-size: 0.8125rem; }
  .chip.secondary { opacity: 0.5; }
  details summary { cursor: pointer; padding: 0.5rem 0; color: #60a5fa; }
  img { max-width: 400px; border: 1px solid #2a2f3a; border-radius: 8px; margin-top: 1rem; }
</style></head><body>
<h1>Screen Agent — Extraction Report</h1>
${sites}
</body></html>`;
  }

  private renderSite(r: SiteResult): string {
    if (!r.pageData) {
      return `<div class="site"><h2>${r.name} <span class="status-${r.status}">${r.status}</span></h2><p>No data captured.</p></div>`;
    }
    const items = r.pageData.interactiveElements || [];
    const byGroup: Record<string, any[]> = {};
    items.forEach((i: any) => {
      const k = `${i.landmark || 'other'} / ${i.group || '—'}`;
      (byGroup[k] = byGroup[k] || []).push(i);
    });
    const groups = Object.entries(byGroup).map(([name, list]) => `
      <div class="group">
        <h3>${name} (${list.length})</h3>
        <div class="chips">${list.map(i => `<span class="chip ${i.tier === 'secondary' ? 'secondary' : ''}">${escape(i.text)}</span>`).join('')}</div>
      </div>
    `).join('');
    return `<div class="site">
      <h2>${r.name} <span class="status-${r.status}">${r.status}</span></h2>
      <div class="stats">
        <div class="stat">Total: ${items.length}</div>
        <div class="stat">Primary: ${items.filter((i:any) => i.tier === 'primary').length}</div>
        <div class="stat">Secondary: ${items.filter((i:any) => i.tier === 'secondary').length}</div>
        <div class="stat">Landmarks: ${new Set(items.map((i:any) => i.landmark)).size}</div>
      </div>
      ${groups}
      <details><summary>Raw pageData JSON</summary><pre>${escape(JSON.stringify(r.pageData, null, 2))}</pre></details>
    </div>`;
  }
}

function escape(s: string): string {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

export default DataReporter;
