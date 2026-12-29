// Every program and library the installer ships must find what it needs on ANY Windows 10/11: either in
// the installer itself or in Windows. The build machine has the Visual C++ library installed, many
// agency computers do not: without this check a missing library is only seen at the agency
// (28/12/2026). Usage: node check-native-deps.mjs <stage folder>
import { readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

const stage = process.argv[2];
if (!stage) throw new Error("Usage: node check-native-deps.mjs <stage folder>");

// Part of every Windows 10/11 and Windows Server (desktop and core).
const WINDOWS = new Set(
  `advapi32 bcrypt bcryptprimitives cfgmgr32 combase comctl32 comdlg32 crypt32 cryptbase dbghelp dnsapi dwmapi dwrite d2d1 d3d11
   dxgi gdi32 gdiplus imm32 iphlpapi kernel32 kernelbase mpr mscoree msimg32 msvcrt mswsock ncrypt netapi32 normaliz ntdll ole32
   oleaut32 oleacc pdh powrprof propsys psapi rpcrt4 secur32 setupapi shcore shell32 shlwapi synchronization ucrtbase urlmon user32
   userenv uxtheme version wer winhttp wininet winmm winspool.drv wintrust wldap32 ws2_32 wsock32 wtsapi32`
    .split(/\s+/)
    .filter(Boolean),
);
// Optional PostgreSQL languages: they need Perl, Python or Tcl, which the agency's server never uses.
const OPTIONAL = /^(plperl|plpython3?|pltcl|bool_plperlu?|hstore_plperlu?|hstore_plpython3u?|jsonb_plperlu?|jsonb_plpython3u?|ltree_plpython3u?)\.dll$/i;

/** Names of the libraries a Windows program loads at start (import table) or later (delay-load table). */
function imports(file) {
  const b = readFileSync(file);
  if (b.length < 0x40 || b.toString("latin1", 0, 2) !== "MZ") return [];
  const pe = b.readUInt32LE(0x3c);
  if (b.toString("latin1", pe, pe + 4) !== "PE\0\0") return [];
  const count = b.readUInt16LE(pe + 6);
  const optional = pe + 24;
  const directories = optional + (b.readUInt16LE(optional) === 0x20b ? 112 : 96);
  const table = optional + b.readUInt16LE(pe + 20);
  const sections = Array.from({ length: count }, (_, i) => {
    const s = table + i * 40;
    return { size: Math.max(b.readUInt32LE(s + 8), b.readUInt32LE(s + 16)), va: b.readUInt32LE(s + 12), raw: b.readUInt32LE(s + 20) };
  });
  const offset = (rva) => {
    const s = sections.find((x) => rva >= x.va && rva < x.va + x.size);
    return s ? s.raw + rva - s.va : -1;
  };
  const names = [];
  // [directory number, size of one entry, where the library's name is in it]
  for (const [directory, entry, nameAt] of [[1, 20, 12], [13, 32, 4]]) {
    const rva = b.readUInt32LE(directories + directory * 8);
    if (!rva) continue;
    for (let at = offset(rva); at >= 0 && at + entry <= b.length; at += entry) {
      const name = b.readUInt32LE(at + nameAt);
      if (!name) break;
      const from = offset(name);
      if (from < 0) break;
      names.push(b.toString("latin1", from, b.indexOf(0, from)));
    }
  }
  return names;
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(exe|dll|node)$/i.test(e.name)) out.push(p);
  }
  return out;
}

const inFolder = (dir) => {
  try {
    return new Set(readdirSync(dir).map((n) => n.toLowerCase()));
  } catch {
    return new Set();
  }
};

let checked = 0;
const missing = [];
for (const file of walk(stage)) {
  const rel = relative(stage, file).replace(/\\/g, "/");
  if (OPTIONAL.test(basename(file))) continue;
  // Prebuilt modules for other systems are never loaded here.
  if (/prebuilds\//.test(rel) && !/prebuilds\/win32-x64\//.test(rel)) continue;
  checked++;
  // Windows looks next to the library, then next to the program that loads it (pgsql/lib is loaded by pgsql/bin).
  const near = new Set([...inFolder(dirname(file)), ...(rel.startsWith("pgsql/") ? inFolder(join(stage, "pgsql", "bin")) : [])]);
  for (const name of imports(file)) {
    const n = name.toLowerCase();
    if (near.has(n)) continue;
    if (n.startsWith("api-ms-win-") || n.startsWith("ext-ms-win-")) continue;
    if (WINDOWS.has(n) || WINDOWS.has(n.replace(/\.dll$/, ""))) continue;
    // A native module of Node.js takes these from node.exe itself.
    if (rel.endsWith(".node") && n === "node.exe") continue;
    missing.push(`${rel} needs ${name}`);
  }
}
if (checked < 20) throw new Error(`Only ${checked} programs found in ${stage}: wrong folder?`);
if (missing.length) {
  console.error(`Neither in the installer nor in Windows:\n${missing.join("\n")}`);
  process.exit(1);
}
console.log(`${checked} programs and libraries checked: everything they need is in the installer or in Windows`);
