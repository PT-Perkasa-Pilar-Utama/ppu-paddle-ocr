// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PT Perkasa Pilar Utama
//
// Ports the fast mode of ArbDR's CPU engine (deploy/infer_onnx.py and
// deploy/geometry_np.py at chaoyunwang/ArbDR 42f24115, Apache-2.0, Copyright
// (c) the ArbDR authors; Wang et al., "Cascaded Robust Rectification for
// Arbitrary Document Images", IEEE TMM 2026), after snow-ocr's port
// (src/engines/arbdr.ts).

import type { PixelSize, UnwarpGrid } from "./grid.js";

/** The stages' fixed input, in pixels. */
export const ARBDR_VIEW: PixelSize = { width: 488, height: 712 };

/** Share of the view left around the page by the affine normalization (ArbDR's default). */
const MARGIN = 0.03;
/** Ridge term of the least squares fit, as in ArbDR. */
const EPS = 1e-8;

/** An affine map of -1..1 coordinates: x' = a x + b y + c, y' = d x + e y + f. */
export type Affine = readonly [number, number, number, number, number, number];

/**
 * The stages' input: RGB planes, 0..1, of the photo at view size. Positions
 * past the photo are black, as cv2.remap's constant border.
 */
type Sampler = (column: number, row: number) => { x: number; y: number };

function viewTensor(rgba: Uint8ClampedArray, source: PixelSize, at: Sampler): Float32Array {
  const { width, height } = ARBDR_VIEW;
  const plane = width * height;
  const tensor = new Float32Array(3 * plane);
  const lastX = source.width - 1;
  const lastY = source.height - 1;
  for (let row = 0, out = 0; row < height; row++) {
    for (let column = 0; column < width; column++, out++) {
      const { x, y } = at(column, row);
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const fx = x - x0;
      const fy = y - y0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let corner = 0; corner < 4; corner++) {
        const xi = x0 + (corner & 1);
        const yi = y0 + (corner >> 1);
        if (xi < 0 || yi < 0 || xi > lastX || yi > lastY) continue;
        const weight = (corner & 1 ? fx : 1 - fx) * (corner >> 1 ? fy : 1 - fy);
        const p = (yi * source.width + xi) * 4;
        r += weight * rgba[p];
        g += weight * rgba[p + 1];
        b += weight * rgba[p + 2];
      }
      tensor[out] = r / 255;
      tensor[plane + out] = g / 255;
      tensor[2 * plane + out] = b / 255;
    }
  }
  return tensor;
}

/** The photo resized to the view, as cv2.resize INTER_LINEAR does (half-pixel centres). */
export function resizedView(rgba: Uint8ClampedArray, source: PixelSize): Float32Array {
  const sx = source.width / ARBDR_VIEW.width;
  const sy = source.height / ARBDR_VIEW.height;
  const clamp = (value: number, last: number): number => Math.min(last, Math.max(0, value));
  return viewTensor(rgba, source, (column, row) => ({
    x: clamp((column + 0.5) * sx - 0.5, source.width - 1),
    y: clamp((row + 0.5) * sy - 0.5, source.height - 1),
  }));
}

/** The photo drawn through `grid` at view size, the grid upsampled with aligned corners. */
export function gridView(
  rgba: Uint8ClampedArray,
  source: PixelSize,
  grid: UnwarpGrid
): Float32Array {
  const { columns, rows, x, y } = grid;
  const { width, height } = ARBDR_VIEW;
  return viewTensor(rgba, source, (column, row) => {
    const gu = (column * (columns - 1)) / (width - 1);
    const gv = (row * (rows - 1)) / (height - 1);
    const i = Math.min(columns - 2, Math.floor(gu));
    const j = Math.min(rows - 2, Math.floor(gv));
    const fu = gu - i;
    const fv = gv - j;
    const a = j * columns + i;
    const c = a + columns;
    const lerp = (plane: Float32Array): number =>
      (plane[a] * (1 - fu) + plane[a + 1] * fu) * (1 - fv) +
      (plane[c] * (1 - fu) + plane[c + 1] * fu) * fv;
    return { x: lerp(x) * (source.width - 1), y: lerp(y) * (source.height - 1) };
  });
}

