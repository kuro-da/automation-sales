import { medicosPlayer } from "./medicosPlayer";
import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export interface DeckState {
  world: string;
  night: boolean;
  meeting: boolean;
  paused: boolean;
  active: number;
  cam: "default" | "top" | "close";
  select: (index: number) => void;
}
export function mount(canvas: HTMLCanvasElement, read: () => DeckState) {
  const renderer = new T.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
  });
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(36, 2, 0.1, 120);
  const sun = new T.DirectionalLight(0xffe1ac, 2.2),
    sky = new T.HemisphereLight(0xfffaff, 0xffccbe, 1.65);
  sun.position.set(-5, 9, 5);
  scene.add(sun, sky);
  const materials = new Map<number, T.MeshStandardMaterial>();
  const cube = new T.BoxGeometry(),
    sphere = new T.SphereGeometry(1, 18, 12),
    drum = new T.CylinderGeometry(1, 1, 1, 24);
  function put<A extends T.Object3D>(
    parent: T.Object3D,
    obj: A,
    x: number,
    y: number,
    z: number,
  ) {
    parent.add(obj);
    obj.position.set(x, y, z);
    return obj;
  }
  function group(p: T.Object3D, x = 0, y = 0, z = 0) {
    return put(p, new T.Group(), x, y, z);
  }
  function shape(
    p: T.Object3D,
    g: T.BufferGeometry,
    c: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) {
    if (!materials.has(c))
      materials.set(
        c,
        new T.MeshStandardMaterial({ color: c, roughness: 0.72 }),
      );
    const m = put(p, new T.Mesh(g, materials.get(c)), x, y, z);
    m.scale.set(w, h, d);
    return m;
  }
  const box = (
    p: T.Object3D,
    c: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) => shape(p, cube, c, x, y, z, w, h, d);
  const ball = (
    p: T.Object3D,
    c: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h = w,
    d = w,
  ) => shape(p, sphere, c, x, y, z, w, h, d);
  const cyl = (
    p: T.Object3D,
    c: number,
    x: number,
    y: number,
    z: number,
    r: number,
    h: number,
  ) => shape(p, drum, c, x, y, z, r, h, r);
  const ring = (
    p: T.Object3D,
    c: number,
    x: number,
    y: number,
    z: number,
    r: number,
    b: number,
  ) => shape(p, new T.TorusGeometry(r, b, 8, 36), c, x, y, z, 1, 1, 1);
  const gold = 0xffb52c,
    wood = 0x80391f,
    dark = 0x412032,
    cream = 0xfff0c2,
    red = 0xd51b32,
    ink = 0x21172a,
    blue = 0x124266;
  const env = group(scene),
    sea = group(scene),
    props = group(scene);
  const world = read().world;
  const pirate = world === "meat",
    arena = world === "sports",
    farm = world === "agri",
    magic = world === "web",
    inn = world === "food",
    fort = world === "agency",
    camp = world === "war",
    grove = world === "oa";
  const colors: Record<string, number[]> = {
    agency: [0x8ddfea, 0x33755c, 0xb4afa0, 0x235049],
    sports: [0x112977, 0x175bf7, 0x19875c, 0x062064],
    agri: [0x8edfff, 0x73a930, 0xb5ce5c, 0xd76427],
    food: [0x702454, 0xcf2440, 0x976046, 0x212344],
    war: [0xffaa68, 0xa41324, 0xb17753, 0x34222a],
    web: [0x341872, 0xb64cf8, 0x53449c, 0x292055],
    oa: [0x163163, 0x189987, 0x366362, 0x152139],
    meat: [0x64dfff, red, wood, blue],
  };
  const [horizon, accent, floor, trim] = colors[world];
  const moving = group(props);
  const particles = group(scene);
  function cone(
    p: T.Object3D,
    c: number,
    x: number,
    y: number,
    z: number,
    r: number,
    h: number,
    n = 12,
  ) {
    return shape(p, new T.ConeGeometry(1, 1, n), c, x, y, z, r, h, r);
  }
  function lantern(x: number, y: number, z: number) {
    ball(env, inn ? 0xff4420 : 0xffca59, x, y, z, 0.31, 0.46, 0.31);
    for (const s of [-1, 1]) cyl(env, ink, x, y + s * 0.4, z, 0.21, 0.105);
    cyl(env, wood, x, y + 0.79, z, 0.024, 0.78);
    box(env, cream, x, y, z + 0.31, 0.06, 0.39, 0.02);
  }
  function banner(x: number, z: number) {
    cyl(env, trim, x, 1.97, z, 0.06, 4);
    ball(env, gold, x, 4, z, 0.12);
    const s = Math.sign(x);
    box(env, accent, x + s * 0.59, 3, z, 1.1, 1.68, 0.06);
    box(env, gold, x + s * 0.59, 2.26, z, 1.1, 0.08, 0.07);
    box(env, gold, x + s * 0.59, 3.13, z, 0.5, 0.5, 0.08).rotation.z = 0.785;
  }
  if (!pirate) {
    box(env, floor, 0, -0.2, 0, 34, 0.38, 26);
    for (let j = -10; j <= 10; j++) {
      if (arena || farm)
        box(env, arena ? 0x207c54 : 0xa3bd41, 0, 0, j * 1.6, 32, 0.02, 0.8);
      else if (!camp)
        for (let k = -4; k <= 4; k++)
          box(
            env,
            floor,
            (k + (j % 2) * 0.5) * 2.3,
            0.005,
            j * 0.96,
            2.27,
            0.055,
            0.93,
          );
    }
    if (fort || camp || farm || grove) {
      for (let i = -6; i <= 6; i++) {
        const x = i * 3,
          h = 3 + Math.cos(i * 2) * 1.45;
        cone(
          env,
          camp ? 0xb86952 : grove ? 0x16505b : 0x528e77,
          x,
          h * 0.5 - 1,
          -14,
          4,
          h + 2,
        );
        if (!grove) ball(env, cream, x, 4.2 + Math.sin(i), -18, 2, 0.65, 1);
      }
    }
    if (fort || camp) {
      for (const s of [-1, 1]) {
        banner(s * 4.8, -4.1);
        if (fort) {
          cyl(env, 0x887f79, s * 6.1, 1.5, -6, 1.2, 3);
          cone(env, trim, s * 6.1, 4, -6, 1.5, 2);
          box(env, ink, s * 6.1, 2, -4.8, 0.23, 0.72, 0.1);
        } else {
          cone(env, cream, s * 3.8, 1.65, -7, 3.25, 3.3, 4).rotation.y = 0.785;
          cone(env, trim, s * 3.8, 0.85, -5.19, 1, 1.8, 4);
          for (let i = 0; i < 8; i++)
            cone(env, wood, s * (5.55 + i * 0.3), 0.8, -1 + i * 0.5, 0.18, 2.5);
        }
      }
      if (fort) {
        box(env, 0x948887, 0, 0.5, -4.6, 16, 1, 0.82);
        for (let i = -7; i <= 7; i++)
          box(env, 0xc2b899, i * 1.1, 1.2, -4.6, 0.69, 0.59, 0.86);
      }
      crate(props, -4, 2.1);
      crate(props, -1.45, -1.28);
      crate(props, 3.54, -2);
    }
    if (farm) {
      for (const x of [-6, -3, 0, 3, 6, -6.7, 6.7]) {
        const z = Math.abs(x) === 6.7 ? 0.6 : -5;
        cyl(env, wood, x, 1.45, z, 0.21, 2.9);
        for (let j = -1; j <= 1; j++)
          ball(
            env,
            j ? 0x539c2d : 0x7fbd29,
            x + j,
            3.5 - j * j * 0.5,
            z,
            1.32,
            1.27,
            1.29,
          );
        for (let j = 0; j < 10; j++)
          ball(
            env,
            j % 3 ? red : gold,
            x + Math.cos(j * 4) * 1.67,
            3.05 + Math.sin(j) * 0.64,
            z + 1.12,
            0.17,
          );
      }
      for (let i = -10; i <= 10; i++)
        box(env, cream, i * 0.67, 0.6, -3.86, 0.26, 1.2, 0.13);
      box(env, cream, 0, 0.75, -3.74, 15, 0.2, 0.1);
      for (const [x, z] of [
        [-3, 2.5],
        [0.42, 2.48],
        [-1.43, -1.4],
        [3.32, -2],
      ]) {
        crate(props, x, z);
        for (let j = 0; j < 9; j++)
          ball(
            props,
            x < 0 ? 0x96cc19 : 0xc72150,
            x + (j % 3) * 0.29 - 0.29,
            1 + (j % 2) * 0.08,
            z + Math.floor(j / 3) * 0.25 - 0.24,
            0.168,
          );
      }
    }
    if (arena) {
      for (let j = 0; j < 6; j++) {
        box(env, trim, 0, j * 0.69, -7 - j, 35, 0.72, 1.25);
        for (let i = -20; i <= 20; i++)
          box(
            env,
            [0x66cbff, cream, accent, 0x584ace][(i * i + j * 3 + i + 64) % 4],
            i * 0.71,
            j * 0.69 + 0.47,
            -7 - j,
            0.44,
            0.43,
            0.52,
          );
      }
      for (const s of [-1, 1]) {
        cyl(env, cream, s * 3.25, 1.43, -4.8, 0.086, 2.86);
        box(env, cream, s * 5.4, 0.021, 0, 0.07, 0.016, 10);
        for (let i = 0; i < 6; i++)
          ball(env, cream, s * (5 + i * 0.49), 3.88, -6, 0.21);
      }
      box(env, cream, 0, 2.9, -4.8, 6.7, 0.16, 0.16);
      for (let i = -9; i <= 9; i++)
        cyl(env, cream, i * 0.35, 1.44, -4.9, 0.013, 2.88);
      for (let i = 0; i < 9; i++)
        box(env, cream, 0, i * 0.33, -4.9, 6.5, 0.023, 0.025);
      ring(env, cream, 0, 0.021, 0, 3.1, 0.037).rotation.x = 1.57;
      box(env, cream, 0, 0.02, 0, 15, 0.016, 0.06);
      ball(moving, 0xffffff, 0, 0, 0, 0.295);
      for (let i = 0; i < 6; i++)
        ball(
          moving,
          ink,
          0.255 * Math.cos(i * 1.047),
          0.255 * Math.sin(i * 1.047),
          0,
          0.084,
        );
      for (const s of [-1, 1]) ball(moving, ink, 0, 0, s * 0.265, 0.102);
    }
    if (grove || inn) {
      for (let i = -12; i <= 12; i++) {
        const x = i * 0.71;
        if (grove) {
          const cane = group(env, x, 0, -5 - Math.cos(i * 15));
          cane.rotation.z = Math.sin(i * 3.5) * 0.24;
          cyl(cane, i % 2 ? 0x197464 : 0x235447, 0, 3.5, 0, 0.14, 7);
          for (let j = 1; j < 6; j++) {
            cyl(cane, 0x619651, 0, j, 0, 0.159, 0.084);
            ball(
              cane,
              0x42954c,
              0.32,
              j + 0.21,
              0,
              0.49,
              0.093,
              0.124,
            ).rotation.z = 0.58;
          }
        } else {
          box(env, wood, x, 2, -5, 0.7, 4, 0.4);
          box(env, 0xffae43, x, 1.63, -4.76, 0.57, 1.85, 0.06);
          box(env, i % 4 ? accent : trim, x, 3.34, -4.58, 0.69, 1.33, 0.16);
          ring(env, cream, x, 3.25, -4.47, 0.19, 0.035);
        }
      }
      for (const s of [-1, 1]) {
        cyl(env, red, s * 5.14, 2, -3.7, 0.2, 4.1);
        lantern(s * 4.39, 2.81, -3.52);
        lantern(s * 5.27, 1.42, 0.8);
      }
      box(env, red, 0, 3.83, -3.72, 12, 0.28, 0.42);
      box(env, ink, 0, 4.11, -3.72, 12.65, 0.28, 0.68);
      if (inn) {
        for (let i = -3; i <= 3; i++) lantern(i * 1.11, 3.26, -3.61);
        box(props, wood, -0.95, 0.52, 2.53, 5.88, 1, 0.84);
        box(props, 0xe9a95b, -0.95, 1.04, 2.53, 6, 0.12, 1);
        for (const x of [-3.12, -2.37, -1.62, 0.48]) {
          ball(props, ink, x, 1.22, 2.52, 0.34, 0.185, 0.34);
          cyl(props, cream, x, 1.34, 2.52, 0.32, 0.06);
          for (let j = 0; j < 4; j++)
            ball(
              props,
              j % 2 ? gold : 0x41932a,
              x + Math.sin(j * 3.9) * 0.18,
              1.39,
              2.52 + Math.cos(j) * 0.12,
              0.079,
            );
        }
      }
    }
    if (magic) {
      for (let j = 0; j < 3; j++)
        ring(env, gold, 0, 0.08, 0, 2 + j * 1.4, 0.026).rotation.x = 1.57;
      for (let i = -4; i <= 4; i++) {
        cyl(env, trim, i * 2, 2.7, -5, 0.28, 5.4);
        for (const y of [0.25, 3.85]) cyl(env, gold, i * 2, y, -5, 0.36, 0.19);
        ring(env, 0xa079ff, i * 2 + 1, 2.42, -5, 1, 0.096);
      }
      for (let j = 0; j < 3; j++)
        ring(moving, j ? gold : cream, 0, 0, 0, 0.62, 0.035).rotation.y = j;
      ball(moving, 0x55dcff, 0, 0, 0, 0.32);
      moving.position.set(-0.6, 1.15, 2.64);
      moving.scale.setScalar(0.74);
    }
    if (magic || grove || farm || camp) {
      for (let j = 0; j < 32; j++)
        ball(
          particles,
          magic ? 0x80eeff : gold,
          Math.sin(j * 2.72) * 6,
          0.6 + (j % 10) * 0.37,
          -3 + Math.cos(j * 8) * 2,
          0.025 + (j % 3) * 0.014,
        );
    }
  }
  if (pirate) {
    box(sea, 0x00a7ba, 0, -1.6, -12, 100, 0.1, 60);
    for (let i = 0; i < 280; i++)
      box(
        sea,
        i % 3 ? 0x45dbd9 : 0xd2ffff,
        Math.sin(i * 72) * 28,
        -1.54,
        6 - (i % 39),
        0.4 + (i % 6) * 0.43,
        0.03,
        0.095,
      );
    for (const s of [-1, 1]) {
      for (let i = 0; i < 7; i++) {
        const x = s * (10 + i * 2);
        ball(env, 0x399c88, x, -2, -23, 4, 3 + (i % 4), 5);
        box(env, cream, x, 0, -16, 1.85, 2 + (i % 3), 2);
        shape(
          env,
          new T.ConeGeometry(1, 1, 4),
          i % 2 ? red : blue,
          x,
          1.5 + (i % 3) / 2,
          -16,
          1.6,
          1,
          1.6,
        ).rotation.y = 0.785;
        box(env, blue, x, 0.6, -14.98, 0.5, 0.8, 0.1);
      }
      for (let i = 0; i < 6; i++)
        ball(env, 0xfffaff, s * (7 + i * 2), 2.8 + (i % 3), -26, 3, 1.8, 2);
    }
    for (let i = 0; i < 26; i++) {
      const z = i * 0.46 - 5.5;
      box(
        env,
        [0xbd6435, 0xd88043, 0xca7137, 0xe19150][i % 4],
        0,
        -0.13,
        z,
        15,
        0.25,
        0.45,
      );
      for (const x of [-5, -2.5, 2.5, 5]) cyl(env, wood, x, 0, z, 0.032, 0.012);
    }
    for (let i = -7; i <= 7; i++) {
      box(env, wood, i, 0.51, -4.3, 0.24, 1.1, 0.24);
      box(env, gold, i, 1.06, -4.3, 0.27, 0.1, 0.27);
    }
    for (const y of [0.35, 0.92]) box(env, wood, 0, y, -4.3, 15, 0.18, 0.2);
    for (const s of [-1, 1]) {
      const mast = group(env, s * 5.55, 0, -2.7);
      cyl(mast, wood, 0, 4, 0, 0.28, 8);
      for (const y of [0.25, 0.45, 2.7, 2.86, 3.02, 5])
        cyl(mast, y < 1 ? gold : cream, 0, y, 0, 0.31, 0.13);
      for (let i = 0; i < 3; i++)
        cyl(mast, wood, s * (0.5 + i * 0.55), 3, 0, 0.035, 9).rotation.z =
          s * (0.17 + i * 0.15);
      for (let i = 0; i < 4; i++) {
        const barrel = group(env, s * (5.4 + (i % 2) * 1.15), 0, i - 1);
        ball(barrel, wood, 0, 0.62, 0, 0.63, 0.92, 0.63);
        cyl(barrel, 0xaa5126, 0, 0.65, 0, 0.55, 1.3);
        for (const y of [0.2, 1.1]) cyl(barrel, blue, 0, y, 0, 0.62, 0.12);
        cyl(barrel, gold, 0, 1.31, 0, 0.56, 0.04);
      }
    }
    for (let i = -12; i <= 12; i++) {
      const y = 3.18 + i * i * 0.009;
      cyl(env, wood, i * 0.49, y, -2.7, 0.025, 0.53).rotation.z =
        1.57 + i * 0.035;
      shape(
        env,
        new T.ConeGeometry(0.25, 0.45, 3),
        [cream, red, gold, blue][(i + 12) % 4],
        i * 0.49,
        y - 0.21,
        -2.7,
        1,
        1,
        1,
      ).rotation.z = Math.PI;
    }
  }
  function crate(p: T.Object3D, x: number, z: number) {
    const b = group(p, x, 0.45, z);
    box(b, 0xb15527, 0, 0, 0, 1, 0.9, 0.9);
    for (const s of [-1, 1]) {
      box(b, 0xe39852, 0, s * 0.39, 0, 1.1, 0.13, 1);
      box(b, 0xe39852, s * 0.45, 0, 0.46, 0.12, 0.8, 0.1);
      box(b, 0xe39852, 0, 0, 0.46, 0.1, 1, 0.08).rotation.z = s * 0.89;
    }
    return b;
  }
  if (pirate) {
    crate(props, -4, 2.1);
    crate(props, 3.3, -1.84);
    crate(props, 4.45, -1.84);
    crate(props, 3.95, -1.84).position.y = 1.35;
  }
  const wheel = group(props, -1.42, 0.816, -1.42);
  wheel.scale.setScalar(0.8);
  wheel.visible = pirate;
  ring(wheel, wood, 0, 0, 0, 0.66, 0.09);
  ring(wheel, gold, 0, 0, 0.08, 0.66, 0.025);
  for (let i = 0; i < 8; i++) {
    const spoke = group(wheel);
    spoke.rotation.z = (i * Math.PI) / 4;
    cyl(spoke, wood, 0, 0.48, 0, 0.05, 0.95);
    ball(spoke, gold, 0, 0.94, 0, 0.077, 0.12, 0.077);
  }
  ball(wheel, gold, 0, 0, 0, 0.17);
  function table(p: T.Object3D, x: number, z: number, r: number) {
    const t = group(p, x, 0, z);
    cyl(t, wood, 0, 0.45, 0, 0.26, 0.9);
    cyl(t, wood, 0, 0.92, 0, r, 0.17);
    cyl(t, gold, 0, 1, 0, r, 0.04);
    box(t, cream, 0, 1.04, 0, r * 1.5, 0.04, r);
    for (let i = -3; i <= 3; i++)
      ball(
        t,
        i === 3 ? red : blue,
        i * r * 0.18,
        1.07,
        Math.sin(i) * 0.22,
        0.056,
        0.02,
        0.056,
      );
  }
  if (!arena) table(props, 3.25, 2.45, 0.99);
  if (fort || camp || grove) table(props, 0.42, 2.43, 1);
  if (camp || fort)
    for (let i = 0; i < 4; i++)
      cone(
        props,
        i % 2 ? red : blue,
        0.04 + i * 0.25,
        1.22,
        2.41 + (i % 2) * 0.36,
        0.107,
        0.32,
      );
  const council = group(scene);
  table(council, 0, 0, 1.6);
  const bbq = group(props, 0.42, 0, 2.48);
  bbq.visible = pirate;
  cyl(bbq, blue, 0, 0.43, 0, 0.35, 0.86);
  cyl(bbq, ink, 0, 0.85, 0, 0.88, 0.32);
  cyl(bbq, 0xff5012, 0, 1.02, 0, 0.8, 0.04);
  for (let i = -6; i <= 6; i++)
    box(
      bbq,
      dark,
      i * 0.12,
      1.06,
      0,
      0.05,
      0.05,
      Math.sqrt(0.71 - (i * 0.12) ** 2) * 2,
    );
  for (const x of [-0.43, 0.12, 0.53]) {
    ball(bbq, 0xad3820, x, 1.13, x * 0.53, 0.21, 0.09, 0.29);
    for (const z of [-0.1, 0, 0.1])
      box(bbq, wood, x, 1.218, x * 0.53 + z, 0.3, 0.016, 0.025);
  }
  const smoke = Array.from({ length: 5 }, () =>
    ball(inn ? props : bbq, cream, 0, 0, 0, 0.08),
  );
  const jobs = [
    [-4.41, -2.95, 0.69],
    [-2.87, 1.35, 0.32],
    [0.42, 1.36, 0],
    [3.12, 1.33, -0.24],
    [-1.42, -2.3, 0],
    [2.06, -2.4, -0.32],
  ];
  const jersey = new T.MeshStandardMaterial({ vertexColors:true, roughness:.74 });
  const crew = jobs.map(([x, z, yaw], i) => {
    if (arena) {
      const player = medicosPlayer(i, jersey);
      scene.add(player.root);
      player.root.position.set(x,0,z);
      return { ...player, x,z,yaw };
    }
    const root = group(scene, x, 0, z),
      body = group(root),
      head = group(body, 0, 1.62, 0);
    const pig = pirate && i === 4,
      chef = (pirate || inn) && i === 2,
      skin = pig ? 0xff9ba4 : 0xffbb83,
      hair = magic
        ? [0xff76bb, 0x5343bb, 0x0f90c9, 0xff9c42, 0xffcc65, 0xc4aaff][i]
        : i === 3
          ? 0xaf4117
          : 0x291927;
    const coat = !pirate
      ? [trim, accent, cream, accent, trim, inn ? red : accent][i]
      : [cream, 0x087883, 0xfffafa, 0x238353, blue, red][i];
    ball(root, pirate ? 0x95451f : trim, 0, 0.016, 0, 0.69, 0.015, 0.41);
    ball(body, coat, 0, 0.81, 0, 0.43, 0.52, 0.34);
    cyl(body, i === 0 ? red : wood, 0, 0.66, 0, 0.421, 0.16);
    box(body, gold, 0, 0.66, 0.416, 0.16, 0.14, 0.045);
    for (const s of [-1, 1]) {
      cyl(body, blue, s * 0.2, 0.37, 0, 0.155, 0.49);
      ball(body, dark, s * 0.2, 0.16, 0.07, 0.19, 0.15, 0.245);
      ball(
        head,
        skin,
        s * 0.56,
        pig ? 0.42 : 0,
        0,
        0.135,
        pig ? 0.21 : 0.15,
        0.13,
      ).rotation.z = -s * 0.5;
    }
    ball(head, skin, 0, 0, 0, 0.61, 0.58, 0.55);
    const eyes = group(head);
    for (const s of [-1, 1]) {
      ball(eyes, ink, s * 0.222, 0, 0.511, 0.064, 0.102, 0.044);
      ball(eyes, 0xffffff, s * 0.21, 0.044, 0.55, 0.022);
      ball(head, 0xf78570, s * 0.35, -0.105, 0.44, 0.084, 0.038, 0.03);
      if (!pig)
        ball(
          head,
          hair,
          s * 0.22,
          0.161,
          0.495,
          0.103,
          0.026,
          0.03,
        ).rotation.z = s * 0.22;
    }
    if (pig) {
      ball(head, 0xff7188, 0, -0.114, 0.542, 0.218, 0.15, 0.085);
      for (const s of [-1, 1])
        ball(head, wood, s * 0.084, -0.11, 0.62, 0.028, 0.047, 0.02);
      cyl(head, blue, 0, 0.54, 0, 0.48, 0.25);
      ball(head, ink, 0, 0.45, 0.32, 0.54, 0.066, 0.38);
      ball(head, gold, 0, 0.57, 0.47, 0.093);
    } else {
      const mouth = ring(head, wood, 0, -0.177, 0.526, 0.085, 0.018);
      mouth.scale.y = 0.49;
      ball(head, skin, 0, -0.145, 0.531, 0.1, 0.046, 0.025);
      ball(head, hair, 0, 0.166, -0.12, 0.655, 0.589, 0.56);
      if (i !== 0 && (pirate || i % 2 === 1))
        ball(head, hair, 0, -0.28, -0.35, 0.664, 0.73, 0.34);
      for (let j = -3; j <= 3; j++)
        ball(
          head,
          hair,
          j * 0.165,
          0.42 - j * j * 0.031,
          0.396 - j * j * 0.02,
          0.145,
          0.24,
          0.13,
        ).rotation.z = j * 0.19 + 0.35;
      if (magic) {
        cone(head, trim, 0, 0.84, 0, 0.62, 0.93);
        cyl(head, accent, 0, 0.5, 0, 0.87, 0.09);
        ball(head, gold, 0, 0.66, 0.51, 0.095);
      } else if (farm) {
        cone(head, 0xf1b638, 0, 0.73, 0, 0.88, 0.69);
        cyl(head, 0xffcf58, 0, 0.43, 0, 0.86, 0.055);
        cyl(head, coat, 0, 0.59, 0, 0.49, 0.11);
      } else if (camp) {
        ball(head, trim, 0, 0.4, 0, 0.69, 0.38, 0.67);
        cyl(head, gold, 0, 0.4, 0, 0.68, 0.1);
        ball(head, red, 0, 0.9, -0.14, 0.106, 0.29, 0.13).rotation.x = -0.64;
      } else if (fort) {
        ball(head, trim, 0, 0.52, 0, 0.69, 0.29, 0.66).rotation.z = 0.15;
        ball(head, gold, 0.27, 0.49, 0.62, 0.091);
        box(body, accent, 0, 0.93, -0.32, 1, 0.95, 0.15);
      } else if ((inn || grove) && i !== 2) {
        ball(head, hair, 0, 0.68, -0.18, 0.283);
        ball(head, i % 2 ? red : accent, 0.43, 0.49, 0.38, 0.147);
      } else if (chef) {
        cyl(head, 0xfffbef, 0, 0.65, 0, 0.56, 0.32);
        for (let j = -2; j <= 2; j++)
          ball(
            head,
            0xffffff,
            j * 0.25,
            0.96 - j * j * 0.031,
            0,
            0.295,
            0.32,
            0.48,
          );
      } else {
        cyl(head, i === 3 ? gold : red, 0, 0.467, 0, 0.66, 0.144);
        ball(head, gold, 0.4, 0.47, 0.525, 0.084);
        if (i === 0)
          for (let j = -4; j <= 4; j++)
            ball(
              head,
              hair,
              j * 0.083,
              -0.45 + j * j * 0.009,
              0.335,
              0.055,
              0.085,
              0.044,
            );
      }
    }
    const arms = [-1, 1].map((s) => {
      const arm = group(body, s * 0.418, 1, 0);
      ball(arm, coat, 0, -0.18, 0, 0.16, 0.285, 0.16);
      cyl(arm, gold, 0, -0.36, 0, 0.144, 0.08);
      ball(arm, skin, 0, -0.539, 0, 0.144);
      return arm;
    });
    const tool = group(arms[1], 0, -0.54, 0);
    if (farm && i !== 3) {
      ball(
        tool,
        i === 0 ? 0x99601c : i === 2 ? red : 0xa6c825,
        0,
        -0.14,
        0,
        0.19,
      );
      ball(tool, 0x409334, 0.12, -0.16, 0.17, 0.127, 0.057, 0.054);
    } else if (magic && i !== 3) {
      cyl(tool, gold, 0, 0, 0, 0.035, 0.87).rotation.x = 1.57;
      shape(
        tool,
        new T.OctahedronGeometry(),
        i % 2 ? 0xff7dcf : 0x76ffff,
        0,
        0,
        0.51,
        0.145,
        0.216,
        0.145,
      );
    } else if ((camp || grove) && (i === 0 || i === 5)) {
      cyl(tool, wood, 0, 0, 0, 0.045, 1.45).rotation.x = 1.57;
      cone(tool, cream, 0, 0, 0.96, 0.115, 0.58, 4).rotation.x = 1.57;
    } else if (inn && i === 0) {
      ball(tool, red, 0, -0.15, 0, 0.23, 0.12, 0.32);
      box(tool, gold, 0, -0.28, 0, 0.06, 0.02, 0.27);
    } else if ((inn || camp || grove) && i === 2) {
      for (const s of [-1, 1])
        cyl(
          tool,
          inn ? wood : cream,
          s * 0.062,
          -0.28,
          0,
          0.027,
          0.65,
        ).rotation.z = s * 0.12;
    } else if (i === 4 || (!pirate && i === 5)) {
      if (!pirate) {
        box(tool, wood, 0, -0.14, 0, 0.5, 0.06, 0.6);
        box(tool, cream, 0, -0.18, 0, 0.44, 0.045, 0.55);
        for (let j = -1; j <= 1; j++)
          box(tool, ink, 0, -0.21, j * 0.11, 0.31, 0.018, 0.024);
      }
    } else if (i === 0) {
      cyl(tool, gold, 0, -0.28, 0, 0.123, 1.07);
      cyl(tool, wood, 0, -0.31, 0, 0.14, 0.52);
      cyl(tool, gold, 0, -0.82, 0, 0.2, 0.15);
      cyl(tool, blue, 0, -0.91, 0, 0.16, 0.04);
    } else if (i === 1) {
      cyl(tool, gold, 0, -0.1, 0, 0.24, 0.1);
      cyl(tool, cream, 0, -0.16, 0, 0.19, 0.03);
      box(tool, red, 0, -0.19, 0, 0.055, 0.02, 0.32);
    } else if (chef || i === 2) {
      for (const s of [-1, 1])
        cyl(tool, ink, s * 0.05, -0.29, 0, 0.026, 0.74).rotation.z = s * 0.1;
    } else if (i === 3) {
      cyl(tool, wood, 0, 0, 0, 0.036, 0.7).rotation.x = 1.57;
      ball(tool, cream, 0, 0, 0.41, 0.104, 0.06, 0.28);
    } else if (i === 5) {
      box(tool, wood, 0, -0.16, 0, 0.55, 0.08, 0.71);
      box(tool, cream, 0, -0.21, 0, 0.47, 0.02, 0.63);
    }
    return { root, body, head, eyes, arms, tool, legs: null, x, z, yaw };
  });

  // Batch static scenery by material to keep draw calls down on mobile.
  for (const layer of [env, sea]) {
    layer.updateMatrixWorld();
    const batches = new Map<T.Material, T.BufferGeometry[]>();
    layer.traverse((m) => {
      if (!(m instanceof T.Mesh)) return;
      if (!batches.has(m.material)) batches.set(m.material, []);
      batches
        .get(m.material)!
        .push(m.geometry.clone().applyMatrix4(m.matrixWorld));
    });
    layer.clear();
    batches.forEach((parts, mat) =>
      layer.add(new T.Mesh(mergeGeometries(parts), mat)),
    );
  }
  const marker = ring(scene, gold, 0, 0.045, 0, 0.78, 0.045);
  marker.rotation.x = -Math.PI / 2;
  const glow = put(scene, new T.PointLight(0xff9b38, 6, 6), 0, 2.1, 2.5);
  let angle = 0,
    start = 0,
    left = 0,
    down = false;
  canvas.onpointerdown = (e) => {
    start = e.clientX;
    left = angle;
    down = true;
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointercancel = () => {
    down = false;
  };
  canvas.onpointermove = (e) => {
    if (down)
      angle = T.MathUtils.clamp(
        left + ((start - e.clientX) * 2) / canvas.clientWidth,
        -0.65,
        0.65,
      );
  };
  canvas.onpointerup = (e) => {
    if (!down) return;
    down = false;
    if (Math.abs(start - e.clientX) > 5) return;
    const rect = canvas.getBoundingClientRect(),
      ray = new T.Raycaster();
    ray.setFromCamera(
      new T.Vector2(
        ((e.clientX - rect.left) * 2) / rect.width - 1,
        1 - ((e.clientY - rect.top) * 2) / rect.height,
      ),
      camera,
    );
    let hit = ray.intersectObjects(crew.map((c) => c.root))[0]?.object;
    while (hit && hit.parent !== scene) hit = hit.parent!;
    const index = crew.findIndex((c) => c.root === hit);
    if (index >= 0 && crew[index].root.visible) read().select(index);
  };
  let previous: DeckState | undefined,
    previousAngle = 0;
  const resize = new ResizeObserver(() => {
    previous = undefined;
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(1.6, devicePixelRatio));
    renderer.setSize(w, h, false);
  });
  resize.observe(canvas);
  let visible = false,
    last = 0,
    t = 0;
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
  });
  observer.observe(canvas);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  renderer.setAnimationLoop((now) => {
    if (!visible || now - last < 32) return;
    const state = read();
    const { meeting, active, cam, night, paused } = state;
    if (
      (paused || reduced.matches) &&
      state === previous &&
      angle === previousAngle
    )
      return;
    previous = state;
    previousAngle = angle;
    if (!paused && !reduced.matches) t += Math.min(0.1, (now - last) / 1000);
    last = now;
    sky.intensity = night ? 0.8 : 1.65;
    sky.color.setHex(night ? 0x87acff : 0xfffaff);
    sun.intensity = night ? 1.15 : 2.2;
    sun.color.setHex(night ? 0x9ebaff : 0xffe1ac);
    glow.intensity = night ? 10 : 2;
    glow.position.z = meeting ? 0 : 2.5;
    renderer.setClearColor(night ? 0x101939 : horizon);
    props.visible = !meeting;
    council.visible = meeting;
    if (arena) {
      const pass = (Math.sin(t * 1.6) + 1) / 2;
      moving.position.set(
        -2.62 + pass * 5.61,
        0.34 + Math.abs(Math.cos(t * 4.8)) * 0.26,
        2.14,
      );
      moving.rotation.z = t * 4;
    }
    if (magic) {
      moving.rotation.y = t;
      moving.position.y = 1.15 + 0.13 * Math.sin(t * 2);
    }
    particles.position.y = 0.34 * Math.sin(t);
    particles.position.x = 0.24 * Math.sin(t * 1.6);
    wheel.rotation.z = 0.36 * Math.sin(t * 1.8);
    sea.position.x = 0.7 * Math.sin(t * 0.65);
    smoke.forEach((m, i) => {
      const a = (t * 0.6 + i / 5) % 1;
      m.position.set(
        0.5 + a * 0.45,
        (inn ? 1.43 : 1.15) + a * 1.16,
        inn ? 2.5 : 0,
      );
      m.scale.setScalar(0.09 * Math.sin(a * Math.PI));
    });
    crew.forEach(({ root, body, head, eyes, arms, tool, legs, x, z, yaw }, i) => {
      const phase = t * 2.4 + i,
        swing = Math.sin(phase),
        a = [-1, -1.68, 0, 1.68, 0, 1][i];
      root.position.set(
        meeting ? Math.sin(a) * 2.4 : x,
        0,
        meeting ? (i === 2 ? 2.2 : -Math.cos(a) * 2.4) : z,
      );
      root.rotation.y = meeting
        ? i === 2
          ? Math.PI
          : -a
        : yaw + (i === 0 ? 0.19 * swing : 0);
      body.position.y =
        arena && !meeting
          ? 0.022 * Math.abs(swing)
          : 0.035 * swing;
      head.rotation.x = (meeting ? 0.16 : i === 0 ? 0 : 0.18) + 0.085 * swing;
      head.rotation.y = 0.16 * Math.cos(phase * 0.6);
      eyes.scale.y = Math.sin(phase * 0.86) > 0.994 ? 0.08 : 1;
      tool.visible = !meeting;
      arms[0].rotation.x = meeting
        ? -0.6
        : i === 4
          ? -1.45 + 0.35 * swing
          : -0.45 + 0.25 * swing;
      arms[1].rotation.x = meeting
        ? i === active
          ? -1.8 + 0.4 * swing
          : -0.5
        : [-2.53, -1.3, -1.62, -1.6, -1.5, -1.35][i] +
          (i === 0 ? 0 : 0.2 * swing);
      arms[1].rotation.z = i === 0 ? -0.3 : 0;
      if (legs) {
        const stride = meeting ? 0 : [.53,.04,.15,.42,.09,.18][i] * swing;
        legs[0].rotation.x = stride;
        legs[1].rotation.x = -stride;
        legs[0].rotation.z = meeting ? 0 : i===5 ? -.39 : -.09;
        legs[1].rotation.z = -legs[0].rotation.z;
        arms[0].rotation.z = meeting ? 0 : i===5 ? -1.15 : -.24;
        arms[1].rotation.z = meeting ? 0 : [1.22,.2,1.03,.65,1.44,1.15][i];
      }
      if (!meeting) {
        if (arena) {
          arms[1].rotation.x = i===1 ? -1.14 : -.39 + .21*swing;
          arms[0].rotation.x = -0.7 - 0.51 * swing;
          body.rotation.z = .044 * swing;
        }
        if (farm && i !== 3) arms[1].rotation.x = -1.44 + 0.42 * swing;
        if (magic && i !== 3) arms[1].rotation.x = -1.48 + 0.38 * swing;
        if ((camp || grove || inn) && i === 0)
          arms[1].rotation.x = -1.7 + 0.26 * swing;
      } else body.rotation.z = 0;
      tool.rotation.x =
        i === 0 && (pirate || fort) ? 0.97 : i === 1 ? -0.61 : 0;
    });
    const focus = crew[active]?.root;
    marker.visible = !!focus;
    if (focus) marker.position.set(focus.position.x, 0.048, focus.position.z);
    const close = cam === "close" && focus,
      top = cam === "top";
    const target = close
      ? focus.position.clone().setY(1.28)
      : new T.Vector3(0, 1.25, 0);
    const dist = close
      ? 5.8
      : Math.max(top ? 12 : 10.3, (meeting ? 11 : 16.6) / camera.aspect);
    const tilt = close ? 0.28 : top ? 0.91 : meeting ? 0.69 : 0.42;
    const theta = angle + (close ? focus.rotation.y : 0);
    camera.position
      .set(
        Math.sin(theta) * Math.cos(tilt),
        Math.sin(tilt),
        Math.cos(theta) * Math.cos(tilt),
      )
      .multiplyScalar(dist)
      .add(target);
    camera.lookAt(target);
    crew.forEach((c) => {
      c.root.visible =
        !close ||
        c === crew[active] ||
        c.root.position.distanceTo(camera.position) > 4.8;
    });

    renderer.render(scene, camera);
  });
  return () => {
    observer.disconnect();
    resize.disconnect();
    renderer.setAnimationLoop(null);
    canvas.onpointerdown =
      canvas.onpointermove =
      canvas.onpointerup =
      canvas.onpointercancel =
        null;
    scene.traverse((m) => {
      if (m instanceof T.Mesh) m.geometry.dispose();
    });
    materials.forEach((m) => m.dispose());
    jersey.dispose();
    renderer.dispose();
  };
}
