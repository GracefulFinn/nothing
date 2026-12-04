import { projectUrl, publishableKey } from './config.mjs';
import { parseAmount, expenseTotal, groupExpenses, summarizeDays } from './ledger.mjs?v=negative-expenses';
import { emailForUsername } from './login.mjs';
import { formatDate, formatTimestamp } from './dates.mjs';

const app = document.querySelector('#app');
const notice = document.querySelector('#notice');
const nav = document.querySelector('nav');
const pauseReminder = document.querySelector('.pause-reminder');
const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
const client = projectUrl && publishableKey && globalThis.supabase
  ? globalThis.supabase.createClient(projectUrl, publishableKey) : null;
const presetAmounts = ['0.1', '0.9', '1.5', '5.2', '9.9', '19.9', '29.9', '36.6',
  '52', '59.9', '68.8', '88.8', '100.1', '120', '300'];

let signedIn = false;
let view = { page: 'sessions' };
let busy = false;
let pendingExpense = null;
let memberUidQuery = '';

class SessionNotFoundError extends Error {}

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
function formatMoney(jiao) {
  const value = Number(jiao);
  if (jiao == null || !Number.isSafeInteger(value)) {
    throw new Error('金额数据格式不一致，请刷新页面后重试。');
  }
  return money.format(value / 10);
}
const button = (action, label, id = '', primary = false) =>
  `<button type="button" data-action="${action}" data-id="${escape(id)}"${primary ? ' class="primary"' : ''}>${label}</button>`;
const empty = (text) => `<p class="empty">${text}</p>`;
const heading = (title, right = '', subtitle = '') =>
  `<div class="heading"><div><h1>${escape(title)}</h1>${subtitle ? `<p>${escape(subtitle)}</p>` : ''}</div>${right}</div>`;
const field = (label, name, options = '') =>
  `<label>${label}<input name="${name}" required ${options}></label>`;
const form = (kind, title, fields, label, extra = '') =>
  `<form class="panel" data-form="${kind}"${kind === 'login' ? '' : ' autocomplete="off"'}>
    ${title ? `<h2>${title}</h2>` : ''}${fields}
    <div class="actions"><button type="submit" class="primary">${label}</button>${extra}</div></form>`;
const totalPanel = (label, jiao) => `<div class="hero"><span>${label}</span><strong>${formatMoney(jiao)}</strong></div>`;

async function result(request) {
  const { data, error } = await request;
  if (error) {
    if (['42P01', 'PGRST205', 'PGRST204'].includes(error.code) && /member_groups|group_id/.test(error.message)) {
      throw new Error('请先在 Supabase 运行账号组升级脚本。');
    }
    if (error.code === '23514' && error.message.includes('expenses_amount_jiao_check')) {
      throw new Error('请先运行扣减金额升级脚本，再保存负金额。');
    }
    if (['42703', 'PGRST204'].includes(error.code) && error.message.includes("'level'")) {
      throw new Error('请先运行账号等级升级脚本，再保存账号资料。');
    }
    if (['42703', 'PGRST204'].includes(error.code) && error.message.includes('manual_total_jiao')) {
      throw new Error('请先运行场次金额升级脚本，再设置场次金额。');
    }
    if (['42703', 'PGRST204'].includes(error.code) && /amount_jiao|total_jiao/.test(error.message)) {
      throw new Error('数据库尚未切换到毛，请先执行金额单位升级脚本。');
    }
    if (error.code === '23502' && error.message.includes('"uid"')) {
      throw new Error('请先运行 UID 可留空升级脚本，再保存没有 UID 的账号。');
    }
    if (error.code === '23505' && error.message.includes('member_groups_name_key')) throw new Error('这个账号组名称已存在。');
    if (error.code === '23505') throw new Error('此 UID 已存在，或这笔消费已保存。');
    if (error.code === '42501') throw new Error('当前账号无权操作消费系统。');
    if (error.code === 'invalid_credentials' || error.message === 'Invalid login credentials') {
      throw new Error('用户名或密码不正确。');
    }
    if (error.message === '该成员已归档或不存在') throw new Error('该账号已归档或不存在');
    throw new Error(error.message);
  }
  return data;
}

async function all(query) {
  const rows = [];
  const size = 500;
  for (let offset = 0; ; offset += size) {
    const batch = await result(query().range(offset, offset + size - 1));
    rows.push(...batch);
    if (batch.length < size) return rows;
  }
}

