#!/usr/bin/env python3
"""Convert all Markdown files in docs/*.md into readable static HTML in docs-html/,
plus an interactive 24-question Test Case Design Strategy Advisor (docs-html/tc-advisor.html)
driven directly from docs/TC_DESIGN_ADVISOR.md as single source of truth.

Features:
- Renders Markdown tables, fenced code blocks (with Pygments syntax highlighting when available),
  GitHub-style blockquotes/callouts, inline code, and table of contents anchors.
- Converts ```mermaid fenced blocks into <pre class="mermaid"> blocks rendered client-side via Mermaid CDN.
- Rewrites relative links between docs/*.md files to their sibling *.html pages.
- Parses docs/TC_DESIGN_ADVISOR.md (24 phase-anchored questions: 16 MANDATORY + 8 OPTIONAL, options A-D)
  into an interactive calibration & export tool (JSON manifest + 1-click Antigravity prompt).
- Generates docs-html/index.html with categorized & searchable links to every generated document.
- Never modifies source docs/*.md files.
"""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import html
import json
from pathlib import Path
import re
import sys

try:
    import markdown  # type: ignore[import-untyped]
except ModuleNotFoundError as exc:
    raise SystemExit(
        "Missing dependency 'Markdown'. Install dev docs requirements first:\n"
        "  pip install -r scripts/requirements-docs.txt"
    ) from exc


MERMAID_CDN_URL = "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"

MERMAID_FENCE_RE = re.compile(
    r"^```mermaid[ \t]*\r?\n(.*?)^```[ \t]*$",
    re.MULTILINE | re.DOTALL,
)
HEADING_H1_RE = re.compile(r"^#\s+(.+?)\s*$", re.MULTILINE)
MD_LINK_HREF_RE = re.compile(
    r'href="(?:(?:\./|\.\./)?docs/|(?:\./))?([A-Za-z0-9_.-]+)\.md(#[A-Za-z0-9_:-]+)?"'
)

QUESTION_SPLIT_RE = re.compile(r"^###\s+(Q\d{2})\s+—\s+(.+?)\s*$", re.MULTILINE)
OPTION_HEADER_RE = re.compile(
    r"^\s*-\s+\*\*Opsi\s+([ABCD])\s+—\s+(.+?)\*\*\s+"
    r"\(`Ketajaman:\s*([1-4])/4`\s*\|\s*`([^`]+)`\s*\|\s*`Layer:\s*([^`]+)`\):\s*(.+)$"
)
EST_TC_NUM_RE = re.compile(r"~?(\d+)\s*TC", re.IGNORECASE)
DOC_REF_RE = re.compile(r"docs/([A-Za-z0-9_]+)\.md")
RULE_TOKEN_RE = re.compile(r"\b(?:BR-\d{2}|FR-\d{3}|ADR-\d{3}|IMP-\d{2}|LSN-\d{3})\b")

CATEGORY_ORDER: list[tuple[str, str, set[str]]] = [
    (
        "Spesifikasi Terkunci & Tata Kelola Proyek",
        "Sumber kebenaran aturan bisnis, keputusan arsitektur (ADR), protokol kerja, dan catatan pembelajaran.",
        {"SPEC", "DECISIONS", "WORKFLOW", "LESSONS"},
    ),
    (
        "Paket Serah-Terima QA — Fase 14 (Bahan Baku Desain Test)",
        "11 dokumen spesifikasi sistem hasil audit kode aktual untuk merancang test plan & test case Tahap B.",
        {
            "SRS_RINGKAS",
            "BUSINESS_RULES",
            "API_CATALOG",
            "AUTHZ_MATRIX",
            "STATE_TRANSITIONS",
            "ERROR_CODES",
            "DATA_DICTIONARY",
            "TEST_DATA_CATALOG",
            "UI_INVENTORY",
            "KNOWN_LIMITATIONS",
            "RISK_NOTES",
        },
    ),
    (
        "Artefak Desain & Strategi Pengujian — Tahap B",
        "Katalog 24 keputusan strategi TC, rencana pengujian, tabel skenario formal (EP/BVA, Decision Table, State), dan RTM.",
        {"TC_DESIGN_ADVISOR", "TEST_STRATEGY", "TEST_CASES", "RTM"},
    ),
    (
        "Dokumentasi Arsitektur, Modul & Operasional (Fase 1–13)",
        "Rincian ERD, aturan modul per fase, test hooks, bug injection, UI flows/testids, akun demo, dan deployment.",
        {
            "ERD",
            "AUTH_RULES",
            "CATALOG_RULES",
            "WALLET_RULES",
            "ORDER_STATE_MACHINE",
            "PROMO_RULES",
            "PAYMENT_FLOW",
            "REFUND_RULES",
            "ADMIN_RULES",
            "TEST_HOOKS",
            "BUG_INJECTION",
            "UI_FLOWS",
            "UI_TESTIDS",
            "DEMO_ACCOUNTS",
            "DEPLOYMENT",
        },
    ),
]

ADVISOR_BANNER_STEMS = {
    "TC_DESIGN_ADVISOR",
    "TEST_STRATEGY",
    "TEST_CASES",
    "RTM",
    "BUSINESS_RULES",
    "STATE_TRANSITIONS",
    "AUTHZ_MATRIX",
}


@dataclass(frozen=True)
class DocPage:
    """Metadata for a single converted Markdown document."""

    stem: str
    md_name: str
    html_name: str
    title: str
    summary: str
    size_bytes: int
    has_mermaid: bool
    table_count: int


@dataclass(frozen=True)
class AdvisorOption:
    """One selectable A/B/C/D strategy option for a TC design decision question."""

    key: str
    label: str
    sharpness: int
    tc_estimate_label: str
    tc_estimate_count: int
    layers: str
    description: str
    pros: str
    cons: str


@dataclass(frozen=True)
class AdvisorQuestion:
    """Structured question parsed from docs/TC_DESIGN_ADVISOR.md."""

    qid: str
    title: str
    phase: str
    mandatory: bool
    references_raw: str
    reference_docs: list[str]
    anchored_rules: list[str]
    prompt_question: str
    options: list[AdvisorOption]


