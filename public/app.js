const SVG_NS = 'http://www.w3.org/2000/svg';
const PACKS = ['core', 'coding', 'work', 'personal'];

// Strictly in-memory session state (never persisted to storage or cookies)
let ownerSecret = null;
let themeOverride = null;
let activeTab = 'sync';
let selectedPack = '';
let lastCopiedToon = '';
let previewOpen = false;
let toastTimer = null;

let statsData = null;
let pendingFacts = [];
let vaultFacts = [];
let auditRows = [];
let loading = false;

const root = document.getElementById('root');

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child !== null && child !== undefined) {
      node.append(typeof child === 'string' ? document.createTextNode(child) : child);
    }
  }
  return node;
}

function icon(name, size = 16) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const paths = {
    seal: ['M12 3l7 4v5c0 5-3.5 8-7 9-3.5-1-7-4-7-9V7l7-4z', 'M12 9v6', 'M9 12h6'],
    sync: ['M21 12a9 9 0 0 0-9-9 9 9 0 0 0-6.36 2.64L3 8', 'M3 3v5h5', 'M3 12a9 9 0 0 0 9 9 9 9 0 0 0 6.36-2.64L21 16', 'M16 16h5v5'],
    inbox: ['M4 4h16v12H4z', 'M4 13h4l2 2h4l2-2h4'],
    vault: ['M4 6h16v12H4z', 'M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z', 'M4 10h2', 'M4 14h2'],
    audit: ['M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2', 'M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v0a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2z', 'M9 12h6', 'M9 16h4'],
    lock: ['M7 11V7a5 5 0 0 1 10 0v4', 'M5 11h14v10H5z'],
    sun: ['M12 4v2', 'M12 18v2', 'M4 12h2', 'M18 12h2', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'],
    copy: ['M9 9h11v11H9z', 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1'],
    chevron: ['M6 9l6 6 6-6'],
  };

  for (const d of paths[name] ?? []) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

function relTime(ms) {
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function showToast(message) {
  const prev = document.querySelector('.toast');
  if (prev) prev.remove();
  if (toastTimer) clearTimeout(toastTimer);
  const t = el('div', { class: 'toast', role: 'status', text: message });
  document.body.appendChild(t);
  toastTimer = setTimeout(() => t.remove(), 2600);
}

async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${ownerSecret}`);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(path, { ...options, headers });
  if (res.status === 401) {
    ownerSecret = null;
    render();
    throw new Error('unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

function toggleTheme() {
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const current = themeOverride ?? (prefersDark ? 'dark' : 'light');
  themeOverride = current === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = themeOverride;
}

function lockVault() {
  ownerSecret = null;
  statsData = null;
  pendingFacts = [];
  vaultFacts = [];
  auditRows = [];
  lastCopiedToon = '';
  render();
}

async function loadTabData() {
  loading = true;
  render();
  try {
    const [statsRes, pendRes] = await Promise.all([apiFetch('/api/stats'), apiFetch('/api/pending')]);
    statsData = statsRes.data;
    pendingFacts = pendRes.data.facts ?? [];

    if (activeTab === 'vault') {
      const q = selectedPack ? `?pack_id=${encodeURIComponent(selectedPack)}` : '';
      const factsRes = await apiFetch(`/api/facts${q}`);
      vaultFacts = factsRes.data.facts ?? [];
    } else if (activeTab === 'audit') {
      const auditRes = await apiFetch('/api/audit');
      auditRows = auditRes.data.audit ?? [];
    }
  } finally {
    loading = false;
    render();
  }
}

function switchTab(tab) {
  if (activeTab === tab) return;
  activeTab = tab;
  loadTabData();
}

function renderLockScreen(errorMsg = '') {
  const input = el('input', {
    class: 'field-input mono',
    type: 'password',
    placeholder: 'Paste OWNER_SECRET',
    autocomplete: 'current-password',
  });
  const errBox = el('div', { class: 'error-inline', text: errorMsg });
  const btn = el('button', { class: 'btn-primary btn-full', type: 'submit', text: 'Unlock Vault' });

  const form = el(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        const candidate = input.value.trim();
        if (!candidate) {
          errBox.textContent = 'Enter your OWNER_SECRET.';
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Verifying...';
        errBox.textContent = '';
        try {
          const res = await fetch('/api/stats', {
            headers: { Authorization: `Bearer ${candidate}` },
          });
          if (res.status === 401) {
            errBox.textContent = 'Invalid OWNER_SECRET.';
            return;
          }
          if (!res.ok) {
            errBox.textContent = `Server error (${res.status}).`;
            return;
          }
          ownerSecret = candidate;
          statsData = await res.json();
          input.value = '';
          activeTab = 'sync';
          await loadTabData();
        } catch {
          errBox.textContent = 'Network error reaching MemVault.';
        } finally {
          btn.disabled = false;
          btn.textContent = 'Unlock Vault';
        }
      },
    },
    [input, btn, errBox]
  );

  return el('div', { class: 'lock-screen' }, [
    el('div', { class: 'lock-card' }, [
      el('div', { class: 'lock-brand' }, [icon('seal', 24), el('h1', { class: 'wordmark', text: 'MemVault' })]),
      el('p', { class: 'lock-subtitle mono', text: 'Personal Memory Vault' }),
      form,
    ]),
  ]);
}

function renderSyncTab() {
  const endpoint = `${location.origin}/mcp`;
  const claudeReads = statsData?.last_7_days?.get_context_by_model?.claude ?? 0;

  const copyUrlBtn = el(
    'button',
    {
      onclick: async () => {
        await navigator.clipboard.writeText(endpoint);
        copyUrlBtn.textContent = 'Copied';
        showToast('Copied MCP endpoint URL');
        setTimeout(() => {
          copyUrlBtn.textContent = 'Copy URL';
        }, 1800);
      },
    },
    [icon('copy', 14), 'Copy URL']
  );

  const claudeCard = el('div', { class: 'card' }, [
    el('div', { class: 'card-label' }, [
      el('span', {}, [el('span', { class: 'status-dot' }), 'Claude · Live MCP']),
      el('span', { class: 'mono', text: `${claudeReads} reads / 7d` }),
    ]),
    el('div', { class: 'endpoint-row' }, [
      el('span', { class: 'endpoint-url mono', text: endpoint }),
      copyUrlBtn,
    ]),
  ]);

  const targets = [
    { model: 'gemini', title: 'Sync to Gemini', sub: 'core · work packs' },
    { model: 'chatgpt', title: 'Sync to ChatGPT', sub: 'core · personal packs' },
    { model: 'all', title: 'Copy Full Vault', sub: 'all active packs' },
  ];

  const syncRows = targets.map((t) => {
    const btn = el('button', {
      text: 'Copy TOON',
      onclick: async () => {
        btn.disabled = true;
        try {
          const res = await apiFetch(`/api/export?model=${t.model}`);
          lastCopiedToon = res.data.text ?? '';
          await navigator.clipboard.writeText(lastCopiedToon);
          const msg = `Copied · ${res.data.fact_count} facts (~${res.data.est_tokens} tok)`;
          btn.textContent = msg;
          showToast(`${msg} — paste into ${t.model === 'all' ? 'any AI' : t.model}`);
          setTimeout(() => {
            btn.textContent = 'Copy TOON';
          }, 2000);
          render();
        } finally {
          btn.disabled = false;
        }
      },
    });

    return el('div', { class: 'sync-row' }, [
      el('div', {}, [
        el('div', { class: 'sync-row-title', text: t.title }),
        el('div', { class: 'sync-row-sub mono', text: t.sub }),
      ]),
      btn,
    ]);
  });

  const nodes = [
    el('div', { class: 'section-head' }, [
      el('h2', { text: 'Sync' }),
      el('span', { class: 'section-meta mono', text: 'TOON v1.3' }),
    ]),
    claudeCard,
    el('div', { class: 'sync-list' }, syncRows),
  ];

  if (lastCopiedToon) {
    const toggleBtn = el(
      'button',
      {
        class: 'preview-toggle',
        onclick: () => {
          previewOpen = !previewOpen;
          render();
        },
      },
      [el('span', { text: previewOpen ? 'Hide TOON payload' : 'Inspect last copied TOON' }), icon('chevron', 14)]
    );
    nodes.push(toggleBtn);
    if (previewOpen) {
      nodes.push(el('pre', { class: 'toon-pre mono', text: lastCopiedToon }));
    }
  }

  return el('section', {}, nodes);
}

function renderInboxTab() {
  const head = el('div', { class: 'section-head' }, [
    el('h2', { text: 'Inbox' }),
    el('span', { class: 'section-meta mono', text: `${pendingFacts.length} pending` }),
  ]);

  if (loading && pendingFacts.length === 0) {
    return el('section', {}, [head, el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' })]);
  }

  if (pendingFacts.length === 0) {
    return el('section', {}, [
      head,
      el('div', { class: 'empty-state', text: 'All clear. Nothing waiting for approval.' }),
    ]);
  }

  const cards = pendingFacts.map((fact) => {
    const note = el('div', { class: 'error-inline' });
    const card = el('article', { class: 'index-card' });

    const approveBtn = el('button', {
      class: 'btn-approve',
      text: 'Approve',
      onclick: async () => {
        approveBtn.disabled = true;
        const res = await apiFetch(`/api/approve/${fact.id}`, { method: 'POST' });
        if (res.status === 409) {
          note.textContent = 'Already saved in this pack — reject to clear.';
          approveBtn.disabled = false;
          return;
        }
        if (res.ok) {
          card.classList.add('removing');
          setTimeout(() => {
            pendingFacts = pendingFacts.filter((f) => f.id !== fact.id);
            showToast('Fact approved');
            loadTabData();
          }, 160);
        }
      },
    });

    const rejectBtn = el('button', {
      class: 'btn-quiet',
      text: 'Reject',
      onclick: async () => {
        rejectBtn.disabled = true;
        const res = await apiFetch(`/api/reject/${fact.id}`, { method: 'POST' });
        if (res.ok) {
          card.classList.add('removing');
          setTimeout(() => {
            pendingFacts = pendingFacts.filter((f) => f.id !== fact.id);
            showToast('Proposal rejected');
            loadTabData();
          }, 160);
        }
      },
    });

    card.append(
      el('div', { class: 'index-card-meta' }, [
        el('div', { class: 'index-card-meta-left' }, [
          el('span', { class: 'mono', text: `#${fact.id}` }),
          el('span', { class: `pack-badge pack-${fact.pack_id}`, text: fact.pack_id }),
          el('span', { text: `proposed by ${fact.source_model ?? 'ai'}` }),
        ]),
        el('span', { class: 'mono', text: relTime(fact.created_at) }),
      ]),
      el('div', { class: 'index-card-body', text: fact.content }),
      el('div', { class: 'index-card-actions' }, [approveBtn, rejectBtn]),
      note.textContent ? note : null
    );
    return card;
  });

  return el('section', {}, [head, ...cards]);
}