function updateNav() {
  nav.hidden = !signedIn;
  pauseReminder.hidden = !signedIn;
  const tab = ['sessions', 'session', 'new-session', 'edit-session', 'edit-expense'].includes(view.page)
    ? 'sessions' : 'members';
  for (const item of nav.querySelectorAll('button')) {
    if (item.dataset.action === tab) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
}

function login() {
  updateNav();
  app.innerHTML = `<div class="login">${heading('管理员登录')}
    ${form('login', '', field('用户名', 'username', 'autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="32"')
      + field('密码', 'password', 'type="password" autocomplete="current-password"'), '登录')}</div>`;
}

async function sessions() {
  const rows = await all(() => client.from('session_totals').select('*')
    .order('session_date', { ascending: false }).order('created_at', { ascending: false }).order('id'));
  const byDate = new Map();
  for (const session of rows) {
    const date = session.session_date;
    if (!byDate.has(date)) byDate.set(date, { session_date: date, total_jiao: 0, sessions: [] });
    const day = byDate.get(date);
    day.total_jiao += Number(session.manual_total_jiao ?? session.total_jiao);
    day.sessions.push(session);
  }
  const days = [...byDate.values()];
  const currentMonth = today.format(new Date()).slice(0, 7);
  const { months } = summarizeDays(days);
  return heading('场次', button('new-session', '创建场次', '', true))
    + `<div class="overview session-overview">${totalPanel('本月总额', months.get(currentMonth) ?? 0)}</div>`
    + (days.length ? `<div class="session-days">${days.map((day) =>
      `<section>
        <h2 class="session-day-heading"><span>${formatDate(day.session_date)}</span>
          <span>总计 ${formatMoney(day.total_jiao)}</span></h2>
        <div class="collection">${day.sessions.map((session) =>
          `<button type="button" class="row" data-action="session" data-id="${session.id}">
            <span class="row-subject"><b>${escape(session.name)}</b>
              <span class="meta"><span class="tag">${escape(session.type)}</span></span></span>
            <strong class="money">${formatMoney(session.manual_total_jiao ?? session.total_jiao)}</strong>
          </button>`).join('')}</div>
      </section>`).join('')}</div>`
      : empty('暂无场次。创建一个场次即可开始记录。'));
}

const sessionTypes = ['团', '个'];

function sessionForm(session = {}) {
  const typeField = session.id ? field('类型', 'type', `maxlength="80" value="${escape(session.type)}"`)
    : `<fieldset class="session-type"><legend>类型</legend><div class="session-type-options">
      ${sessionTypes.map((type) => `<label><input type="radio" name="type" value="${type}" required><span>${type}</span></label>`).join('')}
      </div></fieldset>`;
  return heading(session.id ? '编辑场次' : '创建场次') + form('session', '场次资料',
    `<div class="grid">${field('场次名', 'name', `maxlength="120" value="${escape(session.name)}"`)}
    ${field('日期', 'session_date', `type="date" value="${session.session_date ?? today.format(new Date())}"`)}
    ${typeField}</div>`,
    session.id ? '保存场次' : '创建场次',
    session.id ? button('session', '取消', session.id) : button('sessions', '取消'));
}

const groupPresetAmounts = ['10', '20', '30', '50', '100', '120', '300'];

function expenseFields(members, selectedMember, sessionType, jiao) {
  const presets = sessionType === '团' ? groupPresetAmounts : presetAmounts;
  const choices = members.map((member) => `<option value="${member.id}"
    ${selectedMember === member.id ? 'selected' : ''}>${member.starred ? '★ ' : ''}${escape(member.nickname)}${member.uid ? ` · ${escape(member.uid)}` : ''}${member.archived_at ? '（已归档）' : ''}</option>`).join('');
  const adding = jiao == null;
  const amount = adding ? '' : (jiao / 10).toFixed(1);
  return `<div class="grid"><label>账号<select name="member_id" required><option value="">选择账号</option>${choices}</select></label>
    <div class="amount-field">
      ${field(adding ? '单价（元）' : '金额（元）', 'amount', `inputmode="decimal" maxlength="15" value="${amount}"`)}
      <button type="button" data-action="toggle-expense-sign" aria-pressed="${amount.startsWith('-')}">扣减</button>
      <button type="button" data-action="open-presets" aria-haspopup="dialog">预置</button>
    </div></div>
    ${adding ? `<div class="expense-quantity">
      <div class="quantity-control">
        <label for="expense-quantity">数量</label>
        <div class="quantity-stepper">
          <button type="button" data-action="decrease-quantity" aria-label="减少数量" aria-disabled="true">−</button>
          <input id="expense-quantity" name="quantity" type="number" inputmode="numeric" min="1" max="2147483647" step="1" value="1" required>
          <button type="button" data-action="increase-quantity" aria-label="增加数量">＋</button>
        </div>
      </div>
      <div class="expense-total">合计 <output name="expense_total" class="money">—</output></div>
    </div>` : ''}
    <dialog class="dialog preset-dialog" aria-labelledby="preset-title">
      <h2 id="preset-title">预置</h2>
      <div class="preset-grid">${presets.map((value) => button('pick-preset', `¥${value}`, value)).join('')}</div>
      ${button('close-dialog', '关闭')}
    </dialog>`;
}

function updateExpenseAmount(form) {
  const { amount, quantity, expense_total: total } = form.elements;
  form.querySelector('[data-action="toggle-expense-sign"]').setAttribute('aria-pressed', String(amount.value.trim().startsWith('-')));
  if (!total) return;
  form.querySelector('[data-action="decrease-quantity"]').setAttribute('aria-disabled', String(!(quantity.valueAsNumber > 1)));
  try {
    total.value = formatMoney(expenseTotal(amount.value, quantity.value));
  } catch {
    total.value = '—';
  }
}

const nicknameOrder = new Intl.Collator('zh-Hans-u-co-pinyin');

function compareMembers(a, b) {
  return Number(Boolean(a.archived_at)) - Number(Boolean(b.archived_at))
    || Number(b.starred) - Number(a.starred)
    || nicknameOrder.compare(a.nickname, b.nickname);
}

async function expenseMembers() {
  const rows = await all(() => client.from('members').select('id, nickname, uid, starred, archived_at').order('id'));
  return rows.sort(compareMembers);
}

async function editExpense(id, sessionId) {
  const [entry, members, session] = await Promise.all([
    result(client.from('expenses').select('member_id, amount_jiao').eq('id', id).eq('session_id', sessionId).single()),
    expenseMembers(),
    result(client.from('sessions').select('type').eq('id', sessionId).single())
  ]);
  const choices = members.filter((member) => !member.archived_at || member.id === entry.member_id);
  return heading('编辑消费') + form('edit-expense', '消费明细',
    expenseFields(choices, entry.member_id, session.type, entry.amount_jiao), '保存修改',
    button('session', '取消', sessionId));
}

function sessionTotalPanel(session) {
  const manual = session.manual_total_jiao;
  const displayedTotal = manual ?? session.total_jiao;
  const amount = displayedTotal < 0 ? '' : (displayedTotal / 10).toFixed(1);
  return `<div class="hero" id="session-total-panel" data-detail-total="${escape(session.total_jiao)}">
    <span>设置金额</span>
    <div class="session-total-display">
      <strong>${formatMoney(displayedTotal)}</strong>
      <button type="button" data-action="open-session-total" aria-haspopup="dialog">设置</button>
    </div>
    <div class="session-calculated-total"><span>场次总金额<small>按消费明细计算</small></span>
      <b class="money">${formatMoney(session.total_jiao)}</b></div>
    <dialog class="dialog session-total-dialog" aria-labelledby="session-total-title">
      <form data-form="session-total" autocomplete="off">
        <h2 id="session-total-title">设置金额</h2>
        ${field('金额（元）', 'manual_amount', `inputmode="decimal" maxlength="15" value="${amount}" aria-describedby="session-total-error"`)}
        <p id="session-total-error" class="dialog-error" data-dialog-error role="alert"></p>
        <div class="actions"><button type="submit" class="primary">保存</button>
          ${button('close-dialog', '取消')}
          ${manual == null ? '' : button('reset-session-total', '恢复自动合计')}</div>
      </form>
    </dialog>
  </div>`;
}

function memberRefreshDialog() {
  return `<dialog class="dialog" id="member-refresh-dialog" aria-labelledby="member-refresh-title">
    <form data-form="refresh-member-total" autocomplete="off">
      <h2 id="member-refresh-title">刷新至</h2>
      <p class="meta" data-refresh-current></p>
      <input type="hidden" name="member_id">
      <div class="refresh-target">
        ${field('目标金额（元）', 'amount', 'inputmode="decimal" maxlength="15" aria-describedby="member-refresh-error"')}
        <button type="button" data-action="toggle-expense-sign" aria-pressed="false">负数</button>
      </div>
      <p id="member-refresh-error" class="dialog-error" data-dialog-error role="alert"></p>
      <div class="actions"><button type="submit" class="primary">确认</button>${button('close-dialog', '取消')}</div>
    </form>
  </dialog>`;
}

async function sessionDetail(id, selectedMember = '') {
  const [session, expenses, members] = await Promise.all([
    result(client.from('session_totals').select('*').eq('id', id).maybeSingle()),
    all(() => client.from('expenses').select('id, member_id, amount_jiao, created_at')
      .eq('session_id', id).order('created_at').order('id')),
    expenseMembers()
  ]);
  if (!session) throw new SessionNotFoundError('该场次已不存在或无法访问。');
  const byId = new Map(members.map((member) => [member.id, member]));
  const active = members.filter((member) => !member.archived_at);
  const groups = groupExpenses(expenses);
  const detail = [...groups].map(([memberId, group]) => {
    const member = byId.get(memberId);
    return `<div class="member-spend"><details id="expense-details-${memberId}"><summary><span class="row-subject"><b>${escape(member.nickname)}</b><span class="meta">${escape(member.uid)}</span></span>
      <strong class="money">${formatMoney(group.jiao)}</strong></summary>
      <ul class="expense-list">${group.entries.map((entry) => `<li>
        <span>${formatTimestamp(entry.created_at)} <strong class="money">${formatMoney(entry.amount_jiao)}</strong></span>
        <div class="actions">${button('edit-expense', '编辑消费', entry.id)}${button('delete-expense', '删除消费', entry.id)}</div>
      </li>`).join('')}</ul></details>
      ${member.archived_at ? '<span class="tag member-refresh">已归档</span>' :
        `<button type="button" class="member-refresh" data-action="open-member-refresh" data-id="${memberId}"
        data-member="${escape(member.nickname)}" data-total="${group.jiao}" aria-haspopup="dialog">刷新至</button>`}</div>`;
  }).join('');
  const entry = active.length ? form('expense', '录入消费', expenseFields(active, selectedMember, session.type), '保存')
    : `<div class="panel"><p>添加账号后即可录入消费。</p>${button('new-member', '新增账号')}</div>`;
  return `<div class="backline">${button('sessions', '返回场次')}</div>`
    + heading(session.name, `<div class="actions">${button('edit-session', '编辑场次', id)}${expenses.length
      ? '' : button('delete-session', '删除场次', id)}</div>`, `${formatDate(session.session_date)} · ${session.type}`)
    + `<div class="overview session-overview">${sessionTotalPanel(session)}${entry}</div>`
    + `<section class="panel session-activity"><h2>账号消费</h2>${detail || '<p class="meta">暂无消费记录。</p>'}</section>`
    + (groups.size ? memberRefreshDialog() : '');
}

function table(label, rows) {
  if (!rows.length) return '<p class="meta">暂无消费记录。</p>';
  return `<table><thead><tr><th scope="col">${label}</th><th scope="col">金额</th></tr></thead><tbody>
    ${rows.map(([key, jiao]) => `<tr><td>${escape(key)}</td><td class="money">${formatMoney(jiao)}</td></tr>`).join('')}
    </tbody></table>`;
}

function memberGroups() {
  return all(() => client.from('member_groups').select('id, name')
    .order('created_at', { nullsFirst: true }).order('name').order('id'));
}

function memberCollection(accounts) {
  return `<div class="collection">${accounts.map((member) =>
      `<button type="button" class="row" data-action="member" data-id="${member.id}" data-uid="${escape(member.uid)}">
        <span class="row-subject"><b>${member.starred ? '<span class="star" role="img" aria-label="已标星">★ </span>' : ''}${escape(member.nickname)}</b>
          <span class="meta">UID ${escape(member.uid ?? '未设置')} · 等级 ${member.level ?? '未设置'}</span></span>
        ${member.archived_at ? '<span class="tag">已归档</span>' : ''}</button>`).join('')}</div>`;
}

async function members() {
  const [rows, groups] = await Promise.all([all(() => client.from('members').select('*').order('id')), memberGroups()]);
  const accountsByGroup = new Map(groups.map((group) => [group.id, []]));
  const ungrouped = [];
  for (const member of rows.sort(compareMembers)) {
    (accountsByGroup.get(member.group_id) ?? ungrouped).push(member);
  }
  const sections = groups.map((group) => [group.name, accountsByGroup.get(group.id), group.id]);
  return heading('账号', `<div class="actions">${button('new-member-group', '新增账号组')}${button('new-member', '新增账号', '', true)}</div>`)
    + `<label class="member-search">按 UID 搜索
      <input type="search" name="member_uid_query" aria-controls="member-results" autocomplete="off"
        spellcheck="false" maxlength="80" value="${escape(memberUidQuery)}">
      </label><div id="member-results">`
    + sections.map(([name, accounts, id]) => `<details class="account-group"><summary><h2>${escape(name)}</h2></summary>
      ${accounts.length ? memberCollection(accounts)
        : '<p class="meta">本组暂无账号。</p>'}
      <div class="account-group-actions">${button('dissolve-member-group', '解散账号组', id)}</div></details>`).join('')
    + (ungrouped.length ? memberCollection(ungrouped) : '')
    + (!sections.length && !rows.length ? empty('暂无账号。添加账号后即可为其录入消费。') : '')
    + `<p class="empty" role="status" data-no-members hidden>没有找到匹配的 UID。</p></div>`;
}

function filterMembers() {
  const sections = app.querySelectorAll('#member-results > :is(.account-group, .collection)');
  if (!sections.length) return;
  const query = memberUidQuery.trim().toLowerCase();
  let hasMatch = false;
  for (const section of sections) {
    let groupMatches = false;
    for (const row of section.querySelectorAll('[data-uid]')) {
      const matches = row.dataset.uid.toLowerCase().includes(query);
      row.hidden = !matches;
      groupMatches ||= matches;
    }
    section.hidden = Boolean(query) && !groupMatches;
    if (query && groupMatches && section.matches('details')) section.open = true;
    hasMatch ||= groupMatches;
  }
  app.querySelector('[data-no-members]').hidden = !query || hasMatch;
}

function memberForm(groups, member = {}) {
  const options = groups.map((group) => `<option value="${group.id}"${group.id === member.group_id ? ' selected' : ''}>${escape(group.name)}</option>`).join('');
  return form('member', member.id ? '编辑资料' : '账号资料',
    `<div class="grid"><label>UID${member.uid ? '' : '（可选）'}<input name="uid" maxlength="80" spellcheck="false"
      value="${escape(member.uid)}" ${member.uid ? 'required' : ''}></label>
    ${field('昵称', 'nickname', `maxlength="80" value="${escape(member.nickname)}"`)}
    <label>等级<input type="number" name="level" min="0" max="2147483647" step="1"
      value="${escape(member.level)}" placeholder="未设置"></label>
    <label>账号组<select name="group_id"><option value="">未分组</option>${options}</select></label></div>
    <label class="check"><input type="checkbox" name="starred" ${member.starred ? 'checked' : ''}>标星</label>`,
    member.id ? '保存资料' : '新增账号',
    member.id && !member.archived_at ? button('archive', '归档账号', member.id)
      : member.id ? '' : button('members', '取消'));
}

async function memberDetail(id) {
  const [member, days, history, groups] = await Promise.all([
    result(client.from('members').select('*').eq('id', id).single()),
    all(() => client.from('member_daily_totals').select('session_date, total_jiao')
      .eq('member_id', id).order('session_date', { ascending: false })),
    all(() => client.from('member_identity_changes').select('*').eq('member_id', id)
      .order('changed_at', { ascending: false }).order('id')),
    memberGroups()
  ]);
  const { total, months } = summarizeDays(days);
  const changes = history.map((change) => {
    const fields = [
      ['UID', change.old_uid, change.new_uid],
      ['昵称', change.old_nickname, change.new_nickname],
      ['等级', change.old_level, change.new_level]
    ];
    const lines = fields.filter(([, before, after]) => before !== after).map(([label, before, after]) =>
      `${label} ${escape(before ?? '未设置')} → ${escape(after ?? '未设置')}`);
    return `<li>${lines.join('<br>')}
      <span class="meta">${formatTimestamp(change.changed_at)} · ${change.changed_by ? '管理员' : '系统'}</span></li>`;
  }).join('');
  return `<div class="backline">${button('members', '返回账号')}</div>`
    + heading(member.nickname, '', `创建于 ${formatTimestamp(member.created_at)}${member.archived_at ? ' · 已归档' : ''}`)
    + `<div class="overview">${totalPanel('累计消费', total)}${memberForm(groups, member)}</div>`
    + `<div class="grid statistics"><section class="panel"><h2>按月统计</h2>${table('月份', [...months])}</section>
      <section class="panel"><h2>按日统计</h2>${table('日期', days.map((day) => [formatDate(day.session_date), day.total_jiao]))}</section></div>
      <section class="panel"><h2>资料变更记录</h2>
      ${changes ? `<ol class="history">${changes}</ol>` : '<p class="meta">暂无变更记录。</p>'}</section>`;
}

async function render(next, selectedMember = '') {
  let content;
  switch (next.page) {
    case 'sessions': content = await sessions(); break;
    case 'session': content = await sessionDetail(next.id, selectedMember); break;
    case 'new-session': content = sessionForm(); break;
    case 'edit-session': content = sessionForm(await result(client.from('sessions').select('*').eq('id', next.id).single())); break;
    case 'edit-expense': content = await editExpense(next.id, next.sessionId); break;
    case 'members': content = await members(); break;
    case 'member': content = await memberDetail(next.id); break;
    case 'new-member': content = heading('新增账号') + memberForm(await memberGroups()); break;
    case 'new-member-group': content = heading('新增账号组') + form('member-group', '',
      field('组名', 'name', 'maxlength="80"'), '新增账号组', button('members', '取消')); break;
  }
  view = next;
  app.innerHTML = content;
  if (view.page === 'members') filterMembers();
  updateNav();
  const url = new URL(location.href);
  if (next.page === 'session') url.searchParams.set('session', next.id);
  else if (url.searchParams.has('session')) url.searchParams.delete('session');
  if (url.href !== location.href) history.replaceState(history.state, '', url);
}

async function renderInitialPage() {
  const id = new URL(location.href).searchParams.get('session');
  if (id && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) {
    try {
      await render({ page: 'session', id });
      return;
    } catch (error) {
      if (!(error instanceof SessionNotFoundError)) throw error;
      await render({ page: 'sessions' });
      notice.textContent = error.message;
      return;
    }
  }
  await render({ page: 'sessions' });
}

async function checkAdmin() {
  const allowed = await result(client.rpc('is_ledger_admin'));
  if (!allowed) {
    await client.auth.signOut({ scope: 'local' });
    throw new Error('请使用正式账号登录消费系统。');
  }
  signedIn = true;
}

async function run(control, task) {
  if (busy) return;
  busy = true;
  const dialogError = control?.closest('dialog')?.querySelector('[data-dialog-error]');
  if (dialogError) dialogError.textContent = '';
  if (control) {
    control.disabled = true;
    control.setAttribute('aria-busy', 'true');
  }
  notice.textContent = '';
  try {
    await task();
  } catch (error) {
    const text = error.message || '操作失败，请重试。';
    if (dialogError) dialogError.textContent = text;
    else notice.textContent = text;
  } finally {
    busy = false;
    if (control) {
      control.disabled = false;
      control.removeAttribute('aria-busy');
    }
  }
}

async function afterSave(next, selectedMember = '') {
  try {
    await render(next, selectedMember);
  } catch {
    notice.textContent = '操作已保存，但页面未更新。请刷新页面查看结果。';
  }
}

async function saveSessionTotal(amount) {
  const panel = app.querySelector('#session-total-panel');
  const saved = await result(client.from('sessions').update({ manual_total_jiao: amount })
    .eq('id', view.id).select('manual_total_jiao').single());
  panel.querySelector('dialog').close();
  panel.outerHTML = sessionTotalPanel({ ...saved, total_jiao: panel.dataset.detailTotal });
  app.querySelector('[data-action="open-session-total"]').focus();
}

async function insertExpense(row, source = 'expense') {
  const signature = JSON.stringify(row);
  if (pendingExpense?.signature !== signature || pendingExpense.source !== source) {
    pendingExpense = { signature, source, id: crypto.randomUUID() };
  }
  const id = pendingExpense.id;
  // An interrupted request can have committed before its response arrived.
  const response = await client.from('expenses').insert({ ...row, id });
  if (response.error?.code === '23505') {
    await result(client.from('expenses').select('id').eq('id', id).eq('session_id', row.session_id)
      .eq('member_id', row.member_id).eq('amount_jiao', row.amount_jiao).single());
  } else {
    await result(response);
  }
  pendingExpense = null;
}

app.addEventListener('input', (event) => {
  const target = event.target;
  if (target.name === 'member_uid_query') {
    memberUidQuery = target.value;
    filterMembers();
  } else if (target.name === 'amount' || target.name === 'quantity') {
    updateExpenseAmount(target.form);
  }
});

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('button[data-action]');
  if (!trigger || !signedIn) return;
  const { action, id } = trigger.dataset;
  if (action === 'increase-quantity' || action === 'decrease-quantity') {
    const quantity = trigger.form.elements.quantity;
    if (action === 'increase-quantity') quantity.stepUp();
    else if (quantity.valueAsNumber > 1) quantity.stepDown();
    updateExpenseAmount(trigger.form);
    return;
  }
  if (action === 'toggle-expense-sign') {
    const amount = trigger.form.elements.amount;
    const value = amount.value.trim();
    amount.value = value.startsWith('-') ? value.slice(1) : `-${value}`;
    updateExpenseAmount(trigger.form);
    amount.focus();
    return;
  }
  if (action === 'open-presets') {
    trigger.form.querySelector('.preset-dialog').showModal();
    return;
  }
  if (action === 'open-session-total') {
    const dialog = trigger.closest('#session-total-panel').querySelector('dialog');
    dialog.querySelector('form').reset();
    dialog.querySelector('[data-dialog-error]').textContent = '';
    dialog.showModal();
    return;
  }
  if (action === 'open-member-refresh') {
    const dialog = app.querySelector('#member-refresh-dialog');
    const form = dialog.querySelector('form');
    form.reset();
    form.elements.member_id.value = id;
    form.querySelector('[data-refresh-current]').textContent = `${trigger.dataset.member} · 当前小计 ${formatMoney(trigger.dataset.total)}`;
    form.querySelector('[data-dialog-error]').textContent = '';
    updateExpenseAmount(form);
    dialog.showModal();
    return;
  }
  if (action === 'close-dialog') {
    trigger.closest('dialog').close();
    return;
  }
  if (action === 'pick-preset') {
    trigger.closest('dialog').close();
    const amount = trigger.form.elements.amount;
    amount.value = amount.value.trim().startsWith('-') ? `-${id}` : id;
    updateExpenseAmount(trigger.form);
    amount.focus();
    return;
  }
  run(trigger, async () => {
    if (action === 'reset-session-total') {
      await saveSessionTotal(null);
      return;
    }
    if (action === 'logout') {
      await result(client.auth.signOut({ scope: 'local' }));
      signedIn = false;
      pendingExpense = null;
      memberUidQuery = '';
      login();
      return;
    }
    if (action === 'archive') {
      if (!confirm('归档后，该账号将从新增消费的选择列表移除。确认归档？')) return;
      await result(client.from('members').update({ archived_at: new Date().toISOString() })
        .eq('id', id).select('id').single());
      await afterSave(view);
      return;
    }
    if (action === 'dissolve-member-group') {
      if (!confirm('解散这个账号组？组内账号会移至「未分组」。')) return;
      const response = await client.from('member_groups').delete().eq('id', id).select('id').single();
      if (response.error?.code === '42501' || response.error?.code === '23503') {
        throw new Error('请先运行解散账号组升级脚本。');
      }
      await result(response);
      await afterSave(view);
      return;
    }
    if (action === 'delete-session') {
      if (!confirm('确认删除这个场次？')) return;
      const response = await client.from('sessions').delete().eq('id', id).select('id').single();
      if (response.error?.code === '23503') throw new Error('场次还有消费记录，请先处理这些记录。');
      await result(response);
      await afterSave({ page: 'sessions' });
      return;
    }
    if (action === 'delete-expense') {
      if (!confirm('删除这笔消费？合计会重新计算。')) return;
      await result(client.from('expenses').delete().eq('id', id).eq('session_id', view.id).select('id').single());
      await afterSave(view);
      return;
    }
    if (action === 'edit-expense') {
      await render({ page: action, id, sessionId: view.id });
      return;
    }
    await render({ page: action, id });
  });
});