CSS_STYLES = """
:root {
  --bg: #f8fafc;
  --surface: #ffffff;
  --surface-muted: #f1f5f9;
  --border: #e2e8f0;
  --border-strong: #cbd5e1;
  --text: #0f172a;
  --text-muted: #475569;
  --primary: #1d4ed8;
  --primary-soft: #eff6ff;
  --code-bg: #0f172a;
  --code-text: #e2e8f0;
  --inline-code-bg: #f1f5f9;
  --inline-code-text: #0f172a;
  --accent-badge: #dbeafe;
  --accent-badge-text: #1e40af;
}

* {
  box-sizing: border-box;
}

html {
  scroll-behavior: smooth;
}

body {
  margin: 0;
  font-family: "Inter", "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
  font-size: 15px;
  line-height: 1.65;
  color: var(--text);
  background: var(--bg);
}

a {
  color: var(--primary);
  text-decoration: none;
}

a:hover {
  text-decoration: underline;
}

.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  background: rgba(255, 255, 255, 0.95);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--border);
  padding: 0.7rem 1.5rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}

.brand {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  font-weight: 700;
  color: var(--text);
  font-size: 0.98rem;
}

.brand:hover {
  text-decoration: none;
}

.brand-badge {
  background: var(--primary);
  color: #ffffff;
  font-size: 0.75rem;
  font-weight: 700;
  padding: 0.2rem 0.55rem;
  border-radius: 6px;
  letter-spacing: 0.03em;
}

.topbar-meta {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  font-size: 0.84rem;
  color: var(--text-muted);
  flex-wrap: wrap;
}

.pill {
  display: inline-flex;
  align-items: center;
  padding: 0.18rem 0.55rem;
  border-radius: 999px;
  font-size: 0.76rem;
  font-weight: 600;
  background: var(--accent-badge);
  color: var(--accent-badge-text);
}

.pill-mermaid {
  background: #dcfce7;
  color: #166534;
}

.pill-mandatory {
  background: #fee2e2;
  color: #991b1b;
}

.pill-optional {
  background: #f3e8ff;
  color: #6b21a8;
}

.pill-phase {
  background: #e0f2fe;
  color: #075985;
}

.btn-advisor-nav {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  background: #0f172a;
  color: #ffffff;
  font-weight: 600;
  font-size: 0.82rem;
  padding: 0.36rem 0.8rem;
  border-radius: 8px;
}

.btn-advisor-nav:hover {
  background: #1e293b;
  text-decoration: none;
}

.layout {
  max-width: 1380px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  gap: 1.5rem;
  padding: 1.5rem;
}

.layout-single {
  max-width: 1240px;
  margin: 0 auto;
  padding: 1.75rem 1.5rem 3.5rem;
}

.sidebar {
  position: sticky;
  top: 4.1rem;
  align-self: start;
  max-height: calc(100vh - 5.2rem);
  overflow-y: auto;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 1rem;
}

.sidebar h2 {
  font-size: 0.78rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
  margin: 0 0 0.6rem;
}

.sidebar-list {
  list-style: none;
  padding: 0;
  margin: 0 0 1.1rem;
}

.sidebar-list li {
  margin: 0.15rem 0;
}

.sidebar-list a {
  display: block;
  padding: 0.32rem 0.55rem;
  border-radius: 6px;
  font-size: 0.84rem;
  color: var(--text-muted);
  word-break: break-word;
}

.sidebar-list a:hover {
  background: var(--surface-muted);
  color: var(--text);
  text-decoration: none;
}

.sidebar-list a.active {
  background: var(--primary-soft);
  color: var(--primary);
  font-weight: 600;
}

.sidebar-cta {
  display: block;
  background: linear-gradient(135deg, #1e3a8a 0%, #2563eb 100%);
  color: #ffffff !important;
  font-weight: 600;
  font-size: 0.84rem;
  padding: 0.6rem 0.75rem;
  border-radius: 8px;
  margin-bottom: 1rem;
  text-align: center;
}

.sidebar-cta:hover {
  opacity: 0.95;
  text-decoration: none;
}

.content-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 2rem 2.25rem;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  min-width: 0;
}

.advisor-inline-callout {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
  background: linear-gradient(135deg, #eff6ff 0%, #eef2ff 100%);
  border: 1px solid #bfdbfe;
  border-radius: 12px;
  padding: 1rem 1.25rem;
  margin-bottom: 1.5rem;
}

.advisor-inline-callout strong {
  color: #1e3a8a;
  display: block;
  margin-bottom: 0.15rem;
}

.advisor-inline-callout span {
  font-size: 0.86rem;
  color: #334155;
}

.doc-toc {
  background: var(--surface-muted);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 0.85rem 1.1rem;
  margin-bottom: 1.5rem;
  font-size: 0.88rem;
}

.doc-toc summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--text);
}

.doc-toc ul {
  margin: 0.5rem 0 0;
  padding-left: 1.2rem;
}

.doc-toc li {
  margin: 0.2rem 0;
}

h1, h2, h3, h4 {
  color: var(--text);
  line-height: 1.3;
  scroll-margin-top: 4.5rem;
}

h1 {
  font-size: 1.75rem;
  margin-top: 0;
  padding-bottom: 0.75rem;
  border-bottom: 2px solid var(--border);
}

h2 {
  font-size: 1.3rem;
  margin-top: 2.1rem;
  padding-bottom: 0.4rem;
  border-bottom: 1px solid var(--border);
}

h3 {
  font-size: 1.08rem;
  margin-top: 1.5rem;
}

hr {
  border: 0;
  border-top: 1px solid var(--border);
  margin: 1.8rem 0;
}

blockquote {
  margin: 1.1rem 0;
  padding: 0.75rem 1rem;
  background: var(--primary-soft);
  border-left: 4px solid var(--primary);
  border-radius: 0 8px 8px 0;
  color: #1e293b;
}

blockquote p {
  margin: 0.25rem 0;
}

code {
  font-family: "JetBrains Mono", "Cascadia Code", "Consolas", monospace;
  font-size: 0.86em;
  background: var(--inline-code-bg);
  color: var(--inline-code-text);
  padding: 0.14rem 0.38rem;
  border-radius: 5px;
  border: 1px solid var(--border);
}

pre {
  background: var(--code-bg);
  color: var(--code-text);
  padding: 1rem 1.15rem;
  border-radius: 10px;
  overflow-x: auto;
  line-height: 1.55;
  margin: 1rem 0;
  border: 1px solid #1e293b;
}

pre code {
  background: transparent;
  color: inherit;
  padding: 0;
  border: 0;
  font-size: 0.85rem;
}

.codehilite {
  border-radius: 10px;
  overflow: hidden;
  margin: 1rem 0;
}

.codehilite pre {
  margin: 0;
}

.codehilite .k, .codehilite .kd, .codehilite .kn, .codehilite .nt { color: #93c5fd; font-weight: 600; }
.codehilite .s, .codehilite .s1, .codehilite .s2 { color: #86efac; }
.codehilite .c, .codehilite .c1, .codehilite .cm { color: #94a3b8; font-style: italic; }
.codehilite .mi, .codehilite .mf, .codehilite .kc { color: #fca5a5; }
.codehilite .nf, .codehilite .nc, .codehilite .na { color: #fde047; }
.codehilite .o, .codehilite .p { color: #cbd5e1; }

.table-wrap {
  width: 100%;
  overflow-x: auto;
  margin: 1.1rem 0;
  border: 1px solid var(--border);
  border-radius: 10px;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.89rem;
  background: var(--surface);
}

thead th {
  background: var(--surface-muted);
  color: var(--text);
  font-weight: 600;
  text-align: left;
  padding: 0.65rem 0.85rem;
  border-bottom: 2px solid var(--border-strong);
  white-space: nowrap;
}

tbody td {
  padding: 0.6rem 0.85rem;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}

tbody tr:last-child td {
  border-bottom: 0;
}

tbody tr:nth-child(even) {
  background: #fafcff;
}

tbody tr:hover {
  background: #f1f5f9;
}

.mermaid-card {
  background: #ffffff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 1.25rem;
  margin: 1.2rem 0;
  overflow-x: auto;
  text-align: center;
}

pre.mermaid {
  background: transparent;
  color: var(--text);
  border: 0;
  padding: 0;
  margin: 0;
  font-family: inherit;
}

.hero {
  background: linear-gradient(135deg, #1e3a8a 0%, #1d4ed8 100%);
  color: #ffffff;
  border-radius: 14px;
  padding: 1.8rem 2rem;
  margin-bottom: 1.5rem;
}

.hero h1 {
  color: #ffffff;
  border: 0;
  padding: 0;
  margin: 0 0 0.45rem;
  font-size: 1.65rem;
}

.hero p {
  margin: 0;
  color: #dbeafe;
  font-size: 0.95rem;
}

.advisor-promo-card {
  background: linear-gradient(135deg, #0f172a 0%, #1e3a8a 100%);
  color: #ffffff;
  border-radius: 14px;
  padding: 1.5rem 1.75rem;
  margin-bottom: 1.5rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1.25rem;
  flex-wrap: wrap;
}

.advisor-promo-card h2 {
  color: #ffffff;
  border: 0;
  margin: 0 0 0.35rem;
  padding: 0;
  font-size: 1.22rem;
}

.advisor-promo-card p {
  margin: 0;
  color: #cbd5e1;
  font-size: 0.9rem;
  max-width: 760px;
}

.btn-primary-light {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  background: #38bdf8;
  color: #0f172a;
  font-weight: 700;
  font-size: 0.9rem;
  padding: 0.7rem 1.2rem;
  border-radius: 10px;
  border: 0;
  cursor: pointer;
  white-space: nowrap;
}

.btn-primary-light:hover {
  background: #7dd3fc;
  text-decoration: none;
}

.search-bar {
  margin: 1.25rem 0 1.5rem;
}

.search-input {
  width: 100%;
  padding: 0.75rem 1rem;
  font-size: 0.95rem;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--surface);
  color: var(--text);
}

.search-input:focus {
  outline: 2px solid var(--primary);
  border-color: transparent;
}

.category-section {
  margin-bottom: 2rem;
}

.category-header {
  margin-bottom: 0.85rem;
}

.category-header h2 {
  margin: 0 0 0.2rem;
  border: 0;
  padding: 0;
  font-size: 1.18rem;
}

.category-header p {
  margin: 0;
  font-size: 0.88rem;
  color: var(--text-muted);
}

.doc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 0.95rem;
}

.doc-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 11px;
  padding: 1rem 1.15rem;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
  color: var(--text);
}

.doc-card:hover {
  border-color: var(--primary);
  box-shadow: 0 4px 12px rgba(29, 78, 216, 0.08);
  text-decoration: none;
  transform: translateY(-1px);
}

.doc-card-title {
  font-weight: 700;
  font-size: 0.96rem;
  color: var(--primary);
  margin-bottom: 0.25rem;
  font-family: "JetBrains Mono", "Consolas", monospace;
}

.doc-card-heading {
  font-weight: 600;
  font-size: 0.9rem;
  margin-bottom: 0.4rem;
  color: var(--text);
}

.doc-card-summary {
  font-size: 0.83rem;
  color: var(--text-muted);
  margin-bottom: 0.75rem;
}

.doc-card-footer {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  flex-wrap: wrap;
  font-size: 0.76rem;
  color: var(--text-muted);
}

/* Interactive TC Advisor specific styles */
.advisor-dashboard {
  position: sticky;
  top: 3.45rem;
  z-index: 25;
  background: rgba(255, 255, 255, 0.97);
  backdrop-filter: blur(8px);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  padding: 1rem 1.25rem;
  margin-bottom: 1.5rem;
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.06);
}

.metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
  gap: 0.85rem;
  margin-bottom: 0.85rem;
}

.metric-box {
  background: var(--surface-muted);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 0.65rem 0.9rem;
}

.metric-label {
  font-size: 0.74rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
  font-weight: 600;
}

.metric-value {
  font-size: 1.22rem;
  font-weight: 800;
  color: var(--text);
  margin-top: 0.1rem;
}

.metric-sub {
  font-size: 0.76rem;
  color: var(--text-muted);
}

.toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.btn-group {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  flex-wrap: wrap;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.42rem 0.8rem;
  border-radius: 8px;
  font-size: 0.82rem;
  font-weight: 600;
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  transition: all 0.12s ease;
}

.btn:hover {
  background: var(--surface-muted);
  border-color: #94a3b8;
}

.btn.active {
  background: var(--primary);
  color: #ffffff;
  border-color: var(--primary);
}

.btn-primary {
  background: var(--primary);
  color: #ffffff;
  border-color: var(--primary);
}

.btn-primary:hover {
  background: #1e40af;
  border-color: #1e40af;
}

.btn-success {
  background: #15803d;
  color: #ffffff;
  border-color: #15803d;
}

.btn-success:hover {
  background: #166534;
}

.q-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 1.4rem 1.5rem;
  margin-bottom: 1.25rem;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.03);
}

.q-card.unanswered-mandatory {
  border-left: 4px solid #dc2626;
}

.q-card.answered {
  border-left: 4px solid #16a34a;
}

.q-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
  margin-bottom: 0.55rem;
}

.q-title {
  font-size: 1.08rem;
  font-weight: 700;
  color: var(--text);
  margin: 0;
}

.q-badges {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
}

.q-prompt {
  font-size: 0.93rem;
  color: #1e293b;
  margin: 0.4rem 0 0.65rem;
  font-weight: 500;
}

.q-refs {
  font-size: 0.8rem;
  color: var(--text-muted);
  margin-bottom: 0.95rem;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
}

.q-refs a {
  background: var(--surface-muted);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 0.1rem 0.45rem;
  font-family: "JetBrains Mono", "Consolas", monospace;
  font-size: 0.76rem;
}

.options-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 0.8rem;
}

.opt-card {
  border: 2px solid var(--border);
  border-radius: 11px;
  padding: 0.9rem 1rem;
  cursor: pointer;
  background: #ffffff;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}

.opt-card:hover {
  border-color: #93c5fd;
  background: #f8fbff;
}

.opt-card.selected {
  border-color: var(--primary);
  background: #eff6ff;
  box-shadow: 0 0 0 3px rgba(29, 78, 216, 0.12);
}

.opt-card.defer-card {
  grid-column: 1 / -1;
  flex-direction: row;
  align-items: center;
  padding: 0.65rem 1rem;
  background: #fafafa;
  border-style: dashed;
}

.opt-card.defer-card.selected {
  border-color: #6b21a8;
  background: #faf5ff;
  border-style: solid;
}

.opt-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
  margin-bottom: 0.45rem;
}

.opt-key-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-weight: 800;
  font-size: 0.82rem;
  padding: 0.16rem 0.55rem;
  border-radius: 6px;
  background: #0f172a;
  color: #ffffff;
}

.opt-card.selected .opt-key-badge {
  background: var(--primary);
}

.sharpness-dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 0.75rem;
  font-weight: 700;
  color: var(--text-muted);
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #cbd5e1;
  display: inline-block;
}

.dot.on-1 { background: #64748b; }
.dot.on-2 { background: #2563eb; }
.dot.on-3 { background: #16a34a; }
.dot.on-4 { background: #7c3aed; }

.opt-label {
  font-weight: 700;
  font-size: 0.9rem;
  color: var(--text);
  margin-bottom: 0.35rem;
}

.opt-meta {
  font-size: 0.76rem;
  font-weight: 600;
  color: #1e40af;
  margin-bottom: 0.45rem;
}

.opt-desc {
  font-size: 0.82rem;
  color: #334155;
  margin-bottom: 0.6rem;
}

.opt-tradeoff {
  font-size: 0.78rem;
  border-top: 1px solid var(--border);
  padding-top: 0.5rem;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.pro-line {
  color: #166534;
}

.con-line {
  color: #9a3412;
}

.q-notes-wrap {
  margin-top: 0.8rem;
}

.q-notes-input {
  width: 100%;
  padding: 0.5rem 0.75rem;
  font-size: 0.82rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #f8fafc;
  color: var(--text);
}

.q-notes-input:focus {
  outline: 2px solid var(--primary);
  background: #ffffff;
}

.export-panel {
  background: var(--surface);
  border: 2px solid var(--primary);
  border-radius: 14px;
  padding: 1.5rem 1.75rem;
  margin-top: 2rem;
}

.export-panel h2 {
  margin-top: 0;
}

.prompt-preview {
  width: 100%;
  min-height: 300px;
  font-family: "JetBrains Mono", "Cascadia Code", "Consolas", monospace;
  font-size: 0.82rem;
  line-height: 1.5;
  padding: 0.9rem 1rem;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: #0f172a;
  color: #e2e8f0;
  margin-top: 0.85rem;
  resize: vertical;
}

.status-banner {
  padding: 0.7rem 1rem;
  border-radius: 8px;
  font-size: 0.85rem;
  font-weight: 600;
  margin-bottom: 0.9rem;
}

.status-banner.warn {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
}

.status-banner.ready {
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  color: #166534;
}

.footer {
  margin-top: 2.5rem;
  padding-top: 1rem;
  border-top: 1px solid var(--border);
  font-size: 0.82rem;
  color: var(--text-muted);
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.5rem;
}

@media (max-width: 960px) {
  .layout {
    grid-template-columns: 1fr;
  }
  .sidebar {
    position: static;
    max-height: none;
  }
  .content-card {
    padding: 1.35rem;
  }
  .advisor-dashboard {
    position: static;
  }
}
""".strip()


