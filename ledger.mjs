const maxJiao = 2147483647;
const minJiao = -2147483648;

export function parseAmount(input, { allowZero = false, allowNegative = false } = {}) {
  const match = /^(-?)(\d{1,9})(?:\.(\d)0?)?$/.exec(input.trim());
  if (!match) throw new Error('金额须精确到毛，例如 12.5 元。');
  const [, sign, whole, decimal] = match;
  if (sign && !allowNegative) throw new Error('金额不能为负数。');
  const magnitude = Number(whole) * 10 + Number(decimal ?? 0);
  const jiao = sign && magnitude ? -magnitude : magnitude;
  if (!allowZero && jiao === 0) throw new Error('金额须为非零值。');
  if (jiao < minJiao || jiao > maxJiao) throw new Error('金额超出可保存的范围。');
  return jiao;
}

export function expenseTotal(amount, quantity) {
  const count = Number(quantity);
  if (!/^\d+$/.test(quantity) || !Number.isSafeInteger(count) || count < 1) {
    throw new Error('数量须为大于 0 的整数。');
  }
  const unitAmount = parseAmount(amount, { allowNegative: true });
  const limit = unitAmount < 0 ? -minJiao : maxJiao;
  if (count > Math.floor(limit / Math.abs(unitAmount))) throw new Error('合计金额超出可保存的范围，请减小单价的绝对值或数量。');
  return unitAmount * count;
}

export function groupExpenses(expenses) {
  const groups = new Map();
  for (const expense of expenses) {
    if (!groups.has(expense.member_id)) groups.set(expense.member_id, { jiao: 0, entries: [] });
    const group = groups.get(expense.member_id);
    group.jiao += expense.amount_jiao;
    group.entries.push(expense);
  }
  return groups;
}

export function summarizeDays(days) {
  const months = new Map();
  let total = 0;
  for (const day of days) {
    const month = day.session_date.slice(0, 7);
    const jiao = Number(day.total_jiao);
    months.set(month, (months.get(month) ?? 0) + jiao);
    total += jiao;
  }
  return { total, months };
}
