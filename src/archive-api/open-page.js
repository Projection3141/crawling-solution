const { execFile } = require("node:child_process");
const { host, pages, pagePort } = require("./pages");

function openPage(page) {
  if (!Object.hasOwn(pages, page)) throw new Error("열 페이지로 docs 또는 tokens를 지정하세요.");
  const fileEnv = {};
  require("dotenv").config({ quiet: true, processEnv: fileEnv });
  const port = pagePort(page, { ...fileEnv, ...process.env });
  const url = `http://${host}:${port}${pages[page].pathname}`;
  const command = {
    win32: ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Start-Process -ErrorAction Stop '${url}'`]],
    darwin: ["open", [url]],
  }[process.platform] || ["xdg-open", [url]];
  const env = { ...process.env };
  delete env.ARCHIVE_ADMIN_SECRET;
  execFile(command[0], command[1], { windowsHide: true, env }, (error) => {
    if (error) {
      console.error("기본 브라우저를 열 수 없습니다. 브라우저에서 직접 접속하세요.", url);
      process.exitCode = 1;
      return;
    }
    console.log(url);
  });
}

try {
  openPage(process.argv[2]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