def strip_md_inline(text: str) -> str:
    """Clean simple Markdown formatting markers for plain display."""
    cleaned = re.sub(r"`([^`]+)`", r"\1", text)
    cleaned = re.sub(r"\*\*([^*]+)\*\*", r"\1", cleaned)
    cleaned = re.sub(r"\*([^*]+)\*", r"\1", cleaned)
    return cleaned.strip()


def parse_advisor_markdown(advisor_md_path: Path) -> list[AdvisorQuestion]:
    """Parse docs/TC_DESIGN_ADVISOR.md into 24 structured AdvisorQuestion objects."""
    text = advisor_md_path.read_text(encoding="utf-8")
    matches = list(QUESTION_SPLIT_RE.finditer(text))
    if len(matches) != 24:
        raise ValueError(
            f"Expected 24 questions in {advisor_md_path.name}, found {len(matches)}."
        )

    questions: list[AdvisorQuestion] = []
    for idx, match in enumerate(matches):
        qid = match.group(1).strip()
        qtitle = strip_md_inline(match.group(2))
        block_start = match.end()
        block_end = matches[idx + 1].start() if idx + 1 < len(matches) else len(text)
        block = text[block_start:block_end]

        phase = ""
        mandatory = False
        refs_raw = ""
        prompt_q = ""
        options: list[AdvisorOption] = []

        current_opt: dict[str, object] | None = None

        for raw_line in block.splitlines():
            line = raw_line.rstrip()
            stripped = line.strip()
            if not stripped or stripped == "---":
                continue

            if stripped.startswith("- **Fase Asal:**"):
                phase = strip_md_inline(stripped.split(":**", 1)[1])
                continue
            if stripped.startswith("- **Klasifikasi:**"):
                cls_val = strip_md_inline(stripped.split(":**", 1)[1]).upper()
                mandatory = "MANDATORY" in cls_val
                continue
            if stripped.startswith("- **Acuan Dokumen:**"):
                refs_raw = stripped.split(":**", 1)[1].strip()
                continue
            if stripped.startswith("- **Pertanyaan:**"):
                prompt_q = strip_md_inline(stripped.split(":**", 1)[1])
                continue

            opt_match = OPTION_HEADER_RE.match(line)
            if opt_match:
                if current_opt is not None:
                    options.append(AdvisorOption(**current_opt))  # type: ignore[arg-type]
                tc_label = opt_match.group(4).strip()
                num_match = EST_TC_NUM_RE.search(tc_label)
                tc_count = int(num_match.group(1)) if num_match else 3
                current_opt = {
                    "key": opt_match.group(1),
                    "label": strip_md_inline(opt_match.group(2)),
                    "sharpness": int(opt_match.group(3)),
                    "tc_estimate_label": tc_label,
                    "tc_estimate_count": tc_count,
                    "layers": opt_match.group(5).strip(),
                    "description": strip_md_inline(opt_match.group(6)),
                    "pros": "",
                    "cons": "",
                }
                continue

            if current_opt is not None:
                if stripped.startswith("- *Kelebihan:*"):
                    current_opt["pros"] = strip_md_inline(stripped.split(":*", 1)[1])
                elif stripped.startswith("- *Kekurangan / Blind Spot:*"):
                    current_opt["cons"] = strip_md_inline(stripped.split(":*", 1)[1])

        if current_opt is not None:
            options.append(AdvisorOption(**current_opt))  # type: ignore[arg-type]

        if len(options) != 4:
            raise ValueError(
                f"Question {qid} in {advisor_md_path.name} has {len(options)} options (expected 4: A-D)."
            )

        ref_docs = sorted(set(DOC_REF_RE.findall(refs_raw)))
        anchored_rules = sorted(set(RULE_TOKEN_RE.findall(block)))

        questions.append(
            AdvisorQuestion(
                qid=qid,
                title=qtitle,
                phase=phase,
                mandatory=mandatory,
                references_raw=strip_md_inline(refs_raw),
                reference_docs=ref_docs,
                anchored_rules=anchored_rules,
                prompt_question=prompt_q,
                options=options,
            )
        )

    mandatory_count = sum(1 for q in questions if q.mandatory)
    optional_count = len(questions) - mandatory_count
    if mandatory_count != 16 or optional_count != 8:
        raise ValueError(
            f"Expected 16 MANDATORY + 8 OPTIONAL questions, got {mandatory_count} + {optional_count}."
        )
    return questions


