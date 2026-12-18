export const MATERIALS = {
  TOPSOIL: 1,
  SAND: 2,
  CLAY: 3,
  GRAVEL: 4,
  ROCK: 5,
} as const;

export type MaterialId = (typeof MATERIALS)[keyof typeof MATERIALS];

export interface MaterialProperties {
  id: MaterialId;
  name: string;
  label: string;
  color: number;
  hex: string;
  angle: number; // angle of repose tangent (slope)
  grip: number;
  dig: number; // base cutting resistance multiplier
  stiffness: number; // normal bearing stiffness multiplier
  density: number; // kg / m^3
  porosity: number; // void fraction, 0..1
  infiltrationRate: number; // saturated hydraulic conductivity approximation, metres / second
}

export const MATERIAL_PROPS: Record<MaterialId, MaterialProperties> = {
  [MATERIALS.TOPSOIL]: {
    id: MATERIALS.TOPSOIL,
    name: 'topsoil',
    label: 'Topsoil',
    color: 0x6e4e32,
    hex: '#6e4e32',
    angle: 0.66,
    grip: 0.78,
    dig: 0.58,
    stiffness: 0.86,
    density: 1350,
    porosity: 0.46,
    infiltrationRate: 0.003,
  },
  [MATERIALS.SAND]: {
    id: MATERIALS.SAND,
    name: 'sand',
    label: 'Sand',
    color: 0xc7a36b,
    hex: '#c7a36b',
    angle: 0.50,
    grip: 0.58,
    dig: 0.40,
    stiffness: 0.66,
    density: 1580,
    porosity: 0.39,
    infiltrationRate: 0.025,
  },
  [MATERIALS.CLAY]: {
    id: MATERIALS.CLAY,
    name: 'clay',
    label: 'Clay',
    color: 0xa15536,
    hex: '#a15536',
    angle: 0.96,
    grip: 0.66,
    dig: 1.55,
    stiffness: 1.42,
    density: 1940,
    porosity: 0.48,
    infiltrationRate: 0.00025,
  },
  [MATERIALS.GRAVEL]: {
    id: MATERIALS.GRAVEL,
    name: 'gravel',
    label: 'Gravel',
    color: 0x7c7872,
    hex: '#7c7872',
    angle: 0.76,
    grip: 0.85,
    dig: 0.96,
    stiffness: 1.52,
    density: 1820,
    porosity: 0.30,
    infiltrationRate: 0.04,
  },
  [MATERIALS.ROCK]: {
    id: MATERIALS.ROCK,
    name: 'rock',
    label: 'Bedrock',
    color: 0x4d5157,
    hex: '#4d5157',
    angle: 1.32,
    grip: 0.95,
    dig: 4.8,
    stiffness: 3.6,
    density: 2620,
    porosity: 0.04,
    infiltrationRate: 0.00002,
  },
};

export const MATERIAL_LIST: MaterialProperties[] = [
  MATERIAL_PROPS[MATERIALS.TOPSOIL],
  MATERIAL_PROPS[MATERIALS.SAND],
  MATERIAL_PROPS[MATERIALS.CLAY],
  MATERIAL_PROPS[MATERIALS.GRAVEL],
  MATERIAL_PROPS[MATERIALS.ROCK],
];
