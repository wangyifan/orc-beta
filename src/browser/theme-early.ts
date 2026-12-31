/*
 * Sets the chosen theme before the browser paints for the first time. `index.html` loads this file as a classic script,
 * because the browser runs a module only after it has read the page, and can paint before that. So this file has no
 * import and no export. `theme.ts` has the same rule for the choice.
 */
try {
  const choice = localStorage.getItem("theme");
  if (choice === "dark" || choice === "light") document.documentElement.style.colorScheme = choice;
} catch {
  // The browser blocks `localStorage`, so the page follows the system.
}
