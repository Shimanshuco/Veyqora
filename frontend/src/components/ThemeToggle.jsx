import { useTheme } from '../context/ThemeContext.jsx';

export default function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  const nextTheme = theme === 'dark' ? 'light' : 'dark';

  return (
    <button
      aria-label={`Switch to ${nextTheme} mode`}
      className="theme-toggle"
      onClick={toggleTheme}
      title={`Switch to ${nextTheme} mode`}
      type="button"
    >
      <span aria-hidden="true" className={`theme-icon ${theme}`}>
        {theme === 'dark' ? '☼' : '☾'}
      </span>
      <span className="theme-label">{theme === 'dark' ? 'Dark' : 'Light'}</span>
    </button>
  );
}
