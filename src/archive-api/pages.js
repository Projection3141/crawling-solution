const host = "127.0.0.1";
const pages = {
  docs: { portVariable: "ARCHIVE_API_PORT", defaultPort: 4310, pathname: "/docs" },
  tokens: { portVariable: "ARCHIVE_ADMIN_PORT", defaultPort: 4311, pathname: "/admin/tokens" },
};

function pagePort(page, env = process.env) {
  const { portVariable, defaultPort } = pages[page];
  const value = env[portVariable];
  if (value === undefined) return defaultPort;
  const port = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(portVariable + "는 1~65535 사이의 정수여야 합니다.");
  }
  return port;
}

module.exports = { host, pages, pagePort };
