import type { Config } from 'tailwindcss';
const config: Config = {
  darkMode: 'class',
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ivory: 'rgb(var(--c-ivory) / <alpha-value>)', cream: 'rgb(var(--c-cream) / <alpha-value>)', champagne: 'rgb(var(--c-champagne) / <alpha-value>)',
        dusty: 'rgb(var(--c-dusty) / <alpha-value>)', brown: 'rgb(var(--c-brown) / <alpha-value>)', charcoal: 'rgb(var(--c-charcoal) / <alpha-value>)',
      },
      fontFamily: { sans: ['ui-sans-serif', 'system-ui', 'sans-serif'], serif: ['Georgia', 'serif'] },
    },
  },
  plugins: [],
};
export default config;
