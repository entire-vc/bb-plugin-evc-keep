// Local visual walkthrough only: RPC responses are explicit fixtures.
// No tokens, native credential store or authenticated Keep session are involved.
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
const dir = resolve(".verify/connection-visual"); mkdirSync(dir, { recursive: true });
await build({ bundle: true, format: "esm", jsx: "automatic", outfile: dir + "/bundle.js", stdin: {
  resolveDir: process.cwd(), loader: "tsx", contents: `
import { createRoot } from "react-dom/client";
import { ConnectionPanel } from "./src/modules/connection/ui";
import "./src/style.css";
let state = {status:"disconnected"}, configured = "", failure = false;
const api = {
 status: async () => state,
 start: async ({origin}) => {configured=origin; return state={status:"pending",origin,user_code:"ABCD-EFGH",verification_uri:origin+"/console/connect?code=ABCD-EFGH"};},
 poll: async () => {if(failure)throw new Error("fixture failure"); return state},
 logout: async () => state={status:"disconnected"}
};
function Fixture(){ return <main className="keep-shell">
<header><div><h1>Keep</h1><p>Metadata and delivery requests</p></div></header>
<nav aria-label="Keep sections"><button aria-current="page">Connection</button></nav>
<ConnectionPanel api={api}/>
<aside style={{marginTop:48,borderTop:"1px solid GrayText",paddingTop:16}} aria-label="Contract fixture controls">
<p>Contract fixture · RPC simulated</p>
<button onClick={()=>state={status:"connected",origin:configured,org_id:"12345678-1234-4234-9234-123456789abc",scope:"org:12345678-1234-4234-9234-123456789abc",expires_at:"2027-02-26T12:00:00Z"}}>Fixture approve</button>
<button onClick={()=>state={status:"denied"}}>Fixture deny</button>
<button onClick={()=>state={status:"expired"}}>Fixture expire</button>
<button onClick={()=>state={...state,status:"slow_down"}}>Fixture slow down</button>
<button onClick={()=>failure=!failure}>Fixture toggle network failure</button>
<button onClick={()=>state={...state,user_code:"A".repeat(64),verification_uri:configured+"/console/connect?code="+"A".repeat(64)}}>Fixture long code</button>
</aside></main> }
createRoot(document.getElementById("root")).render(<Fixture/>);
` } });
const server = createServer((req, res) => {
  if (req.url === "/bundle.js" || req.url === "/bundle.css") {
    res.setHeader("Content-Type", req.url.endsWith("css") ? "text/css" : "application/javascript");
    res.end(readFileSync(dir + req.url)); return;
  }
  if (req.url !== "/") { res.writeHead(404).end(); return; }
  res.setHeader("Content-Type", "text/html");
  res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Keep connection contract fixture</title><link rel="stylesheet" href="/bundle.css"><style>html,body,#root{margin:0;height:100%}body{background:#fff}@media(prefers-color-scheme:dark){body{background:#181818}}</style></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
});
server.listen(0, "127.0.0.1", () => console.log(`Connection visual fixture: http://127.0.0.1:${server.address().port}/`));
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.close(() => process.exit(0)));