function renderVaultTab() {
  const head = el('div', { class: 'section-head' }, [
    el('h2', { text: 'Vault' }),
    el('span', { class: 'section-meta mono', text: `${vaultFacts.length} shown` }),
  ]);

  const packSel = el(
    'select',
    { class: 'pack-select', 'aria-label': 'Pack' },
    PACKS.map((p) => el('option', { value: p, text: p }))
  );
  const counter = el('span', { class: 'mono section-meta', text: '0/300' });
  const textInput = el('input', {
    class: 'field-input',
    type: 'text',
    maxlength: '300',
    placeholder: 'Add an active fact (e.g. Prefers concise TypeScript)',
    oninput: () => {
      counter.textContent = `${textInput.value.length}/300`;
    },
  });
  const addErr = el('div', { class: 'error-inline' });
  const addBtn = el('button', { class: 'btn-primary', type: 'submit', text: 'Add' });

  const addForm = el(
    'form',
    {
      class: 'card add-form',
      onsubmit: async (e) => {
        e.preventDefault();
        addErr.textContent = '';
        const content = textInput.value.trim();
        if (!content) return;
        addBtn.disabled = true;
        const res = await apiFetch('/api/facts', {
          method: 'POST',
          body: JSON.stringify({ pack_id: packSel.value, content }),
        });
        addBtn.disabled = false;
        if (!res.ok) {
          addErr.textContent = res.data.error === 'duplicate_fact' ? 'Already in this pack.' : `Error: ${res.data.error}`;
          return;
        }
        textInput.value = '';
        counter.textContent = '0/300';
        showToast('Fact added to vault');
        await loadTabData();
      },
    },
    [
      textInput,
      el('div', { class: 'add-form-row' }, [packSel, counter, el('div', { style: 'flex:1' }), addBtn]),
      addErr,
    ]
  );

  const pills = el(
    'div',
    { class: 'filter-pills' },
    ['', ...PACKS].map((p) =>
      el('button', {
        class: `pill ${selectedPack === p ? 'active' : ''}`,
        text: p || 'All',
        onclick: () => {
          selectedPack = p;
          loadTabData();
        },
      })
    )
  );

  const rows =
    vaultFacts.length === 0
      ? [el('div', { class: 'empty-state', text: 'No active facts in this pack yet.' })]
      : vaultFacts.map((fact) => {
          let confirming = false;
          const revokeBtn = el('button', {
            class: 'btn-quiet',
            text: 'Revoke',
            onclick: async () => {
              if (!confirming) {
                confirming = true;
                revokeBtn.textContent = 'Confirm?';
                revokeBtn.className = 'btn-danger-quiet';
                setTimeout(() => {
                  if (confirming) {
                    confirming = false;
                    revokeBtn.textContent = 'Revoke';
                    revokeBtn.className = 'btn-quiet';
                  }
                }, 3000);
                return;
              }
              revokeBtn.disabled = true;
              const res = await apiFetch(`/api/revoke/${fact.id}`, { method: 'POST' });
              if (res.ok) {
                showToast('Fact revoked');
                await loadTabData();
              }
            },
          });

          return el('div', { class: 'fact-row' }, [
            el('div', { class: 'fact-row-content' }, [
              el('div', { text: fact.content }),
              el('div', { class: 'fact-row-meta' }, [
                el('span', { class: `pack-badge pack-${fact.pack_id}`, text: fact.pack_id }),
                el('span', { class: 'mono', text: `#${fact.id}` }),
                el('span', { class: 'mono', text: relTime(fact.activated_at || fact.created_at) }),
              ]),
            ]),
            revokeBtn,
          ]);
        });

  return el('section', {}, [head, addForm, pills, ...rows]);
}

