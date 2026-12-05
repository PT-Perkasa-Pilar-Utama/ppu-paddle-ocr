// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama
//
// A port of compute_reading_order() and its helpers from PaddleX v3.8.0,
// paddlex/inference/models/layout_analysis/utils.py (Apache-2.0, Copyright
// (c) 2024 PaddlePaddle Authors), which decodes PP-DocLayoutV4's reading order.

/** One square matrix of the model, row after row. */
export type RelationMatrix = { data: Float32Array; size: number };

type Edge = { from: number; to: number; confidence: number };

/** The first cycle that a depth-first search meets, or null for a graph without one. */
function findCycle(count: number, edges: readonly Edge[]): number[] | null {
  const next: number[][] = Array.from({ length: count }, () => []);
  for (const { from, to } of edges) next[from].push(to);
  const visited = Array.from({ length: count }, () => false);
  const onPath = Array.from({ length: count }, () => false);

  const search = (vertex: number, path: number[]): number[] | null => {
    visited[vertex] = true;
    onPath[vertex] = true;
    path.push(vertex);
    for (const neighbour of next[vertex]) {
      if (!visited[neighbour]) {
        const cycle = search(neighbour, path);
        if (cycle) return cycle;
      } else if (onPath[neighbour]) {
        return path.slice(path.indexOf(neighbour));
      }
    }
    path.pop();
    onPath[vertex] = false;
    return null;
  };

  for (let node = 0; node < count; node++) {
    if (visited[node]) continue;
    const cycle = search(node, []);
    if (cycle) return cycle;
  }
  return null;
}

/** Remove the least sure edge of each cycle until none is left. */
function removeCycles(count: number, given: readonly Edge[]): Edge[] {
  let edges = [...given];
  for (let cycle = findCycle(count, edges); cycle; cycle = findCycle(count, edges)) {
    // Along the cycle, so that of two equally weak edges the first one goes.
    let weakest: Edge | null = null;
    for (const [i, from] of cycle.entries()) {
      const to = cycle[(i + 1) % cycle.length];
      const edge = edges.find((candidate) => candidate.from === from && candidate.to === to);
      if (edge && (weakest === null || edge.confidence < weakest.confidence)) weakest = edge;
    }
    if (weakest === null) break;
    edges = edges.filter((edge) => edge !== weakest);
  }
  return edges;
}

/**
 * Kahn's algorithm. Of the nodes with no predecessor left, the one that
 * `scores` most often puts first comes next; a tie goes to the lower index.
 */
function topologicalSort(
  count: number,
  edges: readonly { from: number; to: number }[],
  scores: (a: number, b: number) => number
): number[] {
  const inDegree = Array.from({ length: count }, () => 0);
  const next: number[][] = Array.from({ length: count }, () => []);
  for (const { from, to } of edges) {
    next[from].push(to);
    inDegree[to]++;
  }
  const candidates = [...Array(count).keys()].filter((node) => inDegree[node] === 0);
  const order: number[] = [];
  while (candidates.length > 0) {
    let best = candidates[0];
    if (candidates.length > 1) {
      let bestScore = -1;
      for (const node of candidates) {
        let score = 0;
        for (const other of candidates) if (other !== node) score += scores(node, other);
        if (score > bestScore || (score === bestScore && node < best)) {
          bestScore = score;
          best = node;
        }
      }
    }
    candidates.splice(candidates.indexOf(best), 1);
    order.push(best);
    for (const neighbour of next[best]) {
      inDegree[neighbour]--;
      if (inDegree[neighbour] === 0) candidates.push(neighbour);
    }
  }
  return order;
}

/** The groups of nodes that edges join, ignoring direction, in order of their first node. */
function connectedComponents(count: number, edges: readonly Edge[]): number[][] {
  const parent = [...Array(count).keys()];
  const find = (node: number): number => {
    let root = node;
    while (parent[root] !== root) {
      parent[root] = parent[parent[root]];
      root = parent[root];
    }
    return root;
  };
  for (const { from, to } of edges) {
    const [a, b] = [find(from), find(to)];
    if (a !== b) parent[a] = b;
  }
  const groups = new Map<number, number[]>();
  for (let node = 0; node < count; node++) {
    const root = find(node);
    groups.set(root, [...(groups.get(root) ?? []), node]);
  }
  return [...groups.values()];
}

function sigmoid(logit: number): number {
  // Written for both signs, because masked entries reach +-1e4.
  const e = Math.exp(-Math.abs(logit));
  return logit >= 0 ? 1 / (1 + e) : e / (1 + e);
}

/**
 * The rank of each of `count` elements. `roor(i, j)` above 0 says that i comes
 * before j; `relative(i, j)` scores the same, and decides what the edges leave
 * open.
 */
function orderElements(
  count: number,
  roor: (i: number, j: number) => number,
  relative: (i: number, j: number) => number
): number[] {
  const candidates: Edge[] = [];
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      const confidence = roor(i, j);
      if (i !== j && confidence > 0) candidates.push({ from: i, to: j, confidence });
    }
  }
  const edges = removeCycles(count, candidates);
  const components = connectedComponents(count, edges);

  const scores = (i: number, j: number): number => (i === j ? 0 : sigmoid(relative(i, j)));
  const votes = [...Array(count).keys()].map((j) => {
    let sum = 0;
    for (let i = 0; i < count; i++) sum += scores(i, j);
    return sum;
  });

  const sequences = components.map((component) => {
    if (component.length === 1) return component;
    const nodes = [...component].sort((a, b) => a - b);
    const local = new Map(nodes.map((node, i) => [node, i]));
    const localEdges = edges.flatMap(({ from, to }) => {
      const [a, b] = [local.get(from), local.get(to)];
      return a === undefined || b === undefined ? [] : [{ from: a, to: b }];
    });
    const sorted = topologicalSort(nodes.length, localEdges, (a, b) => scores(nodes[a], nodes[b]));
    return sorted.map((i) => nodes[i]);
  });

  const mean = (component: readonly number[]): number =>
    component.reduce((sum, node) => sum + votes[node], 0) / component.length;
  const byVotes = components
    .map((component, i) => ({ vote: mean(component), i }))
    .sort((a, b) => a.vote - b.vote || a.i - b.i);

  const ranks = Array.from({ length: count }, () => 0);
  let rank = 0;
  for (const { i } of byVotes) for (const node of sequences[i]) ranks[node] = rank++;
  return ranks;
}

/**
 * The reading-order rank of each kept region, from the model query each came
 * from. A query kept under several labels gets one rank.
 */
export function readingOrder(
  queries: readonly number[],
  relative: RelationMatrix,
  roor: RelationMatrix
): number[] {
  if (queries.length <= 1) return queries.map(() => 0);
  const unique = [...new Set(queries)].sort((a, b) => a - b);
  const at = (matrix: RelationMatrix) => (i: number, j: number) =>
    matrix.data[unique[i] * matrix.size + unique[j]];
  const ranks = orderElements(unique.length, at(roor), at(relative));
  return queries.map((query) => ranks[unique.indexOf(query)]);
}
