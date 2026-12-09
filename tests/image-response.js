const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAFUlEQVR4AWJiYPj/H4SBDAYwgDMAAAAA///JbB2mAAAABklEQVQDAFYxBAOAyCAJAAAAAElFTkSuQmCC",
  "base64",
);

function imageResponse({ body = png, contentType = "image/png", status = 200 } = {}) {
  return {
    status: () => status,
    headers: () => ({ "content-type": contentType }),
    body: async () => Buffer.from(body),
    dispose: async () => {},
  };
}

module.exports = { imageResponse };
