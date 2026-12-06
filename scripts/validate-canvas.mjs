#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

const canvasPath = process.argv[2];

if (!canvasPath) {
  console.error("Usage: node scripts/validate-canvas.mjs <path-to-canvas>");
  process.exit(2);
}

let canvas;
try {
  canvas = JSON.parse(fs.readFileSync(canvasPath, "utf8"));
} catch (error) {
  console.error(`ERROR: cannot read valid JSON: ${error.message}`);
  process.exit(1);
}

const errors = [];
const warnings = [];
const nodes = Array.isArray(canvas.nodes) ? canvas.nodes : [];
const edges = Array.isArray(canvas.edges) ? canvas.edges : [];
const byId = new Map();

let vaultRoot = path.dirname(path.resolve(canvasPath));
while (
  vaultRoot !== path.dirname(vaultRoot) &&
  !fs.existsSync(path.join(vaultRoot, ".obsidian"))
) {
  vaultRoot = path.dirname(vaultRoot);
}
if (!fs.existsSync(path.join(vaultRoot, ".obsidian"))) {
  warnings.push("cannot locate .obsidian vault root; file nodes were not resolved");
  vaultRoot = null;
}

if (!nodes.length) errors.push("canvas has no nodes");
if (!edges.length) errors.push("canvas has no edges");

