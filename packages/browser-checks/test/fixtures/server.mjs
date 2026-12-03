// A tiny HTTP server for the tests. The port comes from --port or PORT; FIXTURE_MODE picks a failure mode.
//   (none)   serves "/" (heading "root"), "/base/" (heading "base") and "/errors" (logs a console error)
//   exit     prints a message and exits before listening
//   silent   never listens
//   tree     writes its own pid and a grandchild's pid to FIXTURE_PIDS, then serves
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

const flag = process.argv.indexOf("--port");
const port = Number(flag > 0 ? process.argv[flag + 1] : process.env.PORT);
const mode = process.env.FIXTURE_MODE;
if (process.env.FIXTURE_IGNORE_SIGTERM) process.on("SIGTERM", () => {});

if (mode === "exit") {
  console.error("fixture failed: boom on startup");
  process.exit(3);
}
if (mode === "silent") {
  console.log("fixture is not listening");
  setInterval(() => {}, 1000);
} else {
  if (mode === "tree") {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    writeFileSync(process.env.FIXTURE_PIDS, JSON.stringify([process.pid, child.pid]));
  }
  const page = (heading, script = "") =>
    `<!doctype html><title>${heading}</title><h1>${heading}</h1><p id="port">${port}</p><script>${script}</script>`;
  createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    if (request.url === "/") response.end(page("root"));
    else if (request.url === "/base/") response.end(page("base"));
    else if (request.url === "/errors") response.end(page("errors", "console.error('boom in page')"));
    else {
      response.statusCode = 404;
      response.end("not found");
    }
  }).listen(port, "127.0.0.1", () => console.log(`fixture listening on ${port}`));
}
