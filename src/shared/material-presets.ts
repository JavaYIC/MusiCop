export interface MaterialPalette {
  primary: string;
  secondary: string;
  background: string;
  surface: string;
  light: boolean;
}

export const families = ['default', 'tonal-spot', 'vibrant', 'expressive', 'fidelity', 'neutral'] as const;
export const dynamicIds = families.flatMap(family =>
  ['dark', 'light', 'auto'].map(mode => `dynamic-${family}-${mode}`),
);

function palette(primary: string, background: string, surface: string, secondary = primary, light = false): MaterialPalette {
  return { primary, secondary, background, surface, light };
}

// Material You Theme 2.9.0 by solstice23. Preserve the original palette IDs, order and RGB values.
// https://github.com/solstice23/material-you-theme-netease/blob/be151a6bd18d5e0145e86b2f7b291deb6680f3c4/src/scheme-presets.js
export const presets: Readonly<Record<string, MaterialPalette>> = {
  'dark-blue': palette('#bde6fb', '#1e2529', '#171d20'),
  'dark-gray': palette('#ffffff', '#202020', '#191919'),
  'dark-green': palette('#b7f1de', '#1a2421', '#151c19'),
  'dark-orange': palette('#ffc8b6', '#271e1b', '#1e1715'),
  'dark-purple': palette('#d8c4f1', '#221f26', '#1a181e'),
  'dark-red': palette('#fdb4b4', '#271b1b', '#1e1515'),
  'dark-pink': palette('#ffd9e4', '#362929', '#211a1a'),
  'dark-rose-pine': palette('#ebbcba', '#232136', '#393552', '#e0def4'),
  'light-blue': palette('#22c5fd', '#f5f7fa', '#ffffff', '#123354', true),
  'light-gray': palette('#61717c', '#f7f7f7', '#ffffff', '#29292a', true),
  'light-green': palette('#2ae18e', '#f6f9f9', '#e5eceb', '#19483e', true),
  'light-orange': palette('#ff8265', '#faf8f7', '#ffffff', '#563b25', true),
  'light-purple': palette('#9f74e7', '#f9f7f9', '#ffffff', '#402b4d', true),
  'light-red': palette('#ff5966', '#faf7f6', '#ffffff', '#572920', true),
  'light-pink': palette('#ff82ab', '#faf7f6', '#ffffff', '#630a27', true),
  'light-rose-pine': palette('#d7827e', '#f2e9e1', '#faf4ed', '#575279', true),
  'tokyo-night': palette('#b5b9d6', '#242638', '#1c1d2b'),
  'one-dark-blue': palette('#71bdf2', '#282c34', '#21252b', '#abb2bf'),
  'one-dark-green': palette('#a7cb8b', '#282c34', '#21252b', '#abb2bf'),
  'one-dark-cyan': palette('#65c1cd', '#282c34', '#21252b', '#abb2bf'),
  'one-dark-red': palette('#e78287', '#282c34', '#21252b', '#abb2bf'),
  'one-dark-pink': palette('#ff79c6', '#282c34', '#21252b', '#abb2bf'),
  'one-dark-yellow': palette('#daaa78', '#282c34', '#21252b', '#abb2bf'),
  'one-dark-purple': palette('#d190e3', '#282c34', '#21252b', '#abb2bf'),
  'osu-pink': palette('#ff66ab', '#2a2226', '#1c1719', '#f0dbe4'),
  'osu-purple': palette('#8c66ff', '#24222a', '#18171c', '#e0dbf0'),
  'osu-blue': palette('#66ccff', '#22282a', '#171a1c', '#dbe9f0'),
  'osu-green': palette('#73ff66', '#232a22', '#171c17', '#ddf0db'),
  'osu-orange': palette('#ff9966', '#2a2522', '#1c1917', '#f0e2db'),
  'osu-yellow': palette('#ffd966', '#2a2822', '#1c1b17', '#f0ebdb'),
  'cyberpunk': palette('#fcec0c', '#136377', '#084a5a'),
  'matrix': palette('#00ff41', '#060208', '#001600'),
  'dracula-mint': palette('#2fdeb6', '#292d3e', '#212432', '#e2e2e4'),
  'cerulean': palette('#428db9', '#f3f8fb', '#dfeef3', '#212121', true),
  'discord': palette('#5865f2', '#36393f', '#2f3136', '#ffffff'),
  'wechat': palette('#07c160', '#f5f5f5', '#dadada', '#222222', true),
  'tim': palette('#1d6eff', '#f4f6f8', '#ffffff', '#222222', true),
  'pure-black': palette('#f0f0f0', '#000000', '#141414'),
  'Cloud ＆ Moon': palette('#5d83c2', '#edf1f8', '#f7faf5', '#576f93', true),
};
