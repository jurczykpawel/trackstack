/** `consent.theme` of a group: the colours and corners of the banner, written as the library's variables. */
export interface Theme { accent?: string; background?: string; text?: string; radius?: number }

const WHITE = '#ffffff';
const DARK = '#161a1c';
/** The library's own text colour. */
const INK = '#2c2f31';

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const luminance = (hex: string) => channels(hex).map((value) => (value <= 10 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4))
  .reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (one: string, other: string) => {
  const [low, high] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (high! + 0.05) / (low! + 0.05);
};
const mix = (from: string, to: string, share: number) =>
  `#${channels(from).map((value, i) => Math.round(value + (channels(to)[i]! - value) * share).toString(16).padStart(2, '0')).join('')}`;

function palette({ accent, background, text }: Theme) {
  const surfaces = Boolean(background || text);
  const bg = background ?? WHITE;
  const ink = text ?? INK;
  // A new surface without an accent takes the text colour: the library's dark button would vanish on a dark background.
  const button = accent ?? (surfaces ? ink : undefined);
  const label = button && (contrast(button, WHITE) >= contrast(button, DARK) ? WHITE : DARK);
  return { surfaces, bg, ink, button, label, soft: mix(bg, ink, 0.06), hover: mix(bg, ink, 0.1) };
}

export function themeProblems(theme: Theme): string[] {
  const { surfaces, bg, ink, button, label, hover } = palette(theme);
  const problems: string[] = [];
  if (theme.accent && contrast(button!, label!) < 4.5) problems.push(`theme.accent ${button}: neither white nor dark button text reaches a contrast of 4.5:1; take a darker or a lighter colour`);
  if (surfaces && contrast(ink, hover) < 4.5) problems.push(`theme.text ${ink} on background ${bg}: the contrast is below 4.5:1 (text also sits on buttons shaded from these two)`);
  return problems;
}

/** `:root` like the library's own defaults, so the page's `:root` and `#cc-main` rules both win over it. */
export function themeCss(theme: Theme): string {
  const { surfaces, bg, ink, button, label, soft, hover } = palette(theme);
  const variables: Record<string, string> = {};
  if (surfaces) {
    Object.assign(variables, { bg, 'primary-color': ink, 'secondary-color': ink, 'btn-secondary-bg': soft, 'btn-secondary-hover-bg': hover, 'btn-secondary-hover-color': ink, 'btn-secondary-hover-border-color': hover });
    Object.assign(variables, { 'separator-border-color': hover, 'footer-border-color': hover, 'toggle-readonly-bg': hover, 'cookie-category-block-bg': soft, 'cookie-category-block-border': soft, 'cookie-category-block-hover-bg': hover, 'cookie-category-block-hover-border': hover, 'cookie-category-expanded-block-hover-bg': hover });
  }
  if (button) {
    Object.assign(variables, { 'btn-primary-bg': button, 'btn-primary-color': label, 'btn-primary-hover-bg': mix(button, label === WHITE ? '#000000' : WHITE, 0.15), 'btn-primary-hover-color': label });
    if (contrast(button, bg) < 4.5) variables['link-color'] = ink;
  }
  if (theme.radius !== undefined) Object.assign(variables, { 'modal-border-radius': `${theme.radius}px`, 'btn-border-radius': `${theme.radius}px` });
  const body = Object.entries(variables).map(([name, value]) => `--cc-${name}:${value}`).join(';');
  return body && `:root{${body}}`;
}