def extract_title_and_summary(md_text: str, fallback_stem: str) -> tuple[str, str]:
    """Extract the first H1 heading and a short plain-text summary paragraph."""
    match = HEADING_H1_RE.search(md_text)
    title = match.group(1).strip() if match else fallback_stem
    title = re.sub(r"`([^`]+)`", r"\1", title)

    summary = ""
    for raw_line in md_text.splitlines():
        line = raw_line.strip()
        if (
            not line
            or line.startswith("#")
            or line.startswith("|")
            or line.startswith("```")
            or line.startswith("---")
            or line.startswith("- ")
            or line.startswith("* ")
        ):
            continue
        cleaned = line.lstrip("> ").strip()
        cleaned = re.sub(r"`([^`]+)`", r"\1", cleaned)
        cleaned = re.sub(r"\*\*([^*]+)\*\*", r"\1", cleaned)
        cleaned = re.sub(r"\*([^*]+)\*", r"\1", cleaned)
        cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", cleaned)
        if len(cleaned) >= 20:
            summary = cleaned[:175] + ("…" if len(cleaned) > 175 else "")
            break

    return title, summary or f"Dokumentasi {fallback_stem}.md"


def extract_mermaid_blocks(md_text: str) -> tuple[str, dict[str, str]]:
    """Replace ```mermaid fenced blocks with tokens before Markdown parsing."""
    placeholders: dict[str, str] = {}

    def _replacer(match: re.Match[str]) -> str:
        idx = len(placeholders)
        token = f"<!--NUSABILL_MERMAID_BLOCK_{idx}-->"
        diagram_source = match.group(1).strip("\r\n")
        escaped_diagram = html.escape(diagram_source, quote=False)
        placeholders[token] = (
            f'<div class="mermaid-card"><pre class="mermaid">{escaped_diagram}</pre></div>'
        )
        return f"\n\n{token}\n\n"

    processed = MERMAID_FENCE_RE.sub(_replacer, md_text)
    return processed, placeholders


def wrap_tables_and_rewrite_links(
    rendered_html: str,
    known_stems: set[str],
    mermaid_placeholders: dict[str, str],
) -> str:
    """Restore Mermaid blocks, wrap <table> in scrollable containers, and link sibling .md->.html."""
    output = rendered_html
    for token, mermaid_html in mermaid_placeholders.items():
        output = output.replace(f"<p>{token}</p>", mermaid_html)
        output = output.replace(token, mermaid_html)

    output = output.replace("<table>", '<div class="table-wrap"><table>').replace(
        "</table>", "</table></div>"
    )

    def _link_replacer(match: re.Match[str]) -> str:
        stem = match.group(1)
        anchor = match.group(2) or ""
        if stem in known_stems:
            return f'href="{stem}.html{anchor}"'
        return match.group(0)

    output = MD_LINK_HREF_RE.sub(_link_replacer, output)
    return output


def build_sidebar_html(pages_by_stem: dict[str, DocPage], active_stem: str) -> str:
    """Render categorized navigation sidebar for individual doc pages."""
    categorized_stems: set[str] = set()
    sections: list[str] = [
        '<a class="sidebar-cta" href="tc-advisor.html">★ Simulator 24 Keputusan TC (A/B/C/D)</a>',
        '<h2>Navigasi Cepat</h2>'
        '<ul class="sidebar-list"><li><a href="index.html">← Daftar Semua Dokumen (Index)</a></li></ul>',
    ]

    for cat_title, _cat_desc, stems in CATEGORY_ORDER:
        items: list[str] = []
        for stem in sorted(stems):
            page = pages_by_stem.get(stem)
            if page is None:
                continue
            categorized_stems.add(stem)
            active_cls = ' class="active"' if stem == active_stem else ""
            items.append(
                f'<li><a href="{html.escape(page.html_name)}"{active_cls}>'
                f"{html.escape(page.md_name)}</a></li>"
            )
        if items:
            sections.append(
                f"<h2>{html.escape(cat_title)}</h2>"
                f'<ul class="sidebar-list">{"".join(items)}</ul>'
            )

    uncategorized = [
        page for stem, page in sorted(pages_by_stem.items()) if stem not in categorized_stems
    ]
    if uncategorized:
        items = [
            f'<li><a href="{html.escape(p.html_name)}"'
            f'{" class=\"active\"" if p.stem == active_stem else ""}>'
            f"{html.escape(p.md_name)}</a></li>"
            for p in uncategorized
        ]
        sections.append(
            f'<h2>Dokumen Lainnya</h2><ul class="sidebar-list">{"".join(items)}</ul>'
        )

    return "\n".join(sections)


def render_doc_page_html(
    page: DocPage,
    body_html: str,
    toc_html: str,
    sidebar_html: str,
    generated_at: str,
) -> str:
    """Assemble full standalone HTML5 document for one Markdown file."""
    mermaid_badge = (
        '<span class="pill pill-mermaid">Mermaid Diagram</span>' if page.has_mermaid else ""
    )
    mermaid_script = (
        f'<script src="{MERMAID_CDN_URL}"></script>\n'
        "<script>\n"
        "  mermaid.initialize({ startOnLoad: true, theme: 'default', securityLevel: 'strict' });\n"
        "</script>"
        if page.has_mermaid
        else ""
    )
    has_toc_items = "<li>" in toc_html
    toc_block = (
        f'<details class="doc-toc" open><summary>Daftar Isi Halaman Ini</summary>{toc_html}</details>'
        if has_toc_items
        else ""
    )
    advisor_callout = (
        '<div class="advisor-inline-callout">'
        "<div>"
        "<strong>Ingin Menentukan Ketajaman Test Case (Pilihan A / B / C / D) untuk Dokumen Ini?</strong>"
        "<span>Buka Simulator 24 Keputusan Strategi TC untuk memilih kedalaman BVA, Decision Table, State Transition, &amp; mengekspor prompt siap proses ke Antigravity.</span>"
        "</div>"
        '<a class="btn btn-primary" href="tc-advisor.html">Buka Simulator 24 Pertanyaan TC →</a>'
        "</div>"
        if page.stem in ADVISOR_BANNER_STEMS
        else ""
    )

    return f"""<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{html.escape(page.stem)} — Dokumentasi NusaBill</title>
  <style>
{CSS_STYLES}
  </style>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="index.html">
      <span class="brand-badge">NUSABILL DOCS</span>
      <span>{html.escape(page.md_name)}</span>
    </a>
    <div class="topbar-meta">
      {mermaid_badge}
      <span class="pill">{page.table_count} Tabel</span>
      <a class="btn-advisor-nav" href="tc-advisor.html">★ Simulator 24 Keputusan TC</a>
      <a href="index.html">Semua Dokumen</a>
    </div>
  </header>

  <div class="layout">
    <aside class="sidebar">
      {sidebar_html}
    </aside>
    <main class="content-card">
      {advisor_callout}
      {toc_block}
      {body_html}
      <footer class="footer">
        <span>Sumber: <code>docs/{html.escape(page.md_name)}</code></span>
        <span>Dibangun otomatis pada {html.escape(generated_at)} UTC</span>
      </footer>
    </main>
  </div>
  {mermaid_script}
</body>
</html>
"""