function renderAuditTab() {
  const s = statsData ?? { facts_by_status: {}, last_7_days: { get_context_by_model: {}, owner_decisions: {} } };
  const activeCount = s.facts_by_status?.active ?? 0;
  const pendingCount = s.facts_by_status?.pending ?? 0;
  const reads7d = Object.values(s.last_7_days?.get_context_by_model ?? {}).reduce((a, b) => a + b, 0);
  const approvals7d = s.last_7_days?.owner_decisions?.approve ?? 0;

  const kpis = el('div', { class: 'kpi-grid' }, [
    el('div', { class: 'kpi-card' }, [el('div', { class: 'kpi-val mono', text: String(activeCount) }), el('div', { class: 'kpi-label', text: 'Active Facts' })]),
    el('div', { class: 'kpi-card' }, [el('div', { class: 'kpi-val mono', text: String(pendingCount) }), el('div', { class: 'kpi-label', text: 'Pending' })]),
    el('div', { class: 'kpi-card' }, [el('div', { class: 'kpi-val mono', text: String(reads7d) }), el('div', { class: 'kpi-label', text: '7d AI Reads' })]),
    el('div', { class: 'kpi-card' }, [el('div', { class: 'kpi-val mono', text: String(approvals7d) }), el('div', { class: 'kpi-label', text: '7d Approvals' })]),
  ]);

  const ledger =
    auditRows.length === 0
      ? el('div', { class: 'empty-state', text: 'No audit events recorded yet.' })
      : el(
          'div',
          { class: 'card', style: 'padding: 4px 0;' },
          auditRows.map((row) =>
            el('div', { class: 'ledger-row' }, [
              el('div', {}, [
                el('span', { class: 'pack-badge', text: row.model_id, style: 'margin-right: 8px;' }),
                el('span', { class: 'mono', text: row.action }),
              ]),
              el('div', { class: 'mono section-meta' }, [
                el('span', { text: `${row.fact_count}f · ~${row.est_tokens}t · ${relTime(row.ts)}` }),
              ]),
            ])
          )
        );

  return el('section', {}, [
    el('div', { class: 'section-head' }, [
      el('h2', { text: 'Audit' }),
      el('span', { class: 'section-meta mono', text: 'Last 50 events' }),
    ]),
    kpis,
    ledger,
  ]);
}