/** Solve the 3 x 3 system m a = b by Gaussian elimination with partial pivoting. */
function solve3(m: readonly (readonly number[])[], b: readonly number[]): number[] {
  const rows = m.map((row, i) => [...row, b[i] ?? 0]);
  for (let c = 0; c < 3; c++) {
    let pivot = c;
    for (let r = c + 1; r < 3; r++) {
      if (Math.abs(rows[r][c]) > Math.abs(rows[pivot][c])) pivot = r;
    }
    [rows[c], rows[pivot]] = [rows[pivot], rows[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const factor = rows[r][c] / rows[c][c];
      for (let k = c; k < 4; k++) rows[r][k] -= factor * rows[c][k];
    }
  }
  return rows.map((row, i) => row[3] / row[i]);
}

/**
 * ArbDR's affine normalization (rec_affine_from_grid_np): the affine map that
 * sends L-Net's page grid onto a straight lattice, scaled to fill the view
 * less the margin, returned inverted: from the view to the photo, in -1..1.
 */
export function affineFromGrid(grid: UnwarpGrid): Affine {
  const { columns, rows } = grid;
  const nodes = columns * rows;
  const gx = (n: number): number => grid.x[n] * 2 - 1;
  const gy = (n: number): number => grid.y[n] * 2 - 1;
  const inFrame = (n: number): boolean => Math.abs(gx(n)) <= 1 && Math.abs(gy(n)) <= 1;
  let inside = 0;
  for (let n = 0; n < nodes; n++) if (inFrame(n)) inside++;

  // Least squares over the nodes inside the frame, or all when fewer than 3 are.
  const xtx = [
    [EPS, 0, 0],
    [0, EPS, 0],
    [0, 0, EPS],
  ];
  const xtyX = [0, 0, 0];
  const xtyY = [0, 0, 0];
  for (let j = 0, n = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++, n++) {
      if (inside >= 3 && !inFrame(n)) continue;
      const row = [gx(n), gy(n), 1];
      const target = [-1 + (2 * i) / (columns - 1), -1 + (2 * j) / (rows - 1)];
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) xtx[r][c] += row[r] * row[c];
        xtyX[r] += row[r] * target[0];
        xtyY[r] += row[r] * target[1];
      }
    }
  }
  const ax = solve3(xtx, xtyX);
  const ay = solve3(xtx, xtyY);

  // Fit the projected nodes into -1..1 less the margin.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let n = 0; n < nodes; n++) {
    const px = ax[0] * gx(n) + ax[1] * gy(n) + ax[2];
    const py = ay[0] * gx(n) + ay[1] * gy(n) + ay[2];
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
    minY = Math.min(minY, py);
    maxY = Math.max(maxY, py);
  }
  const scaleX = 2 / (maxX - minX + EPS);
  const scaleY = 2 / (maxY - minY + EPS);
  const a = scaleX * (1 - 2 * MARGIN) * ax[0];
  const b = scaleX * (1 - 2 * MARGIN) * ax[1];
  const c = scaleX * (1 - 2 * MARGIN) * ax[2] - scaleX * minX - 1;
  const d = scaleY * (1 - 2 * MARGIN) * ay[0];
  const e = scaleY * (1 - 2 * MARGIN) * ay[1];
  const f = scaleY * (1 - 2 * MARGIN) * ay[2] - scaleY * minY - 1;
  const det = a * e - b * d;
  return [e / det, -b / det, (b * f - c * e) / det, -d / det, a / det, (c * d - a * f) / det];
}

/** A grid of the view mapped through `affine` to the photo. Two nodes per side are exact for an affine map. */
export function affineGrid(affine: Affine, columns = 2, rows = 2): UnwarpGrid {
  const x = new Float32Array(columns * rows);
  const y = new Float32Array(columns * rows);
  for (let j = 0, n = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++, n++) {
      const u = -1 + (2 * i) / (columns - 1);
      const v = -1 + (2 * j) / (rows - 1);
      x[n] = (affine[0] * u + affine[1] * v + affine[2] + 1) / 2;
      y[n] = (affine[3] * u + affine[4] * v + affine[5] + 1) / 2;
    }
  }
  return { columns, rows, x, y };
}

/** A grid of the view, such as C-Net's, mapped to the photo (convert_grid_to_original_affine_np). */
export function gridToPhoto(grid: UnwarpGrid, affine: Affine): UnwarpGrid {
  const x = new Float32Array(grid.x.length);
  const y = new Float32Array(grid.y.length);
  for (let n = 0; n < grid.x.length; n++) {
    const u = grid.x[n] * 2 - 1;
    const v = grid.y[n] * 2 - 1;
    x[n] = (affine[0] * u + affine[1] * v + affine[2] + 1) / 2;
    y[n] = (affine[3] * u + affine[4] * v + affine[5] + 1) / 2;
  }
  return { columns: grid.columns, rows: grid.rows, x, y };
}

/** An index reflected into 0..size-1, as grid_sample's reflection padding with aligned corners. */
function reflect(index: number, size: number): number {
  if (size <= 1) return 0;
  const period = 2 * (size - 1);
  const m = ((index % period) + period) % period;
  return m >= size ? period - m : m;
}

/**
 * `local` applied after `cumulative` (compose_grids_np): each local node
 * samples the cumulative grid, reflected at its edges. UVDoc's composeGrids
 * extends the border cell instead; ArbDR was built with reflection.
 */
export function composeReflected(cumulative: UnwarpGrid, local: UnwarpGrid): UnwarpGrid {
  const { columns, rows } = cumulative;
  const nodes = local.x.length;
  const x = new Float32Array(nodes);
  const y = new Float32Array(nodes);
  for (let n = 0; n < nodes; n++) {
    const px = local.x[n] * (columns - 1);
    const py = local.y[n] * (rows - 1);
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const wx = px - x0;
    const wy = py - y0;
    const left = reflect(x0, columns);
    const right = reflect(x0 + 1, columns);
    const top = reflect(y0, rows) * columns;
    const bottom = reflect(y0 + 1, rows) * columns;
    const blend = (plane: Float32Array): number =>
      plane[top + left] * (1 - wx) * (1 - wy) +
      plane[top + right] * wx * (1 - wy) +
      plane[bottom + left] * (1 - wx) * wy +
      plane[bottom + right] * wx * wy;
    x[n] = blend(cumulative.x);
    y[n] = blend(cumulative.y);
  }
  return { columns: local.columns, rows: local.rows, x, y };
}

/** True when every node of the grid is a finite number. */
export function isFiniteGrid(grid: UnwarpGrid): boolean {
  return grid.x.every(Number.isFinite) && grid.y.every(Number.isFinite);
}