app.addEventListener('submit', (event) => {
  const target = event.target;
  event.preventDefault();
  const data = new FormData(target);
  const trimmed = (field) => String(data.get(field) ?? '').trim();
  run(event.submitter, async () => {
    switch (target.dataset.form) {
      case 'login':
        await result(client.auth.signInWithPassword({
          email: emailForUsername(trimmed('username')),
          password: data.get('password')
        }));
        target.elements.password.value = '';
        await checkAdmin();
        try {
          await renderInitialPage();
        } catch (error) {
          app.innerHTML = empty('无法载入场次，请通过导航重试。');
          updateNav();
          throw error;
        }
        break;
      case 'session': {
        const row = { name: trimmed('name'), session_date: data.get('session_date'), type: trimmed('type') };
        if (!row.name || !row.type) throw new Error('请填写场次名和类型。');
        const editing = view.page === 'edit-session';
        if (!editing && !sessionTypes.includes(row.type)) throw new Error('请选择「团」或「个」。');
        const request = editing ? client.from('sessions').update(row).eq('id', view.id)
          : client.from('sessions').insert(row);
        const saved = await result(request.select('id').single());
        if (!editing) target.reset();
        await afterSave({ page: 'session', id: saved.id });
        break;
      }
      case 'session-total': {
        await saveSessionTotal(parseAmount(trimmed('manual_amount'), { allowZero: true }));
        break;
      }
      case 'refresh-member-total': {
        const member = data.get('member_id');
        const amount = parseAmount(trimmed('amount'), { allowZero: true, allowNegative: true });
        const entries = await all(() => client.from('expenses').select('amount_jiao')
          .eq('session_id', view.id).eq('member_id', member).order('id'));
        const difference = amount - entries.reduce((total, entry) => total + entry.amount_jiao, 0);
        if (difference < -2147483648 || difference > 2147483647) {
          throw new Error('差额超出单笔消费的金额范围。');
        }
        if (difference === 0) {
          if (pendingExpense?.source === 'refresh') pendingExpense = null;
          await render(view);
        } else {
          await insertExpense({ session_id: view.id, member_id: member, amount_jiao: difference }, 'refresh');
          target.closest('dialog').close();
          await afterSave(view);
        }
        const details = document.getElementById(`expense-details-${member}`);
        if (details) details.open = true;
        break;
      }
      case 'member-group': {
        const name = trimmed('name');
        if (!name) throw new Error('请填写组名。');
        await result(client.from('member_groups').insert({ name }));
        target.reset();
        memberUidQuery = '';
        await afterSave({ page: 'members' });
        break;
      }
      case 'member': {
        const levelInput = trimmed('level');
        const level = levelInput === '' ? null : Number(levelInput);
        if (level !== null && (!Number.isInteger(level) || level < 0 || level > 2147483647)) {
          throw new Error('等级必须是 0 到 2147483647 之间的整数。');
        }
        const row = { uid: trimmed('uid') || null, nickname: trimmed('nickname'), starred: data.has('starred'), level,
          group_id: data.get('group_id') || null };
        if (!row.nickname) throw new Error('请填写昵称。');
        if (target.elements.uid.required && row.uid === null) throw new Error('请填写 UID。');
        const request = view.page === 'member'
          ? client.from('members').update(row).eq('id', view.id)
          : client.from('members').insert(row);
        const saved = await result(request.select('id').single());
        if (view.page === 'new-member') target.reset();
        await afterSave({ page: 'member', id: saved.id });
        break;
      }
      case 'expense': {
        const row = {
          session_id: view.id,
          member_id: data.get('member_id'),
          amount_jiao: expenseTotal(trimmed('amount'), trimmed('quantity'))
        };
        await insertExpense(row);
        target.elements.amount.value = '';
        target.elements.quantity.value = '1';
        updateExpenseAmount(target);
        await afterSave(view, row.member_id);
        app.querySelector('input[name="amount"]')?.focus();
        break;
      }
      case 'edit-expense': {
        const { id, sessionId } = view;
        const row = { member_id: data.get('member_id'), amount_jiao: parseAmount(trimmed('amount'), { allowNegative: true }) };
        await result(client.from('expenses').update(row).eq('id', id).eq('session_id', sessionId).select('id').single());
        await afterSave({ page: 'session', id: sessionId });
        break;
      }
    }
  });
});

if (!client) {
  app.innerHTML = heading('消费系统') + empty(projectUrl && publishableKey
    ? '登录组件加载失败。请检查网络后刷新页面。'
    : '网站尚未连接 Supabase。请配置项目地址和可发布密钥。');
} else {
  let started = false;
  await run(null, async () => {
    const { session } = await result(client.auth.getSession());
    if (session && !session.user?.is_anonymous) {
      // The saved session controls startup UI. Database policies authorize each request.
      signedIn = true;
      updateNav();
      await renderInitialPage();
    } else {
      login();
    }
    started = true;
  });
  if (!started) {
    if (signedIn) app.innerHTML = empty('无法载入场次，请通过导航重试。');
    else login();
  }
}