function renderNavItems(isDesktop) {
  const tabs = [
    { id: 'sync', label: 'Sync', iconName: 'sync' },
    { id: 'inbox', label: 'Inbox', iconName: 'inbox', badge: pendingFacts.length },
    { id: 'vault', label: 'Vault', iconName: 'vault' },
    { id: 'audit', label: 'Audit', iconName: 'audit' },
  ];

  return tabs.map((t) => {
    const badgeNode = t.badge > 0 ? el('span', { class: 'nav-badge', text: String(t.badge) }) : null;
    if (isDesktop) {
      return el(
        'button',
        {
          class: `nav-item ${activeTab === t.id ? 'active' : ''}`,
          onclick: () => switchTab(t.id),
        },
        [el('span', { class: 'nav-item-left' }, [icon(t.iconName, 16), el('span', { text: t.label })]), badgeNode]
      );
    }
    return el(
      'button',
      {
        class: `nav-item ${activeTab === t.id ? 'active' : ''}`,
        onclick: () => switchTab(t.id),
      },
      [icon(t.iconName, 18), el('span', { text: t.badge > 0 ? `${t.label} (${t.badge})` : t.label })]
    );
  });
}

function render() {
  root.replaceChildren();
  if (!ownerSecret) {
    root.appendChild(renderLockScreen());
    return;
  }

  const themeBtn = el('button', { class: 'icon-btn', title: 'Toggle theme', onclick: toggleTheme }, [icon('sun', 15), 'Theme']);
  const lockBtn = el('button', { class: 'icon-btn', title: 'Lock vault', onclick: lockVault }, [icon('lock', 15), 'Lock']);

  const mobileHeader = el('header', { class: 'mobile-header' }, [
    el('div', { class: 'header-title' }, [icon('seal', 20), el('h1', { class: 'wordmark', text: 'MemVault' })]),
    el('div', { class: 'header-actions' }, [
      el('button', { class: 'icon-btn', 'aria-label': 'Theme', onclick: toggleTheme }, [icon('sun', 15)]),
      el('button', { class: 'icon-btn', 'aria-label': 'Lock', onclick: lockVault }, [icon('lock', 15), 'Lock']),
    ]),
  ]);

  const sidebar = el('aside', { class: 'sidebar' }, [
    el('div', {}, [
      el('div', { class: 'sidebar-brand' }, [icon('seal', 20), el('h1', { class: 'wordmark', text: 'MemVault' })]),
      el('nav', { class: 'sidebar-nav' }, renderNavItems(true)),
    ]),
    el('div', { class: 'sidebar-footer' }, [themeBtn, lockBtn]),
  ]);

  const content =
    activeTab === 'sync'
      ? renderSyncTab()
      : activeTab === 'inbox'
      ? renderInboxTab()
      : activeTab === 'vault'
      ? renderVaultTab()
      : renderAuditTab();

  const mainCol = el('main', { class: 'main-col' }, [content]);
  const bottomNav = el('nav', { class: 'bottom-nav' }, renderNavItems(false));

  root.appendChild(el('div', { class: 'app-shell' }, [mobileHeader, sidebar, mainCol, bottomNav]));
}

window.addEventListener('keydown', (e) => {
  if (!ownerSecret) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const map = { '1': 'sync', '2': 'inbox', '3': 'vault', '4': 'audit' };
  if (map[e.key]) switchTab(map[e.key]);
});

render();
