// Colour themes: one highlight colour for selected choices, the playing song, toggles, progress bars and sliders.
// Default "Cortex": the logo's purple, softened for a dark screen. Grey stays for a calmer look.
export const THEMES = {
  cortex: { name: 'Cortex', hl: '#a98bff' },
  grey: { name: 'Grey', hl: '#d9d9d9' },
  purple: { name: 'Purple', hl: '#b59cff' },
  blue: { name: 'Blue', hl: '#7cb4ff' },
  teal: { name: 'Teal', hl: '#6fd3b8' },
  green: { name: 'Green', hl: '#8fdc8f' },
  red: { name: 'Red', hl: '#f2747a' },
  orange: { name: 'Orange', hl: '#f6b26b' },
  pink: { name: 'Pink', hl: '#f59ac8' },
};
// Only a theme the user picked themselves sticks; otherwise the default (so a new default reaches everyone).
export const currentTheme = () => (localStorage.getItem('themeChosen') && THEMES[localStorage.getItem('theme')] ? localStorage.getItem('theme') : 'cortex');
export function applyTheme(key = currentTheme(), chosen = false) {
  const t = THEMES[key] || THEMES.cortex;
  const r = document.documentElement.style;
  r.setProperty('--hl', t.hl);
  r.setProperty('--ring', t.hl + '73'); // ~45% opacity
  r.setProperty('--accent', t.hl);
  localStorage.setItem('theme', key);
  if (chosen) localStorage.setItem('themeChosen', '1');
}
applyTheme();