const stripForVisibleLength = (raw) => {
  let s = raw.replace(/<svg[\s\S]*?<\/svg>/g, " ");
  s = s.replace(/<[^>]+>/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  return s;
};

for (const node of nodes) {
  if (!node.id) {
    errors.push("node without id");
    continue;
  }
  if (byId.has(node.id)) errors.push(`duplicate node id: ${node.id}`);
  byId.set(node.id, node);

  if (node.type === "group") {
    errors.push(`${node.id}: group nodes are forbidden by AGENTS.md standard`);
  }

  if (node.width !== 860) {
    warnings.push(`${node.id}: width is ${node.width}, expected 860`);
  }

  if (node.type === "text") {
    const text = node.text ?? "";
    if (!text.trim().startsWith("#")) warnings.push(`${node.id}: text should start with a heading`);

    const visibleLen = stripForVisibleLength(text).length;
    if (visibleLen > 750) {
      errors.push(`${node.id}: ${visibleLen} visible chars; maximum is 750`);
    } else if (visibleLen > 450) {
      warnings.push(`${node.id}: ${visibleLen} visible chars; shorten if possible (target <= 450)`);
    }

    // Check ASCII fenced blocks <= 60 chars per line
    let inCode = false;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim().startsWith("```")) {
        inCode = !inCode;
        continue;
      }
      if (inCode && line.length > 60) {
        errors.push(`${node.id}: code block line ${i + 1} is ${line.length} chars (max 60)`);
      }
    }

    // Check inline HTML/SVG blocks (ignoring inline backtick spans)
    const noInlineCode = text.replace(/`[^`]+`/g, "");
    for (const [openTag, closeTag] of [
      ["<svg", "</svg>"],
      ["<div", "</div>"],
      ["<details", "</details>"],
    ]) {
      let idx = 0;
      while ((idx = noInlineCode.indexOf(openTag, idx)) !== -1) {
        const endIdx = noInlineCode.lastIndexOf(closeTag);
        if (endIdx < idx) {
          errors.push(`${node.id}: unclosed ${openTag} tag`);
          break;
        }
        const slice = noInlineCode.slice(idx, endIdx);
        if (slice.includes("\n\n")) {
          errors.push(`${node.id}: blank line inside ${openTag} block breaks Obsidian CommonMark HTML`);
        }
        break;
      }
    }
  }

  if (node.type === "file" && vaultRoot) {
    const filePath = node.file ?? "";
    if (!filePath) {
      errors.push(`${node.id}: file node has no path`);
    } else if (path.isAbsolute(filePath)) {
      errors.push(`${node.id}: file path must be relative to vault root`);
    } else if (!fs.existsSync(path.resolve(vaultRoot, filePath))) {
      errors.push(`${node.id}: file not found from vault root: ${filePath}`);
    }
  }
}

for (const edge of edges) {
  if (!byId.has(edge.fromNode)) errors.push(`edge ${edge.id}: missing fromNode ${edge.fromNode}`);
  if (!byId.has(edge.toNode)) errors.push(`edge ${edge.id}: missing toNode ${edge.toNode}`);
}

for (const required of ["title", "start_plan", "end"]) {
  if (!byId.has(required)) errors.push(`missing required node: ${required}`);
}

if (byId.has("title") && byId.get("title").color !== "6") {
  errors.push("title must use color '6'");
}
if (byId.has("start_plan") && byId.get("start_plan").color !== "5") {
  errors.push("start_plan must use color '5'");
}
if (byId.has("end") && byId.get("end").color !== "5") {
  errors.push("end must use color '5'");
}

const edgeExists = (fromNode, toNode) =>
  edges.some((edge) => edge.fromNode === fromNode && edge.toNode === toNode);

const topics = nodes
  .filter((node) => /^topic_\d+$/.test(node.id))
  .sort((a, b) => Number(a.id.slice(6)) - Number(b.id.slice(6)));

if (topics.length < 2) errors.push("add at least two vertical topics (topic_1, topic_2, ...)");

for (const t of topics) {
  if (t.color !== "6") errors.push(`${t.id}: topic header must use color '6'`);
}

const spine = ["title", "start_plan", ...topics.map((t) => t.id), "end"];
for (const id of spine) {
  const n = byId.get(id);
  if (n && n.x !== 0) errors.push(`${id}: spine node must have x === 0 (got ${n.x})`);
}

for (let i = 1; i < spine.length; i += 1) {
  const prev = byId.get(spine[i - 1]);
  const curr = byId.get(spine[i]);
  if (!prev || !curr) continue;
  if (!edgeExists(prev.id, curr.id)) {
    errors.push(`missing spine edge: ${prev.id} -> ${curr.id}`);
  }
  if (curr.y <= prev.y) {
    errors.push(`${curr.id}: spine nodes must move downward`);
  }
}

for (const topic of topics) {
  const children = nodes
    .filter((node) => node.id.startsWith(`${topic.id}_child_`))
    .sort((a, b) => a.id.localeCompare(b.id));

  if (!children.length) {
    errors.push(`${topic.id}: add at least one child slide`);
    continue;
  }
  if (children.length > 4) {
    errors.push(`${topic.id}: maximum 4 cards allowed in one horizontal row (got ${children.length})`);
  }
  if (!edgeExists(topic.id, children[0].id)) {
    errors.push(`missing child edge: ${topic.id} -> ${children[0].id}`);
  }

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (i === 0) {
      if (child.x !== 0) errors.push(`${child.id}: first child must be at x === 0 (got ${child.x})`);
      if (child.y <= topic.y) errors.push(`${child.id}: first child must be below ${topic.id}`);
    } else {
      const prev = children[i - 1];
      if (child.x <= prev.x) errors.push(`${child.id}: horizontal children must move right`);
      if (Math.abs(child.y - children[0].y) > 40) {
        errors.push(`${child.id}: must align horizontally with ${children[0].id}`);
      }
      if (!edgeExists(prev.id, child.id)) {
        errors.push(`missing child-chain edge: ${prev.id} -> ${child.id}`);
      }
    }
  }
}

// Overlap / spacing check (>= 40px gap between all nodes)
const margin = 40;
for (let i = 0; i < nodes.length; i += 1) {
  const a = nodes[i];
  for (let j = i + 1; j < nodes.length; j += 1) {
    const b = nodes[j];
    const separated =
      a.x + a.width + margin <= b.x ||
      b.x + b.width + margin <= a.x ||
      a.y + a.height + margin <= b.y ||
      b.y + b.height + margin <= a.y;
    if (!separated) {
      errors.push(`overlap or tight gap (<${margin}px) between ${a.id} and ${b.id}`);
    }
  }
}

// Isolated node check
const degree = new Map(nodes.map((node) => [node.id, 0]));
for (const edge of edges) {
  if (degree.has(edge.fromNode)) degree.set(edge.fromNode, degree.get(edge.fromNode) + 1);
  if (degree.has(edge.toNode)) degree.set(edge.toNode, degree.get(edge.toNode) + 1);
}
for (const [id, count] of degree) {
  if (count === 0) errors.push(`isolated node: ${id}`);
}

for (const w of warnings) console.warn(`WARN: ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`ERROR: ${e}`);
  process.exit(1);
}

console.log(`OK: ${path.basename(canvasPath)} — ${nodes.length} nodes, ${edges.length} edges, 0 warnings`);
