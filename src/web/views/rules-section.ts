import {
  COMMAND_CATEGORIES,
  PLATFORM_RULES,
  getCommandsCatalogSummary,
} from '../../services/commands-catalog.js';
import { COMMON_CLIENT_JS, PWA_HEAD_TAGS, SAAS_STYLES } from './styles.js';

function esc(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getCopyCommandSnippet(cmd: string): string {
  // Pick the cleanest primary command token for 1-click copy
  const first = cmd.split(/\s+\/\s+/)[0].trim();
  return first.replace(/\s+\(Quote\)$/i, '').trim();
}

export interface RulesSectionOptions {
  pdfUrl?: string;
  instanceId?: string;
  showStandaloneLink?: boolean;
}

/**
 * Reusable, responsive, modern Rules & All Commands explorer embedded in
 * Admin Dashboard, Client Portal Dashboard, and standalone `/rules` page.
 */
export function renderRulesAndCommandsSection(options?: RulesSectionOptions): string {
  const pdfUrl = options?.pdfUrl || '/api/rules/pdf';
  const id = (options?.instanceId || 'rulesHub').replace(/[^a-zA-Z0-9_-]/g, '');
  const showStandaloneLink = options?.showStandaloneLink ?? false;
  const summary = getCommandsCatalogSummary();

  const rulesCardsHtml = PLATFORM_RULES.map(
    (rule) => `
      <article class="rule-card rule-accent-${esc(rule.accent)}">
        <div class="rule-card-head">
          <div class="rule-icon">${rule.icon}</div>
          <span class="pill pill-${rule.accent === 'emerald' ? 'green' : rule.accent}">${esc(rule.badge)}</span>
        </div>
        <h3 class="rule-title">${esc(rule.title)}</h3>
        <p class="rule-summary">${esc(rule.summary)}</p>
        <ul class="rule-points">
          ${rule.points.map((pt) => `<li>${esc(pt)}</li>`).join('')}
        </ul>
      </article>
    `
  ).join('');

  const catChipsHtml = [
    `<button type="button" class="filter-chip active" data-cat="all" onclick="window.__rulesFilter('${id}', { cat: 'all' }, this)">✨ Dhammaan (${summary.totalCommands})</button>`,
    ...COMMAND_CATEGORIES.map(
      (cat) =>
        `<button type="button" class="filter-chip" data-cat="${esc(cat.id)}" onclick="window.__rulesFilter('${id}', { cat: '${esc(cat.id)}' }, this)">${cat.icon} ${esc(cat.title.split('(')[0].trim())} (${cat.commands.length})</button>`
    ),
  ].join('');

  const categoriesHtml = COMMAND_CATEGORIES.map(
    (cat) => `
      <section class="cmd-cat-section" data-cat-section="${esc(cat.id)}">
        <div class="cmd-cat-header cmd-cat-accent-${esc(cat.accent)}">
          <div class="cmd-cat-icon">${cat.icon}</div>
          <div>
            <h3 class="cmd-cat-title">${esc(cat.title)}</h3>
            <p class="cmd-cat-sub">${esc(cat.subtitle)}</p>
          </div>
          <span class="pill pill-muted cmd-cat-count" data-cat-count="${esc(cat.id)}">${cat.commands.length} amar</span>
        </div>
        <div class="cmd-grid">
          ${cat.commands
            .map((c) => {
              const isAdmin = c.role === 'admin' || c.role === 'owner';
              const copyVal = getCopyCommandSnippet(c.cmd);
              const searchBlob = `${c.cmd} ${c.desc} ${c.example} ${c.note || ''} ${c.roleLabel} ${cat.title}`.toLowerCase();
              return `
                <article
                  class="cmd-card"
                  data-role="${isAdmin ? 'admin' : 'public'}"
                  data-cat="${esc(cat.id)}"
                  data-search="${esc(searchBlob)}"
                >
                  <div class="cmd-card-top">
                    <div class="cmd-pill-wrap">
                      <code class="cmd-pill">${esc(c.cmd)}</code>
                      ${c.isNew ? '<span class="cmd-new-badge">CUSUB</span>' : ''}
                    </div>
                    <div class="cmd-card-actions">
                      <span class="pill ${isAdmin ? 'pill-red' : 'pill-green'} cmd-role-pill">${isAdmin ? '🔐' : '🌐'} ${esc(c.roleLabel)}</span>
                      <button
                        type="button"
                        class="cmd-copy-btn"
                        title="Koobi amarka"
                        data-copy="${esc(copyVal)}"
                        onclick="copyText(this.getAttribute('data-copy'), 'Amarka waa la koobiyey: ' + this.getAttribute('data-copy'))"
                      >📋 Copy</button>
                    </div>
                  </div>
                  <p class="cmd-desc">${esc(c.desc)}</p>
                  <div class="cmd-example">
                    <span class="cmd-example-label">Tusaale:</span>
                    <code>${esc(c.example)}</code>
                  </div>
                  ${c.note ? `<div class="cmd-note">💡 ${esc(c.note)}</div>` : ''}
                </article>
              `;
            })
            .join('')}
        </div>
      </section>
    `
  ).join('');

  return `
    <div class="rules-explorer" id="${id}" data-active-cat="all" data-active-role="all">
      <!-- Modern Hero Header -->
      <section class="rules-hero">
        <div class="rules-hero-content">
          <div class="rules-hero-badges">
            <span class="pill pill-cyan">📘 Official Guide &amp; Rules</span>
            <span class="pill pill-green">✅ ${summary.totalCommands} Amar oo Firfircoon</span>
            <span class="pill pill-violet">🛡️ ${summary.totalRules} Xeer oo Muhiim ah</span>
          </div>
          <h2 class="rules-hero-title">Xeerarka Rasmiga ah &amp; Dhammaan Amarrada CARDOSO AI</h2>
          <p class="rules-hero-sub">
            Halkan waxaa ku wada urursan dhammaan amarradii hore iyo kuwa cusub ee koodhka ku jira
            (<code>!dir-group</code>, <code>!jooji-group</code>, <code>!off group</code>, <code>!rules</code>, <code>!podcast</code>, <code>!view</code>, <code>!maamul</code> iwm).
            WhatsApp-kaaga ku qor <code>!rules</code> si PDF-kan toos laguugu soo diro!
          </p>
        </div>
        <div class="rules-hero-cta">
          <a href="${esc(pdfUrl)}" class="btn btn-primary" download="CARDOSO_AI_Rules_iyo_Amarrada.pdf">
            📄 Soo Deji PDF Buuxa
          </a>
          <button type="button" class="btn btn-emerald" onclick="copyText('!rules', '!rules waa la koobiyey — WhatsApp ku qor!')">
            📋 Copy <code>!rules</code>
          </button>
          ${showStandaloneLink ? `<a href="/rules" target="_blank" class="btn btn-ghost">↗️ Bog Gaar ah (/rules)</a>` : ''}
        </div>
      </section>

      <!-- Section 1: Platform Rules & Safety -->
      <div class="rules-section-heading">
        <div>
          <h3>🛡️ Xeerarka &amp; Nidaamka Badbaadada (Platform Rules)</h3>
          <p>Xeerarka aasaasiga ah ee amniga, qarsoodiga group-yada, iyo ilaalinta Anti-Ban.</p>
        </div>
      </div>
      <section class="rules-grid">
        ${rulesCardsHtml}
      </section>

      <!-- Section 2: Interactive Commands Directory -->
      <div class="rules-section-heading" style="margin-top:2rem;">
        <div>
          <h3>⚡ Liiska Dhammaan Amarrada (${summary.totalCommands} Amar — ${summary.totalCategories} Qaybood)</h3>
          <p>Raadi amar kasta, kala shaandhee Admin vs Dadweyne, ama hal gujis ku koobi amarka.</p>
        </div>
        <span class="pill pill-cyan" id="${id}-matchCount">${summary.totalCommands} amar ayaa muuqda</span>
      </div>

      <!-- Sticky Search & Filters Toolbar -->
      <div class="rules-toolbar glass-card">
        <div class="rules-toolbar-top">
          <div class="rules-search-wrap">
            <span class="rules-search-icon">🔍</span>
            <input
              type="search"
              class="field rules-search-input"
              id="${id}-search"
              placeholder="Raadi amar ama shaqo... (tusaale: !dir-group, !off group, !podcast, !status, !kick)"
              oninput="window.__rulesFilter('${id}', { q: this.value })"
            />
          </div>
          <div class="rules-role-switch" role="group" aria-label="Filter by role">
            <button type="button" class="role-pill-btn active" data-role="all" onclick="window.__rulesFilter('${id}', { role: 'all' }, this)">Dhammaan</button>
            <button type="button" class="role-pill-btn" data-role="admin" onclick="window.__rulesFilter('${id}', { role: 'admin' }, this)">🔐 Admin (${summary.adminCommands})</button>
            <button type="button" class="role-pill-btn" data-role="public" onclick="window.__rulesFilter('${id}', { role: 'public' }, this)">🌐 Qof Kasta (${summary.publicCommands})</button>
          </div>
        </div>
        <div class="filter-chips" id="${id}-chips">
          ${catChipsHtml}
        </div>
      </div>

      <!-- Command Categories & Cards -->
      <div class="cmd-categories-wrap" id="${id}-list">
        ${categoriesHtml}
      </div>

      <div class="glass-card rules-empty-state" id="${id}-empty" style="display:none;">
        <div style="font-size:2rem;margin-bottom:0.4rem;">🔎</div>
        <div style="font-weight:800;margin-bottom:0.25rem;">Amar ku habboon lama helin</div>
        <div style="font-size:0.86rem;color:var(--text-muted);margin-bottom:0.85rem;">Isku day erey kale ama dib u fur dhammaan qaybaha.</div>
        <button type="button" class="btn btn-primary btn-sm" onclick="window.__rulesReset('${id}')">🔄 Muuji Dhammaan Amarrada</button>
      </div>
    </div>

    <script>
      if (!window.__rulesFilter) {
        window.__rulesFilter = function(rootId, patch, clickedBtn) {
          var root = document.getElementById(rootId);
          if (!root) return;
          if (patch && patch.cat !== undefined) {
            root.setAttribute('data-active-cat', patch.cat);
            root.querySelectorAll('.filter-chip').forEach(function(b) {
              b.classList.toggle('active', b.getAttribute('data-cat') === patch.cat);
            });
          }
          if (patch && patch.role !== undefined) {
            root.setAttribute('data-active-role', patch.role);
            root.querySelectorAll('.role-pill-btn').forEach(function(b) {
              b.classList.toggle('active', b.getAttribute('data-role') === patch.role);
            });
          }
          var searchInput = document.getElementById(rootId + '-search');
          var q = (patch && patch.q !== undefined ? patch.q : (searchInput ? searchInput.value : '')).trim().toLowerCase();
          var activeCat = root.getAttribute('data-active-cat') || 'all';
          var activeRole = root.getAttribute('data-active-role') || 'all';

          var totalVisible = 0;
          root.querySelectorAll('[data-cat-section]').forEach(function(sec) {
            var secCat = sec.getAttribute('data-cat-section');
            var catMatches = activeCat === 'all' || activeCat === secCat;
            var visibleInCat = 0;
            sec.querySelectorAll('.cmd-card').forEach(function(card) {
              var roleMatches = activeRole === 'all' || card.getAttribute('data-role') === activeRole;
              var textMatches = !q || (card.getAttribute('data-search') || '').indexOf(q) !== -1;
              var show = catMatches && roleMatches && textMatches;
              card.style.display = show ? '' : 'none';
              if (show) { visibleInCat++; totalVisible++; }
            });
            sec.style.display = visibleInCat > 0 ? '' : 'none';
            var countBadge = sec.querySelector('[data-cat-count]');
            if (countBadge) countBadge.textContent = visibleInCat + ' amar';
          });

          var matchEl = document.getElementById(rootId + '-matchCount');
          if (matchEl) matchEl.textContent = totalVisible + ' amar ayaa muuqda';
          var emptyEl = document.getElementById(rootId + '-empty');
          if (emptyEl) emptyEl.style.display = totalVisible === 0 ? 'block' : 'none';
        };

        window.__rulesReset = function(rootId) {
          var searchInput = document.getElementById(rootId + '-search');
          if (searchInput) searchInput.value = '';
          window.__rulesFilter(rootId, { cat: 'all', role: 'all', q: '' });
        };
      }
    </script>
  `;
}

/**
 * Renders the standalone, mobile-first responsive `/rules` page.
 */
export function renderRulesStandalonePageHTML(): string {
  return `<!DOCTYPE html>
<html lang="so">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CARDOSO AI — Xeerarka &amp; Dhammaan Amarrada (!rules)</title>
  ${PWA_HEAD_TAGS}
  <style>${SAAS_STYLES}</style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <div class="brand-mark">📘</div>
      <div>
        <h1>CARDOSO <span>AI</span> Rules &amp; Amarrada</h1>
        <p>Hagaha Rasmiga ah ee Xeerarka &amp; Dhammaan Amarrada WhatsApp Bot-ka</p>
      </div>
    </div>
    <div class="topbar-actions">
      <a href="/api/rules/pdf" class="btn btn-primary btn-sm" download="CARDOSO_AI_Rules_iyo_Amarrada.pdf">📄 Soo Deji PDF</a>
      <a href="/app" class="btn btn-emerald btn-sm">📱 Fur AI App</a>
      <a href="/portal" class="btn btn-ghost btn-sm">🔑 Portal</a>
      <a href="/admin" class="btn btn-ghost btn-sm">👑 Admin</a>
    </div>
  </header>

  <main class="container">
    ${renderRulesAndCommandsSection({ pdfUrl: '/api/rules/pdf', instanceId: 'standaloneRules', showStandaloneLink: false })}
  </main>

  <div id="toastBanner" class="toast-banner"></div>
  <script>
    ${COMMON_CLIENT_JS}
  </script>
</body>
</html>`;
}
