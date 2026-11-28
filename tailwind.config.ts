import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#FAF7F2',
          100: '#F2EDE4',
          200: '#EBF1EC',
          300: '#C9DEC9',
          400: '#7E9B86',
          500: '#4E6E58',
          600: '#3F5B48',
          700: '#36513F',
          800: '#2A3F31',
          900: '#26221E',
          950: '#1A1815',
        },
      },
      fontFamily: {
        serif: ['Fraunces', 'ui-serif', 'New York', 'Georgia', 'serif'],
        sans: [
          'Plus Jakarta Sans',
          '-apple-system',
          'BlinkMacSystemFont',
          'SF Pro Text',
          'Segoe UI',
          'sans-serif',
        ],
      },
      boxShadow: {
        'soft-card': '0 2px 12px -4px rgba(38, 34, 30, 0.06)',
        'floating': '0 10px 30px -10px rgba(38, 34, 30, 0.12)',
        'glow-emerald': '0 0 25px -5px rgba(78, 110, 88, 0.25)',
      },
    },
  },
  plugins: [],
};

export default config;
