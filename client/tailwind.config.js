import colors from 'tailwindcss/colors';

// Design tokens follow the reference UI: HSL channels live in src/index.css as CSS variables,
// so light and dark themes swap at runtime. Existing slate-* classes keep resolving to grays.
const token = (name) => `hsl(var(--${name}) / <alpha-value>)`;
const fixed = (name, a) => `hsl(var(--${name}) / ${a})`;

export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'Roboto', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'monospace'],
      },
      colors: {
        slate: colors.gray,
        border: token('border'), input: token('input'), ring: token('ring'),
        background: token('background'), foreground: token('foreground'),
        surface: { DEFAULT: token('surface'), raised: token('surface-raised') },
        sidebar: token('sidebar'),
        card: { DEFAULT: token('card'), foreground: token('card-foreground') },
        muted: { DEFAULT: token('muted'), foreground: token('muted-foreground') },
        accent: { DEFAULT: token('accent'), foreground: token('accent-foreground') },
        primary: {
          DEFAULT: token('primary'), foreground: token('primary-foreground'),
          dark: 'hsl(213 94% 40%)', soft: fixed('primary', 0.1), line: fixed('primary', 0.25),
          ghost: fixed('primary', 0.06), ghostline: fixed('primary', 0.2),
        },
        healthy: token('healthy'), warning: token('warning'), critical: token('critical'), info: token('info'),
      },
      borderRadius: { xl: 'calc(var(--radius) + 4px)', lg: 'var(--radius)', md: 'calc(var(--radius) - 2px)', sm: 'calc(var(--radius) - 4px)' },
      keyframes: {
        'fade-in': { from: { opacity: 0 }, to: { opacity: 1 } },
        'pop-in': { from: { opacity: 0, transform: 'translateY(6px) scale(.98)' }, to: { opacity: 1, transform: 'none' } },
        'slide-in': { from: { opacity: 0, transform: 'translateX(12px)' }, to: { opacity: 1, transform: 'none' } },
        'drop': { from: { opacity: 0, transform: 'translateY(-4px)' }, to: { opacity: 1, transform: 'none' } },
        'page-in': { from: { opacity: 0, transform: 'translateY(8px)' }, to: { opacity: 1, transform: 'none' } },
        'toast-in': { from: { opacity: 0, transform: 'translateX(24px) scale(.97)' }, to: { opacity: 1, transform: 'none' } },
        'toast-out': { from: { opacity: 1, transform: 'none' }, to: { opacity: 0, transform: 'translateX(24px) scale(.97)' } },
        'toast-bar': { from: { transform: 'scaleX(1)' }, to: { transform: 'scaleX(0)' } },
        shimmer: { '100%': { transform: 'translateX(100%)' } },
        indeterminate: { '0%': { transform: 'translateX(-100%)' }, '100%': { transform: 'translateX(400%)' } },
        flow: { '0%': { left: '-12%', opacity: 0 }, '15%': { opacity: 1 }, '85%': { opacity: 1 }, '100%': { left: '104%', opacity: 0 } },
        'ping-slow': { '0%': { transform: 'scale(1)', opacity: 0.45 }, '80%, 100%': { transform: 'scale(1.9)', opacity: 0 } },
        float: { '0%, 100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-4px)' } },
        dots: { '0%, 20%': { opacity: 0.2 }, '50%': { opacity: 1 }, '100%': { opacity: 0.2 } },
      },
      animation: {
        'fade-in': 'fade-in .15s ease-out', 'pop-in': 'pop-in .18s ease-out', 'slide-in': 'slide-in .2s ease-out', drop: 'drop .15s ease-out',
        'page-in': 'page-in .28s cubic-bezier(.2,.7,.2,1) both', 'toast-in': 'toast-in .28s cubic-bezier(.2,.8,.2,1) both', 'toast-out': 'toast-out .18s ease-in forwards',
        shimmer: 'shimmer 1.5s infinite', indeterminate: 'indeterminate 1.1s ease-in-out infinite', flow: 'flow 1.6s linear infinite',
        'ping-slow': 'ping-slow 2s cubic-bezier(0,0,.2,1) infinite', float: 'float 3s ease-in-out infinite',
      },
      boxShadow: { card: '0 1px 2px 0 hsl(240 10% 10% / 0.04)', window: '0 20px 60px rgba(30,41,90,.12)' },
    },
  },
};