def render_tc_advisor_html(
    questions: list[AdvisorQuestion],
    known_stems: set[str],
    generated_at: str,
) -> str:
    """Render interactive 24-question A/B/C/D Test Case Design Strategy Advisor page."""
    questions_payload = [asdict(q) for q in questions]
    questions_json = json.dumps(questions_payload, ensure_ascii=False)

    cards_html: list[str] = []
    for q in questions:
        cls_badge = (
            '<span class="pill pill-mandatory">MANDATORY</span>'
            if q.mandatory
            else '<span class="pill pill-optional">OPTIONAL</span>'
        )
        ref_links = []
        for stem in q.reference_docs:
            if stem in known_stems:
                ref_links.append(
                    f'<a href="{html.escape(stem)}.html" target="_blank" rel="noopener">'
                    f"{html.escape(stem)}.md ↗</a>"
                )
        for rule in q.anchored_rules:
            ref_links.append(f'<span class="pill">{html.escape(rule)}</span>')

        opt_cards: list[str] = []
        for opt in q.options:
            dots = "".join(
                f'<span class="dot{" on-" + str(opt.sharpness) if i <= opt.sharpness else ""}"></span>'
                for i in range(1, 5)
            )
            opt_cards.append(
                f'<div class="opt-card" data-qid="{html.escape(q.qid)}" data-opt="{html.escape(opt.key)}" '
                f'onclick="selectOption(\'{html.escape(q.qid)}\', \'{html.escape(opt.key)}\')">'
                f"<div>"
                f'<div class="opt-top">'
                f'<span class="opt-key-badge">Opsi {html.escape(opt.key)}</span>'
                f'<span class="sharpness-dots">{dots} &nbsp;{opt.sharpness}/4</span>'
                f"</div>"
                f'<div class="opt-label">{html.escape(opt.label)}</div>'
                f'<div class="opt-meta">{html.escape(opt.tc_estimate_label)} • Layer: {html.escape(opt.layers)}</div>'
                f'<div class="opt-desc">{html.escape(opt.description)}</div>'
                f"</div>"
                f'<div class="opt-tradeoff">'
                f'<div class="pro-line"><strong>+ Kelebihan:</strong> {html.escape(opt.pros)}</div>'
                f'<div class="con-line"><strong>⚠ Risiko / Trade-off:</strong> {html.escape(opt.cons)}</div>'
                f"</div>"
                f"</div>"
            )

        if not q.mandatory:
            opt_cards.append(
                f'<div class="opt-card defer-card" data-qid="{html.escape(q.qid)}" data-opt="DEFER" '
                f'onclick="selectOption(\'{html.escape(q.qid)}\', \'DEFER\')">'
                f'<div style="display:flex;align-items:center;gap:0.65rem;flex-wrap:wrap;">'
                f'<span class="opt-key-badge" style="background:#6b21a8;">DEFER</span>'
                f"<div><strong>Tunda ke Luar Lingkup Awal (Out-of-Scope Tahap B Iterasi 1)</strong> — "
                f'<span style="font-size:0.82rem;color:#475569;">Dicatat jujur di bagian Out-of-Scope TEST_STRATEGY.md agar fokus ke 16 pertanyaan Mandatory lebih dulu.</span></div>'
                f"</div>"
                f"</div>"
            )

        cards_html.append(
            f'<article class="q-card" id="card-{html.escape(q.qid)}" '
            f'data-qid="{html.escape(q.qid)}" '
            f'data-mandatory="{"true" if q.mandatory else "false"}">'
            f'<div class="q-header">'
            f'<h3 class="q-title">{html.escape(q.qid)} — {html.escape(q.title)}</h3>'
            f'<div class="q-badges">'
            f'<span class="pill pill-phase">{html.escape(q.phase)}</span>'
            f"{cls_badge}"
            f"</div>"
            f"</div>"
            f'<p class="q-prompt">{html.escape(q.prompt_question)}</p>'
            f'<div class="q-refs"><span>Acuan Anti-Halu:</span> {"".join(ref_links)}</div>'
            f'<div class="options-grid">{"".join(opt_cards)}</div>'
            f'<div class="q-notes-wrap">'
            f'<input type="text" class="q-notes-input" id="note-{html.escape(q.qid)}" '
            f'placeholder="Catatan kustom QA untuk {html.escape(q.qid)} (opsional, mis. kasus batas tambahan yang ingin disertakan)..." '
            f'oninput="updateNote(\'{html.escape(q.qid)}\', this.value)" />'
            f"</div>"
            f"</article>"
        )

    return f"""<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Simulator 24 Keputusan Strategi Desain TC — NusaBill</title>
  <style>
{CSS_STYLES}
  </style>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="index.html">
      <span class="brand-badge">NUSABILL QA ADVISOR</span>
      <span>Simulator 24 Keputusan Strategi Desain Test Case (A / B / C / D)</span>
    </a>
    <div class="topbar-meta">
      <a href="TC_DESIGN_ADVISOR.html">Baca Dokumen Acuan (MD→HTML)</a>
      <a href="index.html">← Kembali ke Index Semua Dokumen</a>
    </div>
  </header>

  <main class="layout-single">
    <section class="hero">
      <h1>Kalibrasi Ketajaman Desain Test Case NusaBill (Fase 0 – Fase 13)</h1>
      <p>
        Tidak ada pilihan A, B, C, atau D yang salah — setiap opsi memetakan <em>trade-off</em> nyata antara efisiensi vs ketajaman deteksi bug.
        Jawab minimal <strong>16 pertanyaan MANDATORY</strong> (dan pilih atau <code>DEFER</code> 8 pertanyaan <strong>OPTIONAL</strong>),
        lalu unduh <code>tc-design-profile.json</code> atau salin Prompt Eksekusi untuk langsung diproses di Antigravity menjadi
        <code>TEST_STRATEGY.md</code>, <code>TEST_CASES.md</code>, dan <code>RTM.md</code>.
      </p>
    </section>

    <section class="advisor-dashboard" aria-label="Ringkasan Strategi Real-time">
      <div class="metrics-grid">
        <div class="metric-box">
          <div class="metric-label">Progres Mandatory</div>
          <div class="metric-value" id="m-mandatory">0 / 16</div>
          <div class="metric-sub" id="m-optional">Optional terjawab: 0 / 8</div>
        </div>
        <div class="metric-box">
          <div class="metric-label">Indeks Ketajaman</div>
          <div class="metric-value" id="m-sharpness">0.00 / 4.00</div>
          <div class="metric-sub" id="m-profile-label">Belum ada pilihan</div>
        </div>
        <div class="metric-box">
          <div class="metric-label">Estimasi Volume Suite</div>
          <div class="metric-value" id="m-total-tc">~0 TC</div>
          <div class="metric-sub" id="m-layer-split">API: 0 • E2E: 0 • k6/Meta: 0</div>
        </div>
        <div class="metric-box">
          <div class="metric-label">Distribusi Pilihan</div>
          <div class="metric-value" id="m-dist">A:0 B:0 C:0 D:0</div>
          <div class="metric-sub" id="m-defer-count">Defer Optional: 0</div>
        </div>
      </div>

      <div class="toolbar-row">
        <div class="btn-group" role="group" aria-label="Filter Pertanyaan">
          <button class="btn active" data-filter="all" onclick="setFilter('all', this)">Semua (24)</button>
          <button class="btn" data-filter="mandatory" onclick="setFilter('mandatory', this)">Mandatory (16)</button>
          <button class="btn" data-filter="optional" onclick="setFilter('optional', this)">Optional (8)</button>
          <button class="btn" data-filter="unanswered" onclick="setFilter('unanswered', this)">Belum Dijawab</button>
        </div>

        <div class="btn-group">
          <button class="btn" onclick="applyPreset('B')" title="Isi seluruh 24 pertanyaan dengan Opsi B (Standar Industri Seimbang)">Preset Standar (Semua B)</button>
          <button class="btn" onclick="applyPreset('C')" title="Isi seluruh 24 pertanyaan dengan Opsi C (Presisi Tinggi SDET)">Preset Tajam SDET (Semua C)</button>
          <button class="btn" onclick="applyPreset('MANDATORY_C_OPT_B')" title="Mandatory = C (Tajam), Optional = B (Proporsional)">Preset Rekomendasi Portofolio (Mandatory C + Optional B)</button>
          <button class="btn" onclick="resetAll()">Reset</button>
          <a class="btn btn-primary" href="#export-section">Ekspor ke Antigravity ↓</a>
        </div>
      </div>
    </section>

    <div id="questions-container">
      {"".join(cards_html)}
    </div>

    <section class="export-panel" id="export-section">
      <h2>Output Siap Proses untuk Antigravity</h2>
      <div id="export-status" class="status-banner warn">
        Lengkapi minimal 16 pertanyaan MANDATORY agar profil desain Test Case utuh tanpa celah modul inti.
      </div>
      <p style="margin-top:0;font-size:0.9rem;color:#334155;">
        Gunakan <strong>salah satu atau kedua</strong> output di bawah ini:
        (1) Simpan <code>tc-design-profile.json</code> ke folder <code>docs/</code> atau lampirkan, dan/atau
        (2) Klik <strong>Salin Prompt Eksekusi Antigravity</strong> lalu tempel langsung ke chat Antigravity.
      </p>

      <div class="btn-group">
        <button class="btn btn-success" onclick="copyAntigravityPrompt()">📋 Salin Prompt Eksekusi Antigravity</button>
        <button class="btn btn-primary" onclick="downloadJsonProfile()">⬇ Unduh tc-design-profile.json</button>
        <span id="copy-feedback" style="font-size:0.84rem;font-weight:600;color:#15803d;"></span>
      </div>

      <textarea id="prompt-output" class="prompt-preview" readonly aria-label="Preview Prompt Antigravity"></textarea>
    </section>

    <footer class="footer">
      <span>Sumber kebenaran tunggal: <code>docs/TC_DESIGN_ADVISOR.md</code> (24 Pertanyaan Fase 0–13)</span>
      <span>Dibangun otomatis pada {html.escape(generated_at)} UTC</span>
    </footer>
  </main>

  <script>
    const QUESTIONS = {questions_json};
    const STORAGE_KEY = "nusabill_tc_advisor_state_v1";

    let state = {{
      selections: {{}},
      notes: {{}},
      filter: "all"
    }};

    function loadState() {{
      try {{
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {{
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {{
            state.selections = parsed.selections || {{}};
            state.notes = parsed.notes || {{}};
          }}
        }}
      }} catch (_e) {{}}
    }}

    function saveState() {{
      try {{
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({{ selections: state.selections, notes: state.notes }})
        );
      }} catch (_e) {{}}
    }}

    function selectOption(qid, optKey) {{
      state.selections[qid] = optKey;
      saveState();
      renderUI();
    }}

    function updateNote(qid, val) {{
      if (val && val.trim()) {{
        state.notes[qid] = val;
      }} else {{
        delete state.notes[qid];
      }}
      saveState();
      renderExport();
    }}

    function applyPreset(mode) {{
      QUESTIONS.forEach((q) => {{
        if (mode === "MANDATORY_C_OPT_B") {{
          state.selections[q.qid] = q.mandatory ? "C" : "B";
        }} else {{
          state.selections[q.qid] = mode;
        }}
      }});
      saveState();
      renderUI();
    }}

    function resetAll() {{
      if (!confirm("Reset semua pilihan A/B/C/D dan catatan QA di halaman ini?")) return;
      state.selections = {{}};
      state.notes = {{}};
      saveState();
      QUESTIONS.forEach((q) => {{
        const input = document.getElementById("note-" + q.qid);
        if (input) input.value = "";
      }});
      renderUI();
    }}

    function setFilter(filterName, btnEl) {{
      state.filter = filterName;
      document.querySelectorAll("[data-filter]").forEach((b) => b.classList.remove("active"));
      if (btnEl) btnEl.classList.add("active");
      applyFilterVisibility();
    }}

    function applyFilterVisibility() {{
      QUESTIONS.forEach((q) => {{
        const card = document.getElementById("card-" + q.qid);
        if (!card) return;
        const ans = state.selections[q.qid];
        let show = true;
        if (state.filter === "mandatory") show = q.mandatory;
        else if (state.filter === "optional") show = !q.mandatory;
        else if (state.filter === "unanswered") show = !ans;
        card.style.display = show ? "" : "none";
      }});
    }}

    function sharpnessProfileName(avg) {{
      if (avg === 0) return "Belum ada pilihan";
      if (avg < 1.6) return "Profil: Rapid Smoke (Cepat, Cakupan Tipis)";
      if (avg < 2.5) return "Profil: Balanced QA Standard (Efisien & Proporsional)";
      if (avg < 3.4) return "Profil: High-Precision SDET (Tajam di Edge-Case & Race)";
      return "Profil: Exhaustive Zero-Gap (Ketajaman Maksimal, Biaya CI Tinggi)";
    }}

    function computeSummary() {{
      let mandatoryAnswered = 0;
      let optionalAnswered = 0;
      let sharpnessSum = 0;
      let sharpnessCount = 0;
      let apiTc = 0;
      let e2eTc = 0;
      let perfMetaTc = 0;
      const dist = {{ A: 0, B: 0, C: 0, D: 0, DEFER: 0 }};
      const missingMandatory = [];

      QUESTIONS.forEach((q) => {{
        const pick = state.selections[q.qid];
        if (!pick) {{
          if (q.mandatory) missingMandatory.push(q.qid);
          return;
        }}
        if (q.mandatory) mandatoryAnswered++;
        else optionalAnswered++;

        if (pick === "DEFER") {{
          dist.DEFER++;
          return;
        }}

        dist[pick] = (dist[pick] || 0) + 1;
        const optObj = q.options.find((o) => o.key === pick);
        if (!optObj) return;
        sharpnessSum += optObj.sharpness;
        sharpnessCount++;

        const layersUpper = optObj.layers.toUpperCase();
        if (q.qid === "Q23") {{
          e2eTc += optObj.tc_estimate_count;
        }} else if (q.qid === "Q22" || q.qid === "Q24") {{
          perfMetaTc += optObj.tc_estimate_count;
        }} else if (layersUpper.includes("E2E")) {{
          apiTc += Math.max(1, optObj.tc_estimate_count - 2);
          e2eTc += 2;
        }} else {{
          apiTc += optObj.tc_estimate_count;
        }}
      }});

      const avgSharpness = sharpnessCount > 0 ? sharpnessSum / sharpnessCount : 0;
      return {{
        mandatoryAnswered,
        optionalAnswered,
        avgSharpness,
        apiTc,
        e2eTc,
        perfMetaTc,
        totalTc: apiTc + e2eTc + perfMetaTc,
        dist,
        missingMandatory
      }};
    }}

    function buildJsonManifest(summary) {{
      return {{
        schema_version: "1.0.0",
        project: "NusaBill",
        stage: "Tahap B — Formal Test Design & Automation",
        source_of_truth: "docs/TC_DESIGN_ADVISOR.md",
        generated_at_utc: new Date().toISOString(),
        summary: {{
          mandatory_answered: summary.mandatoryAnswered,
          mandatory_total: 16,
          optional_answered: summary.optionalAnswered,
          optional_total: 8,
          all_mandatory_complete: summary.missingMandatory.length === 0,
          missing_mandatory: summary.missingMandatory,
          average_sharpness: Number(summary.avgSharpness.toFixed(2)),
          profile_classification: sharpnessProfileName(summary.avgSharpness),
          estimated_tc_counts: {{
            total: summary.totalTc,
            api_and_unit: summary.apiTc,
            e2e_ui: summary.e2eTc,
            k6_and_ci_meta: summary.perfMetaTc
          }},
          option_distribution: summary.dist
        }},
        decisions: QUESTIONS.map((q) => {{
          const pick = state.selections[q.qid] || null;
          const optObj = pick && pick !== "DEFER" ? q.options.find((o) => o.key === pick) : null;
          return {{
            id: q.qid,
            phase: q.phase,
            mandatory: q.mandatory,
            title: q.title,
            selected_option: pick,
            selected_label: pick === "DEFER" ? "DEFER (Out-of-Scope Iterasi Awal)" : (optObj ? optObj.label : null),
            sharpness: optObj ? optObj.sharpness : null,
            estimated_tc: optObj ? optObj.tc_estimate_label : (pick === "DEFER" ? "0 TC (Deferred)" : null),
            target_layers: optObj ? optObj.layers : null,
            anchored_docs: q.reference_docs.map((d) => "docs/" + d + ".md"),
            anchored_rules: q.anchored_rules,
            generation_spec: optObj ? optObj.description : null,
            accepted_blind_spots: optObj ? optObj.cons : (pick === "DEFER" ? "Ditunda secara sadar ke iterasi berikutnya" : null),
            qa_notes: state.notes[q.qid] || ""
          }};
        }})
      }};
    }}

    function buildAntigravityPrompt(summary) {{
      const lines = [];
      lines.push("Berikut keputusan kalibrasi strategi desain Test Case Tahap B saya dari `docs/TC_DESIGN_ADVISOR.md` (24 Pertanyaan Fase 0–13):");
      lines.push("");
      lines.push(`- Progres Mandatory: ${{summary.mandatoryAnswered}}/16 | Optional: ${{summary.optionalAnswered}}/8`);
      lines.push(`- Indeks Ketajaman Rata-rata: ${{summary.avgSharpness.toFixed(2)}}/4.00 (${{sharpnessProfileName(summary.avgSharpness)}})`);
      lines.push(`- Estimasi Volume Target: ~${{summary.totalTc}} TC (API/Unit: ~${{summary.apiTc}}, E2E UI: ~${{summary.e2eTc}}, k6/CI Meta: ~${{summary.perfMetaTc}})`);
      lines.push("");
      lines.push("### Matriks Pilihan Q01 – Q24");

      QUESTIONS.forEach((q) => {{
        const pick = state.selections[q.qid] || "BELUM_DIJAWAB";
        const tag = q.mandatory ? "MANDATORY" : "OPTIONAL";
        const optObj = pick !== "DEFER" && pick !== "BELUM_DIJAWAB"
          ? q.options.find((o) => o.key === pick)
          : null;
        const label = optObj
          ? `Opsi ${{pick}} (${{optObj.label}} | ${{optObj.sharpness}}/4 | ${{optObj.tc_estimate_label}} | ${{optObj.layers}})`
          : pick;
        const note = state.notes[q.qid] ? ` — Catatan QA: "${{state.notes[q.qid]}}"` : "";
        lines.push(`- **${{q.qid}}** [${{q.phase}} | ${{tag}}] ${{q.title}}: **${{label}}**${{note}}`);
      }});

      lines.push("");
      lines.push("### Instruksi Eksekusi untuk Antigravity");
      lines.push("Gunakan `docs/TC_DESIGN_ADVISOR.md` beserta 11 dokumen spesifikasi Fase 14 di `docs/` sebagai satu-satunya acuan (jangan mengarang fitur di luar dokumen):");
      lines.push("1. Perbarui `docs/TEST_STRATEGY.md`: isi bagian In-Scope, Out-of-Scope / Accepted Trade-offs (termasuk item OPTIONAL yang berstatus `DEFER` atau risiko blind-spot dari opsi yang saya pilih), serta Risk-Based Prioritization (`P0`–`P3`).");
      lines.push("2. Susun desain skenario formal di `docs/TEST_CASES.md` secara bertahap per modul (EP/BVA, Decision Table, State Transition, Idempotency/Concurrency, RBAC/Anti-IDOR, dan E2E UI) persis mengikuti tingkat ketajaman A/B/C/D yang saya pilih pada Q01–Q24 beserta Catatan QA saya.");
      lines.push("3. Perbarui `docs/RTM.md` agar setiap `BR-*`, `FR-*`, dan `IMP-*` terpetakan ke `TC-ID` yang dihasilkan, lalu beri evaluasi kritis bila ada kombinasi pilihan saya yang meninggalkan celah risiko tinggi.");

      return lines.join("\\n");
    }}

    function renderExport() {{
      const summary = computeSummary();
      document.getElementById("m-mandatory").textContent = `${{summary.mandatoryAnswered}} / 16`;
      document.getElementById("m-optional").textContent = `Optional terjawab: ${{summary.optionalAnswered}} / 8`;
      document.getElementById("m-sharpness").textContent = `${{summary.avgSharpness.toFixed(2)}} / 4.00`;
      document.getElementById("m-profile-label").textContent = sharpnessProfileName(summary.avgSharpness);
      document.getElementById("m-total-tc").textContent = `~${{summary.totalTc}} TC`;
      document.getElementById("m-layer-split").textContent =
        `API: ~${{summary.apiTc}} • E2E: ~${{summary.e2eTc}} • k6/Meta: ~${{summary.perfMetaTc}}`;
      document.getElementById("m-dist").textContent =
        `A:${{summary.dist.A}} B:${{summary.dist.B}} C:${{summary.dist.C}} D:${{summary.dist.D}}`;
      document.getElementById("m-defer-count").textContent = `Defer Optional: ${{summary.dist.DEFER}}`;

      const statusEl = document.getElementById("export-status");
      if (summary.missingMandatory.length === 0) {{
        statusEl.className = "status-banner ready";
        statusEl.textContent =
          "✓ Seluruh 16 pertanyaan MANDATORY sudah terjawab! Profil strategi siap disalin atau diunduh untuk diproses di Antigravity.";
      }} else {{
        statusEl.className = "status-banner warn";
        statusEl.textContent =
          `Masih ada ${{summary.missingMandatory.length}} pertanyaan MANDATORY yang belum dipilih: ${{summary.missingMandatory.join(", ")}}`;
      }}

      document.getElementById("prompt-output").value = buildAntigravityPrompt(summary);
    }}

    function renderUI() {{
      QUESTIONS.forEach((q) => {{
        const pick = state.selections[q.qid];
        const card = document.getElementById("card-" + q.qid);
        if (card) {{
          card.classList.remove("unanswered-mandatory", "answered");
          if (pick) card.classList.add("answered");
          else if (q.mandatory) card.classList.add("unanswered-mandatory");
        }}
        document.querySelectorAll(`.opt-card[data-qid="${{q.qid}}"]`).forEach((el) => {{
          el.classList.toggle("selected", el.getAttribute("data-opt") === pick);
        }});
        const noteInput = document.getElementById("note-" + q.qid);
        if (noteInput && state.notes[q.qid] !== undefined && noteInput !== document.activeElement) {{
          noteInput.value = state.notes[q.qid];
        }}
      }});
      applyFilterVisibility();
      renderExport();
    }}

    async function copyAntigravityPrompt() {{
      const textarea = document.getElementById("prompt-output");
      textarea.select();
      try {{
        await navigator.clipboard.writeText(textarea.value);
      }} catch (_e) {{
        document.execCommand("copy");
      }}
      const fb = document.getElementById("copy-feedback");
      fb.textContent = "✓ Prompt berhasil disalin! Tinggal paste ke chat Antigravity.";
      setTimeout(() => {{ fb.textContent = ""; }}, 4000);
    }}

    function downloadJsonProfile() {{
      const summary = computeSummary();
      const payload = JSON.stringify(buildJsonManifest(summary), null, 2);
      const blob = new Blob([payload], {{ type: "application/json;charset=utf-8" }});
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "tc-design-profile.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }}

    loadState();
    renderUI();
  </script>
</body>
</html>
"""


