import { PWA_HEAD_TAGS, PWA_INSTALL_CLIENT_JS } from '../pwa-assets.js';

export { PWA_HEAD_TAGS, PWA_INSTALL_CLIENT_JS };

export const SAAS_STYLES = `
  :root {
    --bg: #070b14;
    --bg-soft: #0d1424;
    --card-bg: rgba(17, 25, 44, 0.78);
    --card-border: rgba(148, 163, 184, 0.14);
    --card-highlight: rgba(56, 189, 248, 0.24);
    --primary: #06b6d4;
    --primary-strong: #0891b2;
    --accent: #10b981;
    --violet: #8b5cf6;
    --warning: #f59e0b;
    --danger: #ef4444;
    --text-main: #f8fafc;
    --text-muted: #94a3b8;
    --input-bg: rgba(8, 13, 25, 0.85);
  }

  * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif; }

  body {
    background:
      radial-gradient(ellipse 80% 50% at 50% -10%, rgba(6, 182, 212, 0.18), transparent),
      radial-gradient(ellipse 60% 40% at 90% 10%, rgba(139, 92, 246, 0.12), transparent),
      var(--bg);
    color: var(--text-main);
    min-height: 100vh;
    padding-bottom: 4rem;
    line-height: 1.5;
  }

  header.topbar {
    position: sticky;
    top: 0;
    z-index: 50;
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
    justify-content: space-between;
    align-items: center;
    padding: 1rem 2rem;
    background: rgba(7, 11, 20, 0.84);
    backdrop-filter: blur(14px);
    border-bottom: 1px solid var(--card-border);
  }

  .brand { display: flex; align-items: center; gap: 0.85rem; }
  .brand-mark {
    width: 44px; height: 44px; border-radius: 13px;
    background: linear-gradient(135deg, #06b6d4, #3b82f6);
    display: flex; align-items: center; justify-content: center;
    font-size: 1.35rem; font-weight: 800; color: #fff;
    box-shadow: 0 6px 20px rgba(6, 182, 212, 0.35);
  }
  .brand h1 { font-size: 1.2rem; font-weight: 800; letter-spacing: -0.02em; }
  .brand h1 span { color: var(--primary); }
  .brand p { font-size: 0.78rem; color: var(--text-muted); }

  .container { max-width: 1280px; margin: 0 auto; padding: 1.75rem 1.25rem; }
  .container-narrow { max-width: 980px; margin: 0 auto; padding: 2rem 1.25rem; }

  .glass-card {
    background: var(--card-bg);
    backdrop-filter: blur(14px);
    border: 1px solid var(--card-border);
    border-radius: 16px;
    padding: 1.35rem;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
  }

  .card-title {
    font-size: 1.05rem;
    font-weight: 700;
    margin-bottom: 0.35rem;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.65rem;
  }

  .card-sub { font-size: 0.85rem; color: var(--text-muted); margin-bottom: 1.1rem; }

  .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.25rem; }
  .grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1rem; }
  .grid-4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1rem; }
  @media (max-width: 960px) {
    .grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .grid-3, .grid-2 { grid-template-columns: 1fr; }
    header.topbar { padding: 0.9rem 1rem; }
  }
  @media (max-width: 520px) {
    .grid-4 { grid-template-columns: 1fr; }
  }

  .kpi-box {
    background: linear-gradient(160deg, rgba(22, 33, 58, 0.85), rgba(11, 18, 34, 0.9));
    border: 1px solid var(--card-border);
    border-radius: 14px;
    padding: 1.1rem 1.2rem;
  }
  .kpi-label { font-size: 0.78rem; color: var(--text-muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .kpi-val { font-size: 1.85rem; font-weight: 800; margin-top: 0.25rem; color: #fff; }
  .kpi-foot { font-size: 0.78rem; color: var(--text-muted); margin-top: 0.25rem; }

  .pill {
    display: inline-flex; align-items: center; gap: 0.4rem;
    padding: 0.32rem 0.78rem; border-radius: 999px;
    font-size: 0.76rem; font-weight: 700; white-space: nowrap;
  }
  .pill-green { background: rgba(16, 185, 129, 0.16); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35); }
  .pill-amber { background: rgba(245, 158, 11, 0.16); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.35); }
  .pill-red { background: rgba(239, 68, 68, 0.16); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.35); }
  .pill-cyan { background: rgba(6, 182, 212, 0.16); color: #22d3ee; border: 1px solid rgba(6, 182, 212, 0.35); }
  .pill-violet { background: rgba(139, 92, 246, 0.18); color: #c4b5fd; border: 1px solid rgba(139, 92, 246, 0.35); }
  .pill-muted { background: rgba(148, 163, 184, 0.14); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.25); }

  .tabs-bar {
    display: flex; flex-wrap: wrap; gap: 0.5rem;
    margin-bottom: 1.4rem;
    padding: 0.4rem;
    background: rgba(12, 18, 33, 0.85);
    border: 1px solid var(--card-border);
    border-radius: 14px;
  }
  .tab-btn {
    border: none; background: transparent; color: var(--text-muted);
    padding: 0.6rem 1.05rem; border-radius: 10px;
    font-size: 0.86rem; font-weight: 700; cursor: pointer; transition: all 0.2s;
  }
  .tab-btn:hover { color: #fff; background: rgba(255, 255, 255, 0.05); }
  .tab-btn.active {
    background: linear-gradient(135deg, var(--primary), #2563eb);
    color: #fff;
    box-shadow: 0 4px 14px rgba(6, 182, 212, 0.28);
  }
  .tab-pane { display: none; }
  .tab-pane.active { display: block; }

  label.field-label { display: block; font-size: 0.8rem; font-weight: 600; color: #cbd5e1; margin-bottom: 0.35rem; }
  input.field, select.field, textarea.field {
    width: 100%; padding: 0.72rem 0.9rem;
    background: var(--input-bg);
    border: 1px solid var(--card-border);
    border-radius: 10px;
    color: var(--text-main);
    font-size: 0.9rem;
    outline: none;
    transition: border-color 0.2s, box-shadow 0.2s;
  }
  input.field:focus, select.field:focus, textarea.field:focus {
    border-color: var(--primary);
    box-shadow: 0 0 0 3px rgba(6, 182, 212, 0.16);
  }
  textarea.field { min-height: 110px; resize: vertical; }
  .form-group { margin-bottom: 0.95rem; }

  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 0.45rem;
    border: none; border-radius: 10px; padding: 0.65rem 1.15rem;
    font-size: 0.86rem; font-weight: 700; cursor: pointer; transition: all 0.18s;
    text-decoration: none;
  }
  .btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .btn-primary { background: linear-gradient(135deg, #06b6d4, #2563eb); color: #fff; }
  .btn-primary:hover:not(:disabled) { transform: translateY(-1px); box-shadow: 0 6px 18px rgba(6, 182, 212, 0.3); }
  .btn-emerald { background: linear-gradient(135deg, #10b981, #059669); color: #fff; }
  .btn-emerald:hover:not(:disabled) { transform: translateY(-1px); }
  .btn-danger { background: rgba(239, 68, 68, 0.18); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.35); }
  .btn-danger:hover:not(:disabled) { background: rgba(239, 68, 68, 0.3); }
  .btn-ghost { background: rgba(148, 163, 184, 0.12); color: #e2e8f0; border: 1px solid var(--card-border); }
  .btn-ghost:hover:not(:disabled) { background: rgba(148, 163, 184, 0.22); }
  .btn-sm { padding: 0.42rem 0.72rem; font-size: 0.78rem; border-radius: 8px; }

  .table-wrap { overflow-x: auto; border-radius: 12px; border: 1px solid var(--card-border); }
  table.saas-table { width: 100%; border-collapse: collapse; font-size: 0.84rem; }
  table.saas-table th {
    text-align: left; padding: 0.75rem 0.9rem;
    background: rgba(10, 16, 30, 0.9);
    color: var(--text-muted); font-weight: 700; font-size: 0.75rem; text-transform: uppercase;
    border-bottom: 1px solid var(--card-border);
  }
  table.saas-table td {
    padding: 0.8rem 0.9rem;
    border-bottom: 1px solid rgba(148, 163, 184, 0.08);
    vertical-align: middle;
  }
  table.saas-table tr:hover td { background: rgba(255, 255, 255, 0.02); }

  .pairing-code-box {
    background: rgba(6, 182, 212, 0.08);
    border: 1px dashed rgba(6, 182, 212, 0.45);
    border-radius: 14px;
    padding: 1.25rem;
    text-align: center;
    margin-top: 1rem;
  }
  .pairing-digits {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 2.15rem;
    font-weight: 800;
    letter-spacing: 0.18em;
    color: #22d3ee;
    margin: 0.4rem 0;
  }

  .progress-track { height: 8px; background: rgba(148, 163, 184, 0.14); border-radius: 999px; overflow: hidden; margin-top: 0.35rem; }
  .progress-fill { height: 100%; background: linear-gradient(90deg, #06b6d4, #10b981); border-radius: 999px; transition: width 0.3s ease; }

  .role-card {
    background: rgba(15, 23, 42, 0.72);
    border: 2px solid var(--card-border);
    border-radius: 16px;
    padding: 1.2rem;
    cursor: pointer;
    transition: all 0.2s ease;
    position: relative;
  }
  .role-card:hover { border-color: rgba(6, 182, 212, 0.5); transform: translateY(-2px); }
  .role-card.selected {
    border-color: var(--primary);
    background: linear-gradient(160deg, rgba(6, 182, 212, 0.16), rgba(37, 99, 235, 0.12));
    box-shadow: 0 10px 26px rgba(6, 182, 212, 0.2);
  }

  .toast-banner {
    position: fixed; bottom: 1.5rem; right: 1.5rem; z-index: 200;
    padding: 0.85rem 1.25rem; border-radius: 12px;
    background: #0f172a; border: 1px solid var(--primary);
    color: #fff; font-weight: 600; font-size: 0.88rem;
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
    display: none; max-width: 380px;
  }
  .toast-banner.show { display: block; animation: fadeInUp 0.2s ease; }
  @keyframes fadeInUp { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }

  .modal-backdrop {
    position: fixed; inset: 0; z-index: 150;
    background: rgba(2, 6, 15, 0.78); backdrop-filter: blur(6px);
    display: none; align-items: center; justify-content: center; padding: 1rem;
  }
  .modal-backdrop.open { display: flex; }
  .modal-box { max-width: 600px; width: 100%; max-height: 90vh; overflow-y: auto; }

  /* ─── Modern Responsive Polish & Rules / Commands Explorer ──────────────── */
  .topbar-actions {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    flex-wrap: wrap;
  }
  .glass-card {
    transition: border-color 0.2s ease, box-shadow 0.2s ease;
  }
  .glass-card:hover {
    border-color: rgba(148, 163, 184, 0.22);
  }
  .kpi-box {
    transition: transform 0.18s ease, border-color 0.18s ease;
  }
  .kpi-box:hover {
    transform: translateY(-2px);
    border-color: rgba(56, 189, 248, 0.3);
  }

  .rules-explorer {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }

  .rules-hero {
    position: relative;
    overflow: hidden;
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 1.25rem;
    padding: 1.65rem 1.75rem;
    border-radius: 20px;
    background:
      radial-gradient(circle at 90% 15%, rgba(6, 182, 212, 0.22), transparent 50%),
      radial-gradient(circle at 10% 90%, rgba(139, 92, 246, 0.18), transparent 50%),
      linear-gradient(145deg, rgba(15, 23, 42, 0.94), rgba(10, 16, 32, 0.96));
    border: 1px solid rgba(56, 189, 248, 0.26);
    box-shadow: 0 18px 42px rgba(0, 0, 0, 0.34);
  }
  .rules-hero-content { flex: 1 1 420px; min-width: 0; }
  .rules-hero-badges { display: flex; flex-wrap: wrap; gap: 0.45rem; margin-bottom: 0.7rem; }
  .rules-hero-title {
    font-size: clamp(1.25rem, 2.4vw, 1.7rem);
    font-weight: 800;
    letter-spacing: -0.02em;
    line-height: 1.25;
    margin-bottom: 0.5rem;
    color: #fff;
  }
  .rules-hero-sub {
    font-size: 0.9rem;
    color: #cbd5e1;
    line-height: 1.6;
    max-width: 700px;
  }
  .rules-hero-sub code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    background: rgba(6, 182, 212, 0.15);
    color: #38bdf8;
    padding: 0.12rem 0.42rem;
    border-radius: 6px;
    font-size: 0.82rem;
    font-weight: 700;
  }
  .rules-hero-cta {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
    align-items: center;
  }

  .rules-section-heading {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: flex-end;
    gap: 0.75rem;
  }
  .rules-section-heading h3 {
    font-size: 1.12rem;
    font-weight: 800;
    color: #fff;
    letter-spacing: -0.01em;
  }
  .rules-section-heading p {
    font-size: 0.84rem;
    color: var(--text-muted);
    margin-top: 0.18rem;
  }

  .rules-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 1rem;
  }
  .rule-card {
    background: linear-gradient(165deg, rgba(19, 29, 52, 0.88), rgba(10, 16, 30, 0.92));
    border: 1px solid var(--card-border);
    border-top: 3px solid var(--primary);
    border-radius: 16px;
    padding: 1.2rem;
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    transition: transform 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
  }
  .rule-card:hover {
    transform: translateY(-3px);
    box-shadow: 0 14px 30px rgba(0, 0, 0, 0.32);
  }
  .rule-accent-cyan { border-top-color: #06b6d4; }
  .rule-accent-emerald { border-top-color: #10b981; }
  .rule-accent-amber { border-top-color: #f59e0b; }
  .rule-accent-violet { border-top-color: #8b5cf6; }
  .rule-accent-red { border-top-color: #ef4444; }

  .rule-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }
  .rule-icon {
    width: 38px;
    height: 38px;
    border-radius: 11px;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.2rem;
  }
  .rule-title { font-size: 0.98rem; font-weight: 800; color: #f8fafc; line-height: 1.35; }
  .rule-summary { font-size: 0.83rem; color: #cbd5e1; line-height: 1.5; }
  .rule-points {
    margin: 0.25rem 0 0 1.05rem;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    font-size: 0.8rem;
    color: var(--text-muted);
    line-height: 1.48;
  }

  .rules-toolbar {
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
    padding: 1.05rem 1.15rem;
  }
  .rules-toolbar-top {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    align-items: center;
    justify-content: space-between;
  }
  .rules-search-wrap {
    position: relative;
    flex: 1 1 300px;
    min-width: 0;
  }
  .rules-search-icon {
    position: absolute;
    left: 0.85rem;
    top: 50%;
    transform: translateY(-50%);
    font-size: 0.92rem;
    opacity: 0.75;
    pointer-events: none;
  }
  .rules-search-input {
    padding-left: 2.35rem !important;
  }

  .rules-role-switch {
    display: inline-flex;
    gap: 0.3rem;
    padding: 0.28rem;
    background: rgba(7, 11, 20, 0.88);
    border: 1px solid var(--card-border);
    border-radius: 12px;
    flex-wrap: wrap;
  }
  .role-pill-btn {
    border: none;
    background: transparent;
    color: var(--text-muted);
    padding: 0.44rem 0.78rem;
    border-radius: 9px;
    font-size: 0.78rem;
    font-weight: 700;
    cursor: pointer;
    transition: all 0.18s;
    white-space: nowrap;
  }
  .role-pill-btn:hover { color: #fff; }
  .role-pill-btn.active {
    background: linear-gradient(135deg, #06b6d4, #2563eb);
    color: #fff;
    box-shadow: 0 3px 10px rgba(6, 182, 212, 0.28);
  }

  .filter-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
  }
  .filter-chip {
    border: 1px solid var(--card-border);
    background: rgba(15, 23, 42, 0.75);
    color: #cbd5e1;
    padding: 0.42rem 0.8rem;
    border-radius: 999px;
    font-size: 0.77rem;
    font-weight: 700;
    cursor: pointer;
    transition: all 0.18s;
    white-space: nowrap;
  }
  .filter-chip:hover {
    border-color: rgba(56, 189, 248, 0.45);
    color: #fff;
  }
  .filter-chip.active {
    background: rgba(6, 182, 212, 0.2);
    border-color: #06b6d4;
    color: #38bdf8;
    box-shadow: 0 0 0 1px rgba(6, 182, 212, 0.25);
  }

  .cmd-categories-wrap {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }
  .cmd-cat-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.8rem;
    margin-bottom: 0.85rem;
    padding: 0.85rem 1rem;
    border-radius: 14px;
    background: rgba(13, 20, 38, 0.86);
    border: 1px solid var(--card-border);
    border-left: 4px solid var(--primary);
  }
  .cmd-cat-accent-cyan { border-left-color: #06b6d4; }
  .cmd-cat-accent-emerald { border-left-color: #10b981; }
  .cmd-cat-accent-amber { border-left-color: #f59e0b; }
  .cmd-cat-accent-violet { border-left-color: #8b5cf6; }
  .cmd-cat-accent-red { border-left-color: #ef4444; }
  .cmd-cat-icon { font-size: 1.45rem; line-height: 1; }
  .cmd-cat-title { font-size: 1rem; font-weight: 800; color: #fff; }
  .cmd-cat-sub { font-size: 0.8rem; color: var(--text-muted); margin-top: 0.12rem; }
  .cmd-cat-count { margin-left: auto; }

  .cmd-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.9rem;
  }
  .cmd-card {
    background: rgba(15, 23, 42, 0.78);
    border: 1px solid var(--card-border);
    border-radius: 14px;
    padding: 1rem 1.05rem;
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    transition: transform 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
  }
  .cmd-card:hover {
    transform: translateY(-2px);
    border-color: rgba(56, 189, 248, 0.38);
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.28);
  }
  .cmd-card-top {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.5rem;
  }
  .cmd-pill-wrap {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    min-width: 0;
  }
  .cmd-pill {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.82rem;
    font-weight: 800;
    color: #38bdf8;
    background: rgba(7, 11, 20, 0.95);
    border: 1px solid rgba(56, 189, 248, 0.3);
    padding: 0.26rem 0.62rem;
    border-radius: 8px;
    word-break: break-word;
  }
  .cmd-new-badge {
    font-size: 0.65rem;
    font-weight: 800;
    letter-spacing: 0.04em;
    color: #fff;
    background: linear-gradient(135deg, #06b6d4, #10b981);
    padding: 0.18rem 0.46rem;
    border-radius: 999px;
  }
  .cmd-card-actions {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex-shrink: 0;
  }
  .cmd-role-pill { font-size: 0.69rem; padding: 0.2rem 0.55rem; }
  .cmd-copy-btn {
    border: 1px solid var(--card-border);
    background: rgba(148, 163, 184, 0.12);
    color: #e2e8f0;
    border-radius: 8px;
    padding: 0.25rem 0.58rem;
    font-size: 0.72rem;
    font-weight: 700;
    cursor: pointer;
    transition: all 0.16s;
  }
  .cmd-copy-btn:hover {
    background: rgba(6, 182, 212, 0.22);
    border-color: #06b6d4;
    color: #fff;
  }
  .cmd-desc {
    font-size: 0.85rem;
    color: #e2e8f0;
    line-height: 1.5;
  }
  .cmd-example {
    background: rgba(7, 11, 20, 0.72);
    border: 1px solid rgba(148, 163, 184, 0.12);
    border-radius: 9px;
    padding: 0.45rem 0.68rem;
    font-size: 0.78rem;
    color: #94a3b8;
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    align-items: baseline;
  }
  .cmd-example-label { font-weight: 700; color: #64748b; }
  .cmd-example code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #a5f3fc;
    word-break: break-word;
  }
  .cmd-note {
    font-size: 0.77rem;
    color: #fbbf24;
    background: rgba(245, 158, 11, 0.09);
    border: 1px solid rgba(245, 158, 11, 0.22);
    border-radius: 8px;
    padding: 0.4rem 0.65rem;
    line-height: 1.45;
  }
  .rules-empty-state {
    text-align: center;
    padding: 2.2rem 1.25rem;
  }

  /* ─── Mobile & Tablet Responsive Enhancements ───────────────────────────── */
  @media (max-width: 1080px) {
    .rules-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 768px) {
    .container { padding: 1.1rem 0.85rem; }
    .glass-card { padding: 1.05rem; border-radius: 14px; }
    .tabs-bar {
      flex-wrap: nowrap;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      scrollbar-width: none;
      gap: 0.35rem;
    }
    .tabs-bar::-webkit-scrollbar { display: none; }
    .tab-btn { flex: 0 0 auto; white-space: nowrap; padding: 0.55rem 0.9rem; font-size: 0.82rem; }
    .rules-hero { padding: 1.25rem 1.15rem; }
    .rules-grid { grid-template-columns: 1fr; }
    .cmd-grid { grid-template-columns: 1fr; }
    .filter-chips {
      flex-wrap: nowrap;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      padding-bottom: 0.25rem;
      scrollbar-width: none;
    }
    .filter-chips::-webkit-scrollbar { display: none; }
    .cmd-cat-count { margin-left: 0; }
    .toast-banner { left: 1rem; right: 1rem; bottom: 1rem; max-width: none; }
  }
  @media (max-width: 520px) {
    header.topbar { padding: 0.8rem 0.85rem; gap: 0.7rem; }
    .brand-mark { width: 38px; height: 38px; font-size: 1.15rem; }
    .brand h1 { font-size: 1.05rem; }
    .rules-hero-cta { width: 100%; }
    .rules-hero-cta .btn { flex: 1 1 auto; }
    .rules-role-switch { width: 100%; justify-content: space-between; }
    .role-pill-btn { flex: 1 1 auto; text-align: center; }
  }
`;

