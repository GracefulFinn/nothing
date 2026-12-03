const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'short', timeZone: 'UTC' });
const clock = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'long', day: 'numeric', weekday: 'short',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai'
});

export function formatDate(date) {
  return `${date}（${weekday.format(new Date(`${date}T00:00:00Z`))}）`;
}

export function formatTimestamp(timestamp) {
  return clock.format(new Date(timestamp));
}
