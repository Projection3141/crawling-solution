// 천유 접속은 프록시 누락/손상 시 직접 연결로 대체하지 않는다.
function requireProxy(proxy, label = "천유") {
  if (!proxy || !String(proxy.server || "").trim()) throw new Error(`${label} 프록시를 선택하세요.`);
  if (String(proxy.bypass || "").trim()) throw new Error(`${label} 수집에는 프록시 우회 목록을 사용할 수 없습니다.`);
  const raw = String(proxy.server).trim();
  let url;
  try { url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`); }
  catch { throw new Error(`${label} 프록시 주소가 올바르지 않습니다.`); }
  if (!["http:", "socks5:"].includes(url.protocol) || !url.hostname || url.username || url.password ||
      (url.pathname && url.pathname !== "/") || url.search || url.hash || raw.length > 2048 || /[\r\n\0]/.test(raw)) {
    throw new Error(`${label} 프록시 주소가 올바르지 않습니다.`);
  }
  const username = String(proxy.username || "").trim();
  const password = String(proxy.password || "");
  if (Boolean(username) !== Boolean(password) || username.length > 512 || password.length > 2048 ||
      /[\r\n\0]/.test(username + password) || (url.protocol === "socks5:" && username)) {
    throw new Error(`${label} 프록시 인증정보가 올바르지 않습니다.`);
  }
  return { server: `${url.protocol}//${url.host}`, ...(username ? { username, password } : {}) };
}

function isCheonyuUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/\.$/, "");
    return host === "cheonyu.com" || host.endsWith(".cheonyu.com");
  } catch { return false; }
}

function requireProxyForUrl(url, proxy, label = "천유") {
  return isCheonyuUrl(url) ? requireProxy(proxy, label) : proxy;
}

module.exports = { requireProxy, requireProxyForUrl, isCheonyuUrl };