def render_index_html(
    pages_by_stem: dict[str, DocPage],
    generated_at: str,
    advisor_enabled: bool,
) -> str:
    """Assemble docs-html/index.html linking to every converted document + TC Advisor."""
    categorized_stems: set[str] = set()
    category_blocks: list[str] = []

    def _card_html(p: DocPage) -> str:
        badges = [f'<span class="pill">{p.table_count} tabel</span>']
        if p.has_mermaid:
            badges.append('<span class="pill pill-mermaid">Mermaid</span>')
        kb = max(1, round(p.size_bytes / 1024))
        search_blob = html.escape(f"{p.md_name} {p.title} {p.summary}".lower())
        return (
            f'<a class="doc-card" href="{html.escape(p.html_name)}" data-search="{search_blob}">'
            f"<div>"
            f'<div class="doc-card-title">{html.escape(p.md_name)}</div>'
            f'<div class="doc-card-heading">{html.escape(p.title)}</div>'
            f'<div class="doc-card-summary">{html.escape(p.summary)}</div>'
            f"</div>"
            f'<div class="doc-card-footer">{"".join(badges)}<span>• {kb} KB</span></div>'
            f"</a>"
        )

    for cat_title, cat_desc, stems in CATEGORY_ORDER:
        cards: list[str] = []
        for stem in sorted(stems):
            page = pages_by_stem.get(stem)
            if page is None:
                continue
            categorized_stems.add(stem)
            cards.append(_card_html(page))
        if cards:
            category_blocks.append(
                f'<section class="category-section">'
                f'<div class="category-header">'
                f"<h2>{html.escape(cat_title)} ({len(cards)})</h2>"
                f"<p>{html.escape(cat_desc)}</p>"
                f"</div>"
                f'<div class="doc-grid">{"".join(cards)}</div>'
                f"</section>"
            )

    uncategorized = [
        page for stem, page in sorted(pages_by_stem.items()) if stem not in categorized_stems
    ]
    if uncategorized:
        cards = [_card_html(p) for p in uncategorized]
        category_blocks.append(
            f'<section class="category-section">'
            f'<div class="category-header">'
            f"<h2>Dokumen Lainnya ({len(cards)})</h2>"
            f"<p>File Markdown tambahan di folder docs/.</p>"
            f"</div>"
            f'<div class="doc-grid">{"".join(cards)}</div>'
            f"</section>"
        )

    total_docs = len(pages_by_stem)
    total_mermaid = sum(1 for p in pages_by_stem.values() if p.has_mermaid)
    total_tables = sum(p.table_count for p in pages_by_stem.values())

    advisor_promo = (
        '<section class="advisor-promo-card">'
        "<div>"
        "<h2>★ Baru: Simulator 24 Keputusan Strategi Desain Test Case (Pilihan A / B / C / D)</h2>"
        "<p>"
        "Tentukan seberapa tajam cakupan BVA, Decision Table, State Transition, Concurrency, RBAC/IDOR, E2E, dan k6 Anda "
        "dari Fase 0 sampai Fase 13 (16 Mandatory + 8 Optional). Lihat kelebihan/kekurangan tiap opsi secara jujur, "
        "lalu ekspor <code>tc-design-profile.json</code> atau salin Prompt Siap Pakai ke Antigravity."
        "</p>"
        "</div>"
        '<a class="btn-primary-light" href="tc-advisor.html">Mulai Kalibrasi 24 Pertanyaan →</a>'
        "</section>"
        if advisor_enabled
        else ""
    )

    return f"""<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Indeks Dokumentasi NusaBill ({total_docs} Dokumen)</title>
  <style>
{CSS_STYLES}
  </style>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="index.html">
      <span class="brand-badge">NUSABILL DOCS</span>
      <span>Portal Dokumentasi HTML Lokal</span>
    </a>
    <div class="topbar-meta">
      <span class="pill">{total_docs} Dokumen</span>
      <span class="pill">{total_tables} Tabel</span>
      <span class="pill pill-mermaid">{total_mermaid} Dokumen Berdiagram Mermaid</span>
      <a class="btn-advisor-nav" href="tc-advisor.html">★ Simulator 24 Keputusan TC</a>
    </div>
  </header>

  <main class="layout-single">
    <section class="hero">
      <h1>Dokumentasi Sistem &amp; Pengujian NusaBill</h1>
      <p>
        Versi HTML statis yang mudah dibaca dari seluruh file <code>docs/*.md</code>.
        Jalankan ulang <code>python scripts/build_docs.py</code> kapan saja setelah dokumen Markdown diperbarui.
      </p>
    </section>

    {advisor_promo}

    <div class="search-bar">
      <input
        id="doc-search"
        class="search-input"
        type="search"
        placeholder="Cari nama file, judul, kode BR/FR/ADR, atau topik (mis. AUTHZ_MATRIX, refund, promo, RTM, advisor)..."
        aria-label="Cari dokumen"
      />
    </div>

    {"".join(category_blocks)}

    <footer class="footer">
      <span>Dihasilkan oleh <code>scripts/build_docs.py</code> dari <code>docs/*.md</code></span>
      <span>Build terakhir: {html.escape(generated_at)} UTC</span>
    </footer>
  </main>

  <script>
    const searchInput = document.getElementById('doc-search');
    const cards = Array.from(document.querySelectorAll('.doc-card'));
    const sections = Array.from(document.querySelectorAll('.category-section'));
    searchInput.addEventListener('input', () => {{
      const q = searchInput.value.trim().toLowerCase();
      cards.forEach((card) => {{
        const hay = card.getAttribute('data-search') || '';
        card.style.display = !q || hay.includes(q) ? '' : 'none';
      }});
      sections.forEach((sec) => {{
        const anyVisible = Array.from(sec.querySelectorAll('.doc-card')).some(
          (c) => c.style.display !== 'none'
        );
        sec.style.display = anyVisible ? '' : 'none';
      }});
    }});
  </script>
</body>
</html>
"""


