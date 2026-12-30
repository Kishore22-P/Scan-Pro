/**
 * SCAN PRO — Settings, Profile, Reminders & Chart.js Storage Analytics
 */

import { apiFetch } from './api.js';
import { logoutUser } from './auth.js';
import { getPendingOfflineUploads, syncOfflineQueue } from './db-offline.js';
import { loadExternalScript } from './pdf-tools.js';
import { escapeHtml, formatBytes, formatDate, showConfirm, showToast, toggleTheme } from './ui.js';

let charts = [];

export async function initSettingsPage(user, profile) {
  const nameInput = document.getElementById('profileFullName');
  const emailDisplay = document.getElementById('profileEmail');
  const saveProfileBtn = document.getElementById('saveProfileBtn');
  const darkToggle = document.getElementById('darkModeSwitch');
  const notifyToggle = document.getElementById('notificationsSwitch');
  const logoutBtn = document.getElementById('settingsLogoutBtn');
  const offlineCountEl = document.getElementById('offlineQueueCount');
  const syncNowBtn = document.getElementById('settingsSyncBtn');

  if (nameInput) nameInput.value = profile?.full_name || user?.displayName || '';
  if (emailDisplay) emailDisplay.textContent = user?.email || '';
  window.addEventListener('scanpro:profile-synced', (e) => {
    const p = e.detail;
    if (nameInput && p?.full_name) nameInput.value = p.full_name;
    if (notifyToggle && typeof p?.notifications_enabled === 'boolean') {
      notifyToggle.checked = p.notifications_enabled;
    }
  });
  if (darkToggle) {
    darkToggle.checked = document.documentElement.getAttribute('data-theme') === 'dark';
    darkToggle.onchange = () => toggleTheme();
  }
  if (notifyToggle) {
    notifyToggle.checked = profile?.notifications_enabled !== false;
    notifyToggle.onchange = async () => {
      const enabled = notifyToggle.checked;
      if (enabled && 'Notification' in window && Notification.permission === 'default') {
        await Notification.requestPermission().catch(() => {});
      }
      try {
        await apiFetch('api/auth', { method: 'PATCH', body: { notificationsEnabled: enabled } });
        showToast(`Reminders notifications ${enabled ? 'enabled' : 'disabled'}`, 'success');
      } catch (err) {
        notifyToggle.checked = !enabled;
        showToast(err.message || 'Could not update notification preference', 'error');
      }
    };
  }

  saveProfileBtn?.addEventListener('click', async () => {
    const fullName = nameInput.value.trim();
    if (!fullName) return showToast('Name cannot be empty', 'warning');
    saveProfileBtn.disabled = true;
    try {
      await apiFetch('api/auth', { method: 'PATCH', body: { fullName } });
      showToast('Profile updated!', 'success');
    } catch (err) {
      showToast(err.message || 'Could not update profile', 'error');
    } finally {
      saveProfileBtn.disabled = false;
    }
  });

  logoutBtn?.addEventListener('click', async () => {
    const ok = await showConfirm({
      title: 'Sign Out',
      message: 'Sign out of SCAN PRO on this device?',
      confirmText: 'Sign Out'
    });
    if (ok) await logoutUser();
  });

  async function refreshOfflineQueue() {
    const items = await getPendingOfflineUploads().catch(() => []);
    if (offlineCountEl) offlineCountEl.textContent = `${items.length} pending scan(s) queued offline`;
  }
  syncNowBtn?.addEventListener('click', async () => {
    const res = await syncOfflineQueue();
    showToast(`Synced ${res.synced} scan(s), ${res.remaining} remaining`, 'success');
    refreshOfflineQueue();
    loadAnalyticsCharts();
  });

  await Promise.all([refreshOfflineQueue(), loadReminders('all'), loadAnalyticsCharts()]);
  bindReminderForm();
}

