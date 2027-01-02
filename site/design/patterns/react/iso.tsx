import type { ReactNode, SVGProps } from "react";

export const COS = Math.cos(Math.PI / 6);
export const SIN = 0.5;

export type Pt = readonly [number, number, number?];

export function project([x, y, z = 0]: Pt): [number, number] {
  return [(x - y) * COS, (x + y) * SIN - z];
}

export function points(list: Pt[]): string {
  return list.map((p) => project(p).map((n) => n.toFixed(2)).join(",")).join(" ");
}

export type Tone = "paper" | "ink" | "ghost" | "hatch";

const FACE: Record<Tone, [string, string, string]> = {
  paper: ["var(--panel)", "var(--surface)", "color-mix(in srgb, var(--ink) 10%, var(--surface))"],
  ink: ["color-mix(in srgb, var(--ink) 88%, var(--page))", "var(--ink)", "color-mix(in srgb, var(--ink) 80%, var(--page))"],
  ghost: ["transparent", "transparent", "transparent"],
  hatch: ["url(#hatch)", "var(--surface)", "color-mix(in srgb, var(--ink) 10%, var(--surface))"],
};

export function Block({ x, y, z = 0, w, d, h, tone = "paper", dashed = false, children, ...rest }: { x: number; y: number; z?: number; w: number; d: number; h: number; tone?: Tone; dashed?: boolean; children?: ReactNode } & Omit<SVGProps<SVGGElement>, "x" | "y" | "z" | "d">) {
  const [top, front, side] = FACE[tone];
  const stroke = { stroke: "var(--ink)", strokeWidth: 1.2, strokeLinejoin: "round" as const, strokeDasharray: dashed ? "4 3" : undefined };
  return (
    <g {...rest}>
      <polygon points={points([[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]])} fill={side} {...stroke} />
      <polygon points={points([[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]])} fill={front} {...stroke} />
      <polygon points={points([[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]])} fill={top} {...stroke} />
      {children}
    </g>
  );
}

export function FrontText({ x, y, z, children, size = 11, fill = "var(--ink)", weight = 600, mono = true, anchor = "start" }: { x: number; y: number; z: number; children: ReactNode; size?: number; fill?: string; weight?: number; mono?: boolean; anchor?: "start" | "middle" | "end" }) {
  const [px, py] = project([x, y, z]);
  return (
    <text transform={`matrix(${COS.toFixed(4)} ${SIN} 0 1 ${px.toFixed(2)} ${py.toFixed(2)})`} fontSize={size} fontWeight={weight} fill={fill} textAnchor={anchor}
      style={{ fontFamily: mono ? "var(--font-mono)" : "var(--font-sans)", letterSpacing: mono ? "0.12em" : "-0.02em" }}>
      {children}
    </text>
  );
}

export function TopText({ x, y, z, children, size = 11, fill = "var(--ink)", anchor = "middle" }: { x: number; y: number; z: number; children: ReactNode; size?: number; fill?: string; anchor?: "start" | "middle" | "end" }) {
  const [px, py] = project([x, y, z]);
  return (
    <text transform={`matrix(${COS.toFixed(4)} ${SIN} ${(-COS).toFixed(4)} ${SIN} ${px.toFixed(2)} ${py.toFixed(2)})`} fontSize={size} fontWeight={600} fill={fill} textAnchor={anchor} dominantBaseline="middle"
      style={{ fontFamily: "var(--font-mono)", letterSpacing: "0.14em" }}>
      {children}
    </text>
  );
}

export function SideText({ x, y, z, children, size = 11, fill = "var(--ink)", anchor = "middle" }: { x: number; y: number; z: number; children: ReactNode; size?: number; fill?: string; anchor?: "start" | "middle" | "end" }) {
  const [px, py] = project([x, y, z]);
  return (
    <text transform={`matrix(${COS.toFixed(4)} ${-SIN} 0 1 ${px.toFixed(2)} ${py.toFixed(2)})`} fontSize={size} fontWeight={600} fill={fill} textAnchor={anchor}
      style={{ fontFamily: "var(--font-mono)", letterSpacing: "0.14em" }}>
      {children}
    </text>
  );
}

export function Envelope({ x = 0, y = 0, z = 0, flap = true }: { x?: number; y?: number; z?: number; flap?: boolean }) {
  const w = 22, d = 15, h = 3;
  return (
    <g>
      <Block x={x} y={y} z={z} w={w} d={d} h={h} />
      {flap ? <polyline points={points([[x, y, z + h], [x + w / 2, y + d * 0.62, z + h], [x + w, y, z + h]])} fill="none" stroke="var(--ink)" strokeWidth={1.1} strokeLinejoin="round" /> : null}
    </g>
  );
}

export function Hatch() {
  return (
    <defs>
      <pattern id="hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="5" height="5" fill="var(--panel)" />
        <line x1="0" y1="0" x2="0" y2="5" stroke="var(--ink)" strokeWidth="1" opacity=".45" />
      </pattern>
    </defs>
  );
}

export function viewBoxFor(corners: Pt[], pad = 24): string {
  const pts = corners.map(project);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs) - pad, minY = Math.min(...ys) - pad;
  return `${minX.toFixed(1)} ${minY.toFixed(1)} ${(Math.max(...xs) - minX + pad).toFixed(1)} ${(Math.max(...ys) - minY + pad).toFixed(1)}`;
}
