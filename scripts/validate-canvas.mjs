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

  if (node.type === "text" && node.width !== 860) {
    warnings.push(`${node.id}: text width is ${node.width}, expected 860`);
  }
  if ((node.type === "link" || node.type === "file") && node.width < 860) {
    warnings.push(`${node.id}: ${node.type} width is ${node.width}, expected >= 860`);
  }

  if (node.type === "text") {
    const text = node.text ?? "";
    if (!text.trim().startsWith("#")) warnings.push(`${node.id}: text should start with a heading`);
    if (/(^|[^а-яёa-z0-9_])пар[аыеу]?(?=$|[^а-яёa-z0-9_])/iu.test(text)) {
      errors.push(`${node.id}: forbidden term "Пара" — use "Часть" instead`);
    }
    if (
      text.includes("grid-template-columns:1fr 1fr") &&
      /<strong>\s*1\./.test(text) &&
      /<strong>\s*2\./.test(text)
    ) {
      errors.push(`${node.id}: numbered list must use vertical 1-column stack, not 2-column grid`);
    }

    const visibleLen = stripForVisibleLength(text).length;
    if (visibleLen > 750) {
      errors.push(`${node.id}: ${visibleLen} visible chars; maximum is 750`);
    } else if (visibleLen > 450) {
      warnings.push(`${node.id}: ${visibleLen} visible chars; shorten if possible (target <= 450)`);
    }

    if (/^```text\b/im.test(text)) {
      errors.push(`${node.id}: forbidden \`\`\`text ASCII block — use inline HTML or <svg> instead`);
    }

    const italicCitationRe =
      /\*\([^)]*(?:Google\s+MLCC|Microsoft\s+AI-?900|Stanford|CS\d{3}|MIT\s*6\.S191|\bMIT\b|Elements\s+of\s+AI|DeepLearning\.AI|Hugging\s+Face|Anthropic|OpenAI|Coursera|Andrew\s+Ng|Karpathy|A\.\s*Samuel|Mitchell)[^)]*\)\*/i;
    const plainCourseRe =
      /\([^)]*(?:Google\s+MLCC|Microsoft\s+AI-?900|Stanford\s+CS|CS229|CS265|CS221|CS324|MIT\s*6\.S191|Elements\s+of\s+AI|DeepLearning\.AI)[^)]*\)/i;
    if (italicCitationRe.test(text) || plainCourseRe.test(text)) {
      errors.push(`${node.id}: forbidden external course/guide citation inside slide`);
    }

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
if (byId.has("start_plan")) {
  const sp = byId.get("start_plan");
  if (sp.color !== "5") errors.push("start_plan must use color '5'");
  if ((sp.text ?? "").includes("grid-template-columns:1fr 1fr")) {
    errors.push("start_plan must be a vertical 1-column list, not a 2-column grid");
  }
}
if (byId.has("end") && byId.get("end").color !== "5") {
  errors.push("end must use color '5'");
}

const findEdge = (fromNode, toNode) =>
  edges.find((edge) => edge.fromNode === fromNode && edge.toNode === toNode);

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
  const edge = findEdge(prev.id, curr.id);
  if (!edge) {
    errors.push(`missing spine edge: ${prev.id} -> ${curr.id}`);
  } else if (edge.fromSide !== "bottom" || edge.toSide !== "top") {
    errors.push(
      `spine edge ${prev.id} -> ${curr.id} must be bottom -> top (got ${edge.fromSide} -> ${edge.toSide})`,
    );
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

  const first = children[0];
  const firstEdge = findEdge(topic.id, first.id);
  if (!firstEdge) {
    errors.push(`missing child edge: ${topic.id} -> ${first.id}`);
  } else if (firstEdge.fromSide !== "right" || firstEdge.toSide !== "left") {
    errors.push(
      `child edge ${topic.id} -> ${first.id} must be right -> left (got ${firstEdge.fromSide} -> ${firstEdge.toSide})`,
    );
  }

  if (first.x < topic.x + topic.width + 180) {
    errors.push(
      `${first.id}: first child must sit strictly right of ${topic.id} (x >= ${topic.x + topic.width + 180}, got ${first.x})`,
    );
  }

  const topicMidY = topic.y + topic.height / 2;
  const firstMidY = first.y + first.height / 2;
  if (Math.abs(firstMidY - topicMidY) > 60) {
    errors.push(
      `${first.id}: first child must be vertically centered on ${topic.id} (topic midY=${topicMidY}, child midY=${firstMidY})`,
    );
  }

  for (let i = 1; i < children.length; i += 1) {
    const prev = children[i - 1];
    const child = children[i];
    if (child.x <= prev.x) errors.push(`${child.id}: horizontal children must move right`);
    if (Math.abs(child.y - first.y) > 40) {
      errors.push(`${child.id}: must align horizontally with ${first.id}`);
    }
    const chainEdge = findEdge(prev.id, child.id);
    if (!chainEdge) {
      errors.push(`missing child-chain edge: ${prev.id} -> ${child.id}`);
    } else if (chainEdge.fromSide !== "right" || chainEdge.toSide !== "left") {
      errors.push(`child edge ${prev.id} -> ${child.id} must be right -> left`);
    }
  }
}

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

console.log(
  `OK: ${path.basename(canvasPath)} — ${nodes.length} nodes, ${edges.length} edges, ${warnings.length} warnings`,
);