def build_all_docs(source_dir: Path, output_dir: Path) -> tuple[list[DocPage], int]:
    """Convert every *.md file in source_dir into output_dir/*.html + index.html + tc-advisor.html."""
    if not source_dir.is_dir():
        raise FileNotFoundError(f"Source directory not found: {source_dir}")

    md_files = sorted(source_dir.glob("*.md"), key=lambda p: p.name.lower())
    if not md_files:
        raise FileNotFoundError(f"No Markdown files found in {source_dir}")

    output_dir.mkdir(parents=True, exist_ok=True)
    for stale_html in output_dir.glob("*.html"):
        stale_html.unlink()

    known_stems = {p.stem for p in md_files}
    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

    raw_rendered: dict[str, tuple[str, str]] = {}
    pages_by_stem: dict[str, DocPage] = {}

    extensions = [
        "tables",
        "fenced_code",
        "codehilite",
        "toc",
        "sane_lists",
        "attr_list",
    ]
    extension_configs = {
        "codehilite": {
            "guess_lang": False,
            "noclasses": False,
        },
        "toc": {
            "toc_depth": "2-3",
        },
    }

    for md_path in md_files:
        md_text = md_path.read_text(encoding="utf-8")
        title, summary = extract_title_and_summary(md_text, md_path.stem)
        prepped_md, mermaid_map = extract_mermaid_blocks(md_text)

        md_converter = markdown.Markdown(
            extensions=extensions,
            extension_configs=extension_configs,
            output_format="html",
        )
        converted_html = md_converter.convert(prepped_md)
        toc_html = getattr(md_converter, "toc", "")
        final_body = wrap_tables_and_rewrite_links(converted_html, known_stems, mermaid_map)
        table_count = final_body.count("<table")

        page = DocPage(
            stem=md_path.stem,
            md_name=md_path.name,
            html_name=f"{md_path.stem}.html",
            title=title,
            summary=summary,
            size_bytes=len(md_text.encode("utf-8")),
            has_mermaid=bool(mermaid_map),
            table_count=table_count,
        )
        pages_by_stem[page.stem] = page
        raw_rendered[page.stem] = (final_body, toc_html)

    advisor_md_path = source_dir / "TC_DESIGN_ADVISOR.md"
    advisor_questions: list[AdvisorQuestion] = []
    if advisor_md_path.is_file():
        advisor_questions = parse_advisor_markdown(advisor_md_path)
        advisor_html = render_tc_advisor_html(
            questions=advisor_questions,
            known_stems=known_stems,
            generated_at=generated_at,
        )
        (output_dir / "tc-advisor.html").write_text(
            advisor_html, encoding="utf-8", newline="\n"
        )

    for stem, page in sorted(pages_by_stem.items()):
        body_html, toc_html = raw_rendered[stem]
        sidebar_html = build_sidebar_html(pages_by_stem, active_stem=stem)
        full_html = render_doc_page_html(
            page=page,
            body_html=body_html,
            toc_html=toc_html,
            sidebar_html=sidebar_html,
            generated_at=generated_at,
        )
        (output_dir / page.html_name).write_text(full_html, encoding="utf-8", newline="\n")

    index_html = render_index_html(
        pages_by_stem,
        generated_at=generated_at,
        advisor_enabled=bool(advisor_questions),
    )
    (output_dir / "index.html").write_text(index_html, encoding="utf-8", newline="\n")

    return [pages_by_stem[k] for k in sorted(pages_by_stem)], len(advisor_questions)


def parse_args(argv: list[str]) -> argparse.Namespace:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(
        description="Convert docs/*.md to readable HTML pages in docs-html/ + interactive tc-advisor.html."
    )
    parser.add_argument(
        "--source",
        type=Path,
        default=repo_root / "docs",
        help="Source directory containing *.md files (default: <repo>/docs)",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=repo_root / "docs-html",
        help="Target directory for generated *.html files (default: <repo>/docs-html)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv if argv is not None else sys.argv[1:])
    pages, advisor_count = build_all_docs(
        source_dir=args.source.resolve(),
        output_dir=args.output.resolve(),
    )
    mermaid_docs = sum(1 for p in pages if p.has_mermaid)
    total_tables = sum(p.table_count for p in pages)
    advisor_note = (
        f" + tc-advisor.html ({advisor_count} interactive questions)" if advisor_count else ""
    )
    print(
        f"Built {len(pages)} HTML doc pages + index.html{advisor_note} in '{args.output}' "
        f"({total_tables} tables, {mermaid_docs} pages with Mermaid diagrams)."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