function bindReminderForm() {
  const form = document.getElementById('newReminderForm');
  const filterBtns = document.querySelectorAll('.rem-filter-btn');

  filterBtns.forEach((btn) => {
    btn.onclick = () => {
      filterBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      loadReminders(btn.dataset.filter);
    };
  });

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('customRemTitle').value.trim();
    const dt = document.getElementById('customRemDate').value;
    const notes = document.getElementById('customRemNotes').value.trim();
    if (!title || !dt) return showToast('Enter title and date', 'warning');

    try {
      await apiFetch('api/reminders', {
        method: 'POST',
        body: {
          title,
          remindAt: new Date(dt).toISOString(),
          reminderType: 'custom',
          notes
        }
      });
      form.reset();
      showToast('Reminder created!', 'success');
      loadReminders('all');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function loadReminders(filter = 'all') {
  const listEl = document.getElementById('remindersListContainer');
  if (!listEl) return;
  try {
    const res = await apiFetch(`api/reminders?filter=${encodeURIComponent(filter)}`);
    const items = res.reminders || [];
    if (!items.length) {
      listEl.innerHTML = `<p style="font-size:0.86rem;color:var(--text-muted);">No reminders found in this view.</p>`;
      return;
    }

    const now = Date.now();
    listEl.innerHTML = '';
    items.forEach((r) => {
      const dueMs = new Date(r.remind_at).getTime();
      const isOverdue = r.status === 'pending' && dueMs < now;
      const row = document.createElement('div');
      row.className = 'list-row reminder-row';
      row.innerHTML = `
        <div style="min-width:0;flex:1;overflow-wrap:anywhere;">
          <div style="font-weight:700;font-size:0.9rem;">${escapeHtml(r.title)}</div>
          <div style="font-size:0.76rem;color:var(--text-muted);">
            ${escapeHtml(r.document_title || r.reminder_type)} • Due ${formatDate(r.remind_at)}
            ${r.notes ? ` — ${escapeHtml(r.notes)}` : ''}
          </div>
        </div>
        <div class="reminder-row-actions" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex-shrink:0;">
          <span class="badge ${isOverdue ? 'badge-danger' : r.status === 'completed' ? 'badge-success' : 'badge-warn'}">
            ${isOverdue ? 'Expired' : escapeHtml(r.status)}
          </span>
          ${r.status === 'pending' ? '<button type="button" class="btn btn-sm btn-secondary rem-done-btn">Done</button>' : ''}
          <button type="button" class="btn btn-sm btn-danger rem-del-btn">Delete</button>
        </div>
      `;
      row.querySelector('.rem-done-btn')?.addEventListener('click', async () => {
        try {
          await apiFetch('api/reminders', { method: 'PATCH', body: { id: r.id, status: 'completed' } });
          showToast('Reminder marked completed', 'success');
          loadReminders(filter);
        } catch (err) {
          showToast(err.message || 'Could not update reminder', 'error');
        }
      });
      row.querySelector('.rem-del-btn').onclick = async () => {
        try {
          await apiFetch(`api/reminders?id=${encodeURIComponent(r.id)}`, { method: 'DELETE' });
          showToast('Reminder removed', 'info');
          loadReminders(filter);
        } catch (err) {
          showToast(err.message || 'Could not remove reminder', 'error');
        }
      };
      listEl.appendChild(row);
    });
  } catch (err) {
    listEl.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message)}</p>`;
  }
}

async function loadAnalyticsCharts() {
  try {
    const data = await apiFetch('api/analytics');
    const s = data.stats || {};
    const totalUsedEl = document.getElementById('analyticsTotalUsed');
    const totalDocsEl = document.getElementById('analyticsTotalDocs');
    if (totalUsedEl) totalUsedEl.textContent = `${formatBytes(s.storage_used_bytes || 0)} / ${formatBytes(s.storage_quota_bytes || 0)}`;
    if (totalDocsEl) totalDocsEl.textContent = `${s.total_documents ?? 0} documents across ${s.total_folders ?? 0} folders`;

    await loadExternalScript('https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js');
    charts.forEach((c) => c.destroy());
    charts = [];

    const catCtx = document.getElementById('analyticsCategoryChart');
    if (catCtx) {
      const cats = data.byCategory || [];
      charts.push(
        new window.Chart(catCtx, {
          type: 'bar',
          data: {
            labels: cats.length ? cats.map((c) => c.category) : ['No Data'],
            datasets: [
              {
                label: 'Storage (KB)',
                data: cats.length ? cats.map((c) => Math.round(Number(c.bytes) / 1024)) : [0],
                backgroundColor: '#7C3AED',
                borderRadius: 8
              }
            ]
          },
          options: { responsive: true, maintainAspectRatio: false }
        })
      );
    }

    const typeCtx = document.getElementById('analyticsTypeChart');
    if (typeCtx) {
      const types = data.pdfVsImages || [];
      charts.push(
        new window.Chart(typeCtx, {
          type: 'doughnut',
          data: {
            labels: types.length ? types.map((t) => `${t.group_type} (${t.count})`) : ['No Files'],
            datasets: [
              {
                data: types.length ? types.map((t) => Math.max(1, Math.round(Number(t.bytes) / 1024))) : [1],
                backgroundColor: ['#DB2777', '#F472B6'],
                borderWidth: 0
              }
            ]
          },
          options: { responsive: true, maintainAspectRatio: false, cutout: '64%' }
        })
      );
    }

    const monthlyCtx = document.getElementById('analyticsMonthlyChart');
    if (monthlyCtx) {
      const months = data.monthlyActivity || [];
      charts.push(
        new window.Chart(monthlyCtx, {
          type: 'line',
          data: {
            labels: months.map((m) => m.label),
            datasets: [
              {
                label: 'Total Uploads',
                data: months.map((m) => m.uploads),
                borderColor: '#7C3AED',
                backgroundColor: 'rgba(124, 58, 237, 0.14)',
                fill: true,
                tension: 0.35
              },
              {
                label: 'Camera Scans',
                data: months.map((m) => m.scans),
                borderColor: '#DB2777',
                backgroundColor: 'rgba(219, 39, 119, 0.14)',
                fill: true,
                tension: 0.35
              }
            ]
          },
          options: { responsive: true, maintainAspectRatio: false }
        })
      );
    }
  } catch (err) {
    console.warn('[SCAN PRO] Analytics chart error:', err.message);
  }
}
