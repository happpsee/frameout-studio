export type Stage = {
  angle: number;
  height: number;
  distance: number;
  lens: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
};
export const defaultStage: Stage = {
  angle: 12,
  height: 1.55,
  distance: 5.8,
  lens: 38,
  ax: -0.85,
  az: 0,
  bx: 0.85,
  bz: -0.15,
};
type Vec3 = [number, number, number];
type Panel = { points: Vec3[]; color: string };
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const delta = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (v: Vec3): Vec3 => {
  const n = Math.hypot(...v);
  return [v[0] / n, v[1] / n, v[2] / n];
};
export function stageCamera(stage: Stage, width: number, height: number) {
  const yaw = (stage.angle * Math.PI) / 180;
  const position: Vec3 = [
    Math.sin(yaw) * stage.distance,
    stage.height,
    Math.cos(yaw) * stage.distance,
  ];
  const forward = unit(delta([0, 0.95, 0], position));
  const right = unit([-forward[2], 0, forward[0]]);
  const up: Vec3 = [
    -right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1],
  ];
  const focal = (width * stage.lens) / 36;
  return (world: Vec3) => {
    const rel = delta(world, position);
    const z = dot(rel, forward);
    return {
      x: width / 2 + (dot(rel, right) * focal) / z,
      y: height / 2 - (dot(rel, up) * focal) / z,
      z,
    };
  };
}
function box(
  panels: Panel[],
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  colors: string[],
) {
  const x0 = x - w / 2;
  const x1 = x + w / 2;
  const z0 = z - d / 2;
  const z1 = z + d / 2;
  const top = y + h;
  const vertices: Vec3[] = [
    [x0, y, z0],
    [x1, y, z0],
    [x1, y, z1],
    [x0, y, z1],
    [x0, top, z0],
    [x1, top, z0],
    [x1, top, z1],
    [x0, top, z1],
  ];
  for (const [index, face] of [
    [0, 3, 2, 1],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
    [4, 5, 6, 7],
  ].entries()) {
    panels.push({ points: face.map(i => vertices[i]), color: colors[index] });
  }
}
function mannequin(panels: Panel[], x: number, z: number, colors: string[]) {
  const dark = ['#22292b', '#343c40', '#2a3033', '#414d50', '#38454a', '#526065'];
  const skin = ['#725a51', '#ae8570', '#a07b68', '#ddaf8e', '#b48c77', '#edc29f'];
  for (const offset of [-0.13, 0.13]) {
    box(panels, x + offset, 0, z, 0.17, 0.76, 0.23, dark);
    box(panels, x + offset, 0, z + 0.035, 0.19, 0.11, 0.32, dark);
  }
  box(panels, x, 0.73, z, 0.46, 0.63, 0.3, colors);
  for (const offset of [-0.305, 0.305]) {
    box(panels, x + offset, 0.82, z, 0.14, 0.49, 0.19, colors);
    box(panels, x + offset, 0.71, z + 0.015, 0.13, 0.14, 0.16, skin);
  }
  box(panels, x, 1.36, z, 0.12, 0.1, 0.13, skin);
  box(panels, x, 1.44, z, 0.235, 0.27, 0.215, skin);
  box(panels, x, 1.67, z - 0.01, 0.25, 0.075, 0.225, dark);
  box(panels, x, 1.52, z + 0.11, 0.052, 0.058, 0.048, skin);
}
export function renderStage(ctx: CanvasRenderingContext2D, stage: Stage) {
  const { width, height } = ctx.canvas;
  const camera = stageCamera(stage, width, height);
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, '#535862');
  gradient.addColorStop(0.54, '#959b9c');
  gradient.addColorStop(1, '#606b6d');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  const panels: Panel[] = [];
  // Floor tiles are projected with the subjects. Small tiles give the stage its horizon at low camera angles.
  for (let x = -14; x < 14; x++)
    for (let z = -14; z < 14; z++)
      panels.push({
        points: [
          [x, 0, z],
          [x + 1, 0, z],
          [x + 1, 0, z + 1],
          [x, 0, z + 1],
        ],
        color: (x + z) % 2 ? '#778181' : '#7b8585',
      });
  const floorFaces = panels.length;
  mannequin(panels, stage.ax, stage.az, [
    '#724434',
    '#a55a3d',
    '#a55635',
    '#cb7550',
    '#b56949',
    '#df8e63',
  ]);
  mannequin(panels, stage.bx, stage.bz, [
    '#2d454c',
    '#4c7180',
    '#3f626d',
    '#568599',
    '#4d7383',
    '#709bac',
  ]);
  const shapes = panels
    .map((panel, i) => {
      const points = panel.points.map(camera);
      return {
        points,
        color: panel.color,
        layer: i < floorFaces ? 0 : 1,
        depth: points.reduce((sum, p) => sum + p.z, 0) / points.length,
      };
    })
    .filter(shape => shape.points.every(p => p.z > 0.12))
    .sort((a, b) => a.layer - b.layer || b.depth - a.depth);
  for (const shape of shapes) {
    ctx.beginPath();
    ctx.moveTo(shape.points[0].x, shape.points[0].y);
    for (const p of shape.points.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.closePath();
    ctx.fillStyle = shape.color;
    ctx.fill();
  }
}
