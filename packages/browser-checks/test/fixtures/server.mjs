// A tiny HTTP server for the tests. Port from --port or PORT, host from --host (default localhost), and
// --label <text> is shown at /label. FIXTURE_MODE picks a failure mode:
//   (none)       "/" (heading "root"), "/base/" ("base"), "/errors" (logs a console error), "/favicon-page"
//                (links a favicon that 404s), "/broken" (500), "/die" (the process exits, its children stay)
//   exit         prints a message and exits before listening
//   silent       never listens
//   tree         writes its own pid and a grandchild's pid to FIXTURE_PIDS, then serves
//   tree-silent  the same, but never listens
//   orphan       starts a copy of itself that serves, writes that pid to FIXTURE_PIDS, and exits at once
//   boot500      answers 500 for the first 1500 ms, then serves
//   always500    answers 500 to everything
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

const option = (name) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const port = Number(option("--port") ?? process.env.PORT);
const host = option("--host") ?? "localhost";
const label = option("--label") ?? "";
const mode = process.env.FIXTURE_MODE;
if (process.env.FIXTURE_IGNORE_SIGTERM) process.on("SIGTERM", () => {});

const grandchild = () => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });

if (mode === "exit") {
  console.error("fixture failed: boom on startup");
  process.exit(3);
}
if (mode === "tree-silent") {
  writeFileSync(process.env.FIXTURE_PIDS, JSON.stringify([process.pid, grandchild().pid]));
  console.log("fixture is not listening");
  setInterval(() => {}, 1000);
} else if (mode === "silent") {
  console.log("fixture is not listening");
  setInterval(() => {}, 1000);
} else if (mode === "orphan") {
  const copy = spawn(process.execPath, process.argv.slice(1), { stdio: "ignore", env: { ...process.env, FIXTURE_MODE: "" } });
  writeFileSync(process.env.FIXTURE_PIDS, JSON.stringify([copy.pid]));
  process.exit(0);
} else {
  if (mode === "tree") writeFileSync(process.env.FIXTURE_PIDS, JSON.stringify([process.pid, grandchild().pid]));
  const born = Date.now();
  const page = (heading, script = "", head = "") =>
    `<!doctype html><title>${heading}</title>${head}<h1>${heading}</h1><p id="port">${port}</p><script>${script}</script>`;
  createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    if (mode === "always500" || (mode === "boot500" && Date.now() - born < 1500)) {
      response.statusCode = 500;
      response.end("not yet");
    } else if (request.url === "/") response.end(page("root"));
    else if (request.url === "/base/") response.end(page("base"));
    else if (request.url === "/errors") response.end(page("errors", "console.error('boom in page')"));
    else if (request.url === "/favicon-page") response.end(page("favicon", "", '<link rel="icon" href="/favicon.ico">'));
    else if (request.url === "/label") response.end(page(label));
    else if (request.url === "/broken") {
      response.statusCode = 500;
      response.end(page("broken"));
    } else if (request.url === "/die") {
      response.end(page("dying"));
      setTimeout(() => process.exit(0), 50);
    } else {
      response.statusCode = 404;
      response.end("not found");
    }
  }).listen(port, host, () => console.log(`fixture listening on ${host}:${port}`));
}
