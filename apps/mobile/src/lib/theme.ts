import { useColorScheme } from 'react-native';

/** The colors of `apps/web`, from its `globals.css`. */
const LIGHT = {
  canvas: '#eceff4',
  surface: '#ffffff',
  ink: '#161a22',
  muted: '#586173',
  line: '#d5dae3',
  accent: '#0b6e69',
  onAccent: '#ffffff',
  own: '#e3f1f0',
  danger: '#b3261e',
  instagram: '#c13584',
  facebook: '#1467d8',
};
export type Colors = typeof LIGHT;

const DARK: Colors = {
  canvas: '#0f1217',
  surface: '#191d25',
  ink: '#e8ebf0',
  muted: '#9ba5b5',
  line: '#2d3440',
  accent: '#58c7bd',
  onAccent: '#06201e',
  own: '#17302f',
  danger: '#ff8a80',
  instagram: '#ef7fb8',
  facebook: '#74abff',
};

/** Follows the setting of the phone. */
export const useColors = (): Colors => (useColorScheme() === 'dark' ? DARK : LIGHT);
