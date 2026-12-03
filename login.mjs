export function emailForUsername(input) {
  const username = input.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{2,31}$/.test(username)) {
    throw new Error('用户名需为 3–32 位，以英文字母或数字开头，可包含下划线和连字符。');
  }
  return `${username}@accounts.example.com`;
}
