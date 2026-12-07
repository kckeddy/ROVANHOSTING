import http from "node:http";

const PORT = Number(process.env.PORT || 4100);
const APP_TITLE = process.env.APP_TITLE || "Notes App";
const notes = [
  { id: 1, text: "Deployed Notes App on Rovan Hosting", createdAt: new Date().toISOString() },
];

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");

  if (url.pathname === "/api/notes" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ app: APP_TITLE, port: PORT, notes }));
    return;
  }

  if (url.pathname === "/api/notes" && req.method === "POST") {
    const raw = await readBody(req);
    const body = JSON.parse(raw || "{}");
    if (body.text) {
      notes.unshift({ id: Date.now(), text: String(body.text), createdAt: new Date().toISOString() });
    }
    res.writeHead(201, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ notes }));
    return;
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${APP_TITLE}</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 32px 16px; }
    .wrap { max-width: 600px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px; }
    h1 { margin: 0 0 6px; font-size: 24px; }
    p { margin: 0 0 20px; color: #475569; font-size: 14px; }
    form { display: flex; gap: 8px; margin-bottom: 20px; }
    input { flex: 1; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 14px; }
    button { padding: 10px 16px; background: #0f172a; color: #fff; border: none; border-radius: 8px; cursor: pointer; font-weight: 500; }
    ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; }
    li { padding: 12px; border: 1px solid #e2e8f0; border-radius: 8px; font-size: 14px; display: flex; justify-content: space-between; gap: 12px; }
    time { color: #64748b; font-size: 12px; font-family: ui-monospace, monospace; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>${APP_TITLE}</h1>
    <p>Live Node.js process running on internal port ${PORT}</p>
    <form id="note-form">
      <input id="note-input" placeholder="Add a live server note..." required />
      <button type="submit">Add</button>
    </form>
    <ul id="notes"></ul>
  </div>
  <script>
    const list = document.getElementById("notes");
    const form = document.getElementById("note-form");
    const input = document.getElementById("note-input");
    function render(items) {
      list.innerHTML = items.map(n => "<li><span>" + n.text.replace(/</g, "&lt;") + "</span><time>" + new Date(n.createdAt).toLocaleTimeString() + "</time></li>").join("");
    }
    fetch("./api/notes").then(r => r.json()).then(d => render(d.notes));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      const res = await fetch("./api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text })
      });
      const data = await res.json();
      render(data.notes);
    });
  </script>
</body>
</html>`);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[${APP_TITLE}] listening on 127.0.0.1:${PORT}`);
});