export const COMMON_CLIENT_JS = `
  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let _toastTimer = null;
  function showToast(msg, isError) {
    const el = document.getElementById('toastBanner');
    if (!el) return;
    el.textContent = msg;
    el.style.borderColor = isError ? '#ef4444' : '#06b6d4';
    el.classList.add('show');
    if (_toastTimer) clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => el.classList.remove('show'), 4200);
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('✅ ' + (label || 'Waa la koobiyey!'));
    } catch {
      showToast(text);
    }
  }

  function formatDaysLeft(expiresAt) {
    if (!expiresAt) return 'Aan dhicin (Lifetime)';
    const diff = expiresAt - Date.now();
    if (diff <= 0) return 'Wuu dhammaaday';
    const days = Math.ceil(diff / (24 * 60 * 60 * 1000));
    return days + ' maalmood';
  }

  function categoryBadge(cat) {
    if (cat === 'business') return '<span class="pill pill-amber">🛍️ Ganacsato</span>';
    if (cat === 'education') return '<span class="pill pill-violet">🎓 Waxbarasho</span>';
    return '<span class="pill pill-cyan">👤 Qof Caadi ah</span>';
  }

  function statusBadge(st) {
    if (st === 'active') return '<span class="pill pill-green">● ACTIVE</span>';
    if (st === 'pending') return '<span class="pill pill-amber">⏳ PENDING</span>';
    if (st === 'expired') return '<span class="pill pill-red">⏰ EXPIRED</span>';
    if (st === 'suspended') return '<span class="pill pill-red">⛔ SUSPENDED</span>';
    return '<span class="pill pill-muted">' + escapeHtml(st) + '</span>';
  }

  function _splitDelimitedRow(line, sep) {
    const cells = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === sep && !inQuotes) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  }

  function parseImportedCatalogText(rawText, fileName) {
    const clean = String(rawText || '').replace(/^\\uFEFF/, '').split(String.fromCharCode(13)).join('').trim();
    if (!clean) return { formatted: '', count: 0 };
    const ext = String(fileName || '').toLowerCase();
    const NL = String.fromCharCode(10);

    // 1. JSON array or object
    if (ext.endsWith('.json') || clean.startsWith('[') || clean.startsWith('{')) {
      try {
        const parsed = JSON.parse(clean);
        if (Array.isArray(parsed)) {
          const lines = parsed.map(function(row) {
            if (typeof row === 'string') return '- ' + row.trim();
            if (!row || typeof row !== 'object') return '';
            const name = row.name || row.title || row.product || row.item || row.alaab || row.course || row.koorso || row.magac || '';
            const price = row.price || row.qiimo || row.qiimaha || row.cost || row.fee || row.lacagta || '';
            const desc = row.description || row.desc || row.faahfaahin || row.details || row.duration || row.muddo || row.category || '';
            let out = '- ' + (String(name || Object.values(row)[0] || '').trim());
            if (price !== '' && price != null) out += ' — ' + String(price).trim();
            if (desc) out += ' (' + String(desc).trim() + ')';
            return out;
          }).filter(Boolean);
          return { formatted: lines.join(NL), count: lines.length };
        }
        if (parsed && typeof parsed === 'object') {
          const lines = Object.entries(parsed).map(function(pair) {
            return '- ' + pair[0] + ': ' + (typeof pair[1] === 'object' ? JSON.stringify(pair[1]) : String(pair[1]));
          });
          return { formatted: lines.join(NL), count: lines.length };
        }
      } catch {}
    }

    // 2. CSV / TSV
    const rawLines = clean.split(NL).map(function(l) { return l.trim(); }).filter(Boolean);
    const first = rawLines[0] || '';
    const TAB = String.fromCharCode(9);
    const looksTabular = ext.endsWith('.csv') || ext.endsWith('.tsv') || first.includes(TAB) || (rawLines.length >= 2 && (first.includes(',') || first.includes(';')) && !first.startsWith('-'));
    if (looksTabular && rawLines.length > 0) {
      const sep = first.includes(TAB) ? TAB : ((first.split(';').length > first.split(',').length) ? ';' : ',');
      const rows = rawLines.map(function(l) { return _splitDelimitedRow(l, sep); }).filter(function(r) { return r.some(Boolean); });
      let startIdx = 0;
      const head = (rows[0] || []).join(' ').toLowerCase();
      if (/name|product|item|alaab|course|koorso|title|magac|price|qiim/.test(head)) {
        startIdx = 1;
      }
      const outLines = [];
      for (let r = startIdx; r < rows.length; r++) {
        const cols = rows[r].filter(Boolean);
        if (cols.length === 0) continue;
        if (cols.length === 1) outLines.push('- ' + cols[0]);
        else if (cols.length === 2) outLines.push('- ' + cols[0] + ' — ' + cols[1]);
        else outLines.push('- ' + cols[0] + ' — ' + cols[1] + ' (' + cols.slice(2).join(', ') + ')');
      }
      if (outLines.length > 0) {
        return { formatted: outLines.join(NL), count: outLines.length };
      }
    }

    // 3. TXT / MD / plain WhatsApp list
    return { formatted: rawLines.join(NL), count: rawLines.length };
  }

  function importCatalogFile(inputEl, targetId, appendIfNonEmpty) {
    const file = inputEl && inputEl.files && inputEl.files[0];
    if (!file) return;
    const lowerName = String(file.name || '').toLowerCase();
    if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
      showToast('❌ Fadlan Excel-ka marka hore ka dhig CSV (Save As -> CSV) kadibna soo geli, ama isticmaal TXT / JSON', true);
      inputEl.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = function() {
      const target = document.getElementById(targetId);
      if (!target) return;
      const parsed = parseImportedCatalogText(reader.result, file.name);
      if (!parsed.formatted) {
        showToast('❌ Faylku wuu madhan yahay ama lama akhriyi karin', true);
        return;
      }
      const NL = String.fromCharCode(10);
      const existing = target.value.trim();
      if (appendIfNonEmpty && existing) {
        target.value = existing + NL + NL + '--- Xog La Soo Galiyay (' + file.name + ') ---' + NL + parsed.formatted;
      } else {
        target.value = existing ? (existing + NL + parsed.formatted) : parsed.formatted;
      }
      target.dataset.edited = '1';
      showToast('✅ ' + parsed.count + ' sadarro xog ah ayaa laga soo geliyay "' + file.name + '"!');
      inputEl.value = '';
    };
    reader.onerror = function() {
      showToast('❌ Faylka lama akhriyi karin', true);
      inputEl.value = '';
    };
    reader.readAsText(file);
  }

  function downloadCatalogCsvTemplate(mode) {
    const NL = String.fromCharCode(10);
    const csv = mode === 'education'
      ? ('Koorsada,Qiimaha,Muddada & Waqtiga' + NL + 'Graphic Design,$30/bil,3 bilood (Subax & Galab)' + NL + 'English Fluency,$20/bil,4 bilood (Online & Toos)' + NL + 'Web Development,$40/bil,4 bilood (Mashruucyo)')
      : ('Alaabta,Qiimaha,Faahfaahinta' + NL + 'Shaadh Casri ah,$15,Midab Madow & Caddaan (M/L/XL)' + NL + 'Kabo Sport Original,$28,Size 40-44' + NL + 'Saacad Smart Watch,$35,Waterproof + Bluetooth');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = mode === 'education' ? 'cardoso-courses-template.csv' : 'cardoso-products-template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
  }
` + PWA_INSTALL_CLIENT_JS;

