const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const md = fs.readFileSync("docs/REPORT.md", "utf8");
const esc = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmt = (s) =>
  esc(s)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\*(.+?)\*/g, "<i>$1</i>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");

const out = [
  "<!doctype html><html><head><meta charset='utf-8'><title>PALIMPSEST Report</title>",
  "<style>@page{size:A4;margin:14mm}body{font:9.5pt/1.42 Georgia,serif;color:#222;margin:0}",
  "h1{font-size:18pt;border-bottom:2px solid #1f4942;padding-bottom:4px;color:#1f4942;margin-top:0}",
  "h2{font-size:12.5pt;margin:14px 0 6px;color:#1f4942;border-bottom:1px solid #c6bca8;padding-bottom:2px}",
  "h3{font-size:10.5pt;margin:10px 0 4px;color:#74351c}",
  "code{font:8.3pt Consolas,monospace;background:#f4f0e8;padding:1px 3px;border-radius:2px}",
  "table{border-collapse:collapse;width:100%;margin:7px 0;font-size:8.2pt;page-break-inside:avoid}",
  "th,td{border:1px solid #bdb4a0;padding:4px 6px;text-align:left;vertical-align:top}",
  "th{background:#ebe1ca}ul,ol{margin:4px 0 4px 18px}li{margin:2px 0}p{margin:4px 0}</style></head><body>",
];

let ul = false,
  ol = false,
  tbl = false;
const close = () => {
  if (ul) {
    out.push("</ul>");
    ul = false;
  }
  if (ol) {
    out.push("</ol>");
    ol = false;
  }
  if (tbl) {
    out.push("</table>");
    tbl = false;
  }
};
const closeOnlyTbl = () => {
  if (tbl) {
    out.push("</table>");
    tbl = false;
  }
};

for (const raw of md.split(/\r?\n/)) {
  const t = raw.trim();
  if (!t) {
    close();
    continue;
  }
  if (t.startsWith("# ")) {
    close();
    out.push("<h1>" + fmt(t.slice(2)) + "</h1>");
  } else if (t.startsWith("## ")) {
    close();
    out.push("<h2>" + fmt(t.slice(3)) + "</h2>");
  } else if (t.startsWith("### ")) {
    close();
    out.push("<h3>" + fmt(t.slice(4)) + "</h3>");
  } else if (t.startsWith("|")) {
    const cells = t
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    if (!tbl) {
      close();
      tbl = true;
      out.push(
        "<table><tr>" + cells.map((c) => "<th>" + fmt(c) + "</th>").join("") + "</tr>",
      );
    } else {
      out.push(
        "<tr>" + cells.map((c) => "<td>" + fmt(c) + "</td>").join("") + "</tr>",
      );
    }
  } else if (t.startsWith("- ")) {
    if (!ul) {
      close();
      ul = true;
      out.push("<ul>");
    }
    out.push("<li>" + fmt(t.slice(2)) + "</li>");
  } else if (/^\d+\.\s/.test(t)) {
    close();
    const m = /^(\d+)\.\s(.*)$/.exec(t);
    out.push("<p style='margin:5px 0 2px 14px;text-indent:-14px'><b>" + m[1] + ".</b> " + fmt(m[2]) + "</p>");
  } else {
    close();
    out.push("<p>" + fmt(t) + "</p>");
  }
}
close();
out.push("</body></html>");

const htmlPath = path.resolve("docs/REPORT.html");
const pdfPath = path.resolve("docs/REPORT.pdf");
fs.writeFileSync(htmlPath, out.join("\n"), "utf8");

const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const url = "file:///" + htmlPath.replace(/\\/g, "/").replace(/ /g, "%20");
execFileSync(chrome, [
  "--headless",
  "--disable-gpu",
  "--no-pdf-header-footer",
  `--print-to-pdf=${pdfPath}`,
  url,
]);
fs.unlinkSync(htmlPath);
console.log("Generated", pdfPath, fs.statSync(pdfPath).size, "bytes");
